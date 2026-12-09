"""Isolated advertiser authentication and account endpoints.

The router receives existing backend dependencies through its factory.
It does not import server.py and therefore avoids circular imports.
"""

import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Request
from jose import JWTError, jwt
from pymongo.errors import DuplicateKeyError

from .models import AdvertiserLogin, AdvertiserRegistration


ALGORITHM = "HS256"
ADVERTISER_TOKEN_MINUTES = 60 * 8


def create_advertising_router(db, pwd_context, limiter) -> APIRouter:
    router = APIRouter(prefix="/advertising", tags=["Advertising"])

    def get_signing_secret() -> str:
        secret = os.environ.get("ADVERTISER_JWT_SECRET", "")
        if len(secret) < 32:
            raise HTTPException(
                status_code=503,
                detail="Advertiser authentication is not configured.",
            )
        return secret

    def create_advertiser_token(
        user: dict, advertiser: dict, session_id: str
    ) -> str:
        now = datetime.now(timezone.utc)
        payload = {
            "token_type": "advertiser",
            "advertiser_user_id": user["id"],
            "advertiser_id": advertiser["id"],
            "session_id": session_id,
            "iat": now,
            "exp": now + timedelta(minutes=ADVERTISER_TOKEN_MINUTES),
        }
        return jwt.encode(payload, get_signing_secret(), algorithm=ALGORITHM)

    async def ensure_session_indexes():
        await db.advertiser_sessions.create_index("session_id", unique=True)
        await db.advertiser_sessions.create_index("advertiser_user_id")
        await db.advertiser_sessions.create_index(
            "expires_at", expireAfterSeconds=0
        )

    async def current_advertiser(authorization: Optional[str]):
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Advertiser sign-in required")

        try:
            payload = jwt.decode(
                authorization[7:],
                get_signing_secret(),
                algorithms=[ALGORITHM],
            )
        except JWTError:
            raise HTTPException(status_code=401, detail="Invalid or expired advertiser session")

        user_id = payload.get("advertiser_user_id")
        advertiser_id = payload.get("advertiser_id")
        session_id = payload.get("session_id")

        if (
            payload.get("token_type") != "advertiser"
            or not isinstance(user_id, str)
            or not isinstance(advertiser_id, str)
            or not isinstance(session_id, str)
        ):
            raise HTTPException(status_code=401, detail="Invalid advertiser session")

        now = datetime.now(timezone.utc)
        session = await db.advertiser_sessions.find_one({
            "session_id": session_id,
            "advertiser_user_id": user_id,
            "advertiser_id": advertiser_id,
            "status": "active",
            "revoked_at": None,
            "expires_at": {"$gt": now},
        })
        if not session:
            raise HTTPException(
                status_code=401,
                detail="Advertiser session has expired or been revoked",
            )

        user = await db.advertiser_users.find_one({
            "id": user_id,
            "advertiser_id": advertiser_id,
            "status": "active",
        })
        if not user:
            raise HTTPException(status_code=401, detail="Advertiser account access is unavailable")

        advertiser = await db.advertisers.find_one({"id": user["advertiser_id"]})
        if not advertiser:
            raise HTTPException(status_code=401, detail="Advertiser account not found")

        if advertiser.get("status") == "suspended":
            raise HTTPException(status_code=403, detail="This advertiser account is suspended")

        return user, advertiser

    @router.post("/register", status_code=201)
    @limiter.limit("5/minute")
    async def register_advertiser(request: Request, data: AdvertiserRegistration):
        """Register a business for Clubvel review; registration never grants approval."""

        await db.advertisers.create_index("id", unique=True)
        await db.advertiser_users.create_index("id", unique=True)
        await db.advertiser_users.create_index("email", unique=True)

        existing = await db.advertiser_users.find_one({"email": data.email})
        if existing:
            raise HTTPException(status_code=409, detail="This email is already registered")

        now = datetime.now(timezone.utc)
        advertiser_id = str(uuid.uuid4())
        user_id = str(uuid.uuid4())

        advertiser = {
            "id": advertiser_id,
            "business_name": data.business_name,
            "business_type": data.business_type,
            "status": "pending_review",
            "created_at": now,
            "updated_at": now,
        }
        user = {
            "id": user_id,
            "advertiser_id": advertiser_id,
            "contact_name": data.contact_name,
            "email": data.email,
            "password_hash": pwd_context.hash(data.password),
            "role": "owner",
            "status": "active",
            "created_at": now,
            "updated_at": now,
        }

        try:
            await db.advertisers.insert_one(advertiser)
            await db.advertiser_users.insert_one(user)
        except DuplicateKeyError:
            await db.advertisers.delete_one({"id": advertiser_id})
            raise HTTPException(
                status_code=409,
                detail="This email is already registered",
            )
        except Exception:
            await db.advertisers.delete_one({"id": advertiser_id})
            raise

        return {
            "message": "Your business application has been submitted for review.",
            "advertiser_id": advertiser_id,
            "business_name": advertiser["business_name"],
            "status": advertiser["status"],
        }

    @router.post("/login")
    @limiter.limit("10/minute")
    async def login_advertiser(request: Request, data: AdvertiserLogin):
        user = await db.advertiser_users.find_one({"email": data.email})
        if not user or not pwd_context.verify(data.password, user["password_hash"]):
            raise HTTPException(status_code=401, detail="Invalid email or password")

        if user.get("status") != "active":
            raise HTTPException(status_code=403, detail="This advertiser user account is inactive")

        advertiser = await db.advertisers.find_one({"id": user["advertiser_id"]})
        if not advertiser or advertiser.get("status") == "suspended":
            raise HTTPException(status_code=403, detail="This advertiser account is unavailable")

        await ensure_session_indexes()

        # Validate the signing secret and create the token before persisting
        # the session, so a signing/configuration failure cannot leave an
        # unusable active session in the database.
        get_signing_secret()
        now = datetime.now(timezone.utc)
        session_id = str(uuid.uuid4())
        token = create_advertiser_token(user, advertiser, session_id)

        session = {
            "session_id": session_id,
            "advertiser_user_id": user["id"],
            "advertiser_id": advertiser["id"],
            "status": "active",
            "created_at": now,
            "expires_at": now + timedelta(minutes=ADVERTISER_TOKEN_MINUTES),
            "revoked_at": None,
        }
        await db.advertiser_sessions.insert_one(session)

        return {
            "access_token": token,
            "token_type": "bearer",
            "expires_in": ADVERTISER_TOKEN_MINUTES * 60,
            "advertiser": {
                "id": advertiser["id"],
                "business_name": advertiser["business_name"],
                "business_type": advertiser["business_type"],
                "status": advertiser["status"],
            },
            "user": {
                "id": user["id"],
                "contact_name": user["contact_name"],
                "email": user["email"],
                "role": user["role"],
            },
        }

    @router.get("/me")
    async def get_advertiser_profile(
        authorization: Optional[str] = Header(default=None),
    ):
        user, advertiser = await current_advertiser(authorization)
        return {
            "advertiser": {
                "id": advertiser["id"],
                "business_name": advertiser["business_name"],
                "business_type": advertiser["business_type"],
                "status": advertiser["status"],
                "created_at": advertiser["created_at"],
            },
            "user": {
                "id": user["id"],
                "contact_name": user["contact_name"],
                "email": user["email"],
                "role": user["role"],
            },
        }

    @router.post("/logout")
    async def logout_advertiser(
        authorization: Optional[str] = Header(default=None),
    ):
        user, advertiser = await current_advertiser(authorization)
        payload = jwt.decode(
            authorization[7:],
            get_signing_secret(),
            algorithms=[ALGORITHM],
        )
        now = datetime.now(timezone.utc)
        await db.advertiser_sessions.update_one(
            {
                "session_id": payload["session_id"],
                "advertiser_user_id": user["id"],
                "advertiser_id": advertiser["id"],
                "status": "active",
            },
            {
                "$set": {
                    "status": "revoked",
                    "revoked_at": now,
                }
            },
        )
        return {"message": "Advertiser session signed out successfully."}

    return router
