"""Isolated authentication and session management for Clubvel platform administrators."""

import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from pydantic import BaseModel, Field, field_validator


ALGORITHM = "HS256"
TOKEN_LIFETIME_MINUTES = 60 * 4


class PlatformAdminLogin(BaseModel):
    email: str = Field(min_length=5, max_length=254)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        value = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
            raise ValueError("Enter a valid email address")
        return value

    @field_validator("password")
    @classmethod
    def validate_password_bytes(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("Invalid password")
        return value


def get_platform_admin_secret() -> str:
    secret = os.environ.get("PLATFORM_ADMIN_JWT_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(
            status_code=503,
            detail="Platform administrator authentication is not configured.",
        )
    return secret


def create_platform_admin_token(admin: dict, session_id: str) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "token_type": "platform_admin",
        "platform_admin_id": admin["id"],
        "session_id": session_id,
        "iat": now,
        "exp": now + timedelta(minutes=TOKEN_LIFETIME_MINUTES),
    }
    return jwt.encode(
        payload,
        get_platform_admin_secret(),
        algorithm=ALGORITHM,
    )


def create_platform_admin_router(db, pwd_context, limiter) -> APIRouter:
    router = APIRouter(
        prefix="/advertising",
        tags=["Advertising Platform Administration"],
    )

    bearer_scheme = HTTPBearer(auto_error=False)

    class AdvertiserRegistration(BaseModel):
        organization_name: str = Field(min_length=2, max_length=160)
        advertiser_type: str = Field(pattern="^(bank|insurer|other_fsi)$")
        legal_name: str = Field(min_length=2, max_length=200)
        registration_number: str = Field(min_length=2, max_length=80)
        contact_name: str = Field(min_length=2, max_length=120)
        email: str = Field(min_length=5, max_length=254)
        phone: str = Field(min_length=7, max_length=30)
        website: Optional[str] = Field(default=None, max_length=240)
        country: str = Field(default="ZA", min_length=2, max_length=2)

        @field_validator("email")
        @classmethod
        def normalize_contact_email(cls, value: str) -> str:
            value = value.strip().lower()
            if not re.fullmatch(r"[^@\\s]+@[^@\\s]+\\.[^@\\s]+", value):
                raise ValueError("Enter a valid contact email address")
            return value

        @field_validator("organization_name", "legal_name", "registration_number", "contact_name", "phone")
        @classmethod
        def trim_text(cls, value: str) -> str:
            return value.strip()

    class AdvertiserStatusChange(BaseModel):
        status: str = Field(pattern="^(approved|rejected|suspended|reactivated)$")
        reason: Optional[str] = Field(default=None, max_length=500)

    async def ensure_advertiser_indexes() -> None:
        await db.advertisers.create_index(
            [("country", 1), ("registration_number_normalized", 1)],
            unique=True,
            name="uniq_advertiser_registration"
        )
        await db.advertisers.create_index("status")
        await db.advertisers.create_index("created_at")

    def advertiser_public_view(record: dict) -> dict:
        return {
            "id": record["id"],
            "organization_name": record["organization_name"],
            "advertiser_type": record["advertiser_type"],
            "legal_name": record["legal_name"],
            "registration_number": record["registration_number"],
            "contact_name": record["contact_name"],
            "email": record["email"],
            "phone": record["phone"],
            "website": record.get("website"),
            "country": record["country"],
            "status": record["status"],
            "created_at": record["created_at"],
            "updated_at": record["updated_at"],
            "reviewed_at": record.get("reviewed_at"),
            "reviewed_by": record.get("reviewed_by"),
            "review_reason": record.get("review_reason"),
        }

    async def write_advertiser_audit(admin: dict, action: str, advertiser_id: str, details: dict) -> None:
        await db.advertising_audit_logs.insert_one({
            "id": str(uuid.uuid4()),
            "actor_type": "platform_admin",
            "actor_id": admin["id"],
            "action": action,
            "entity_type": "advertiser",
            "entity_id": advertiser_id,
            "details": details,
            "created_at": datetime.now(timezone.utc),
        })

    async def ensure_session_indexes() -> None:
        sessions = db.platform_admin_sessions
        await sessions.create_index("session_id", unique=True)
        await sessions.create_index("admin_id")
        await sessions.create_index("expires_at", expireAfterSeconds=0)

    async def current_platform_admin(
        credentials: Optional[HTTPAuthorizationCredentials],
    ) -> tuple[dict, dict]:
        if not credentials or credentials.scheme.lower() != "bearer":
            raise HTTPException(
                status_code=401,
                detail="Platform administrator sign-in required.",
            )

        try:
            payload = jwt.decode(
                credentials.credentials,
                get_platform_admin_secret(),
                algorithms=[ALGORITHM],
            )
        except JWTError:
            raise HTTPException(
                status_code=401,
                detail="Invalid or expired platform administrator session.",
            )

        if payload.get("token_type") != "platform_admin":
            raise HTTPException(
                status_code=401,
                detail="Invalid platform administrator session.",
            )

        admin_id = payload.get("platform_admin_id")
        session_id = payload.get("session_id")

        if not isinstance(admin_id, str) or not isinstance(session_id, str):
            raise HTTPException(
                status_code=401,
                detail="Invalid platform administrator session.",
            )

        admin = await db.platform_admins.find_one({
            "id": admin_id,
            "status": "active",
        })

        if not admin:
            raise HTTPException(
                status_code=403,
                detail="Platform administrator access is unavailable.",
            )

        session = await db.platform_admin_sessions.find_one({
            "session_id": session_id,
            "admin_id": admin_id,
            "status": "active",
            "revoked_at": None,
            "expires_at": {"$gt": datetime.now(timezone.utc)},
        })

        if not session:
            raise HTTPException(
                status_code=401,
                detail="Platform administrator session is no longer active.",
            )

        return admin, session

    @router.post("/platform-admin/login")
    @limiter.limit("5/minute")
    async def login(request: Request, data: PlatformAdminLogin):
        # Validate signing configuration before creating any session record.
        get_platform_admin_secret()
        await ensure_session_indexes()

        admin = await db.platform_admins.find_one({
            "email": data.email,
            "status": "active",
        })

        if not admin or not pwd_context.verify(
            data.password,
            admin["password_hash"],
        ):
            raise HTTPException(
                status_code=401,
                detail="Invalid email or password.",
            )

        now = datetime.now(timezone.utc)
        session_id = str(uuid.uuid4())
        expires_at = now + timedelta(minutes=TOKEN_LIFETIME_MINUTES)

        # Sign the token before persisting the session. If signing fails,
        # no unusable active session is left in MongoDB.
        access_token = create_platform_admin_token(admin, session_id)

        await db.platform_admin_sessions.insert_one({
            "session_id": session_id,
            "admin_id": admin["id"],
            "status": "active",
            "created_at": now,
            "expires_at": expires_at,
            "revoked_at": None,
        })

        return {
            "access_token": access_token,
            "token_type": "bearer",
            "expires_in": TOKEN_LIFETIME_MINUTES * 60,
            "administrator": {
                "id": admin["id"],
                "name": admin["name"],
                "email": admin["email"],
            },
        }

    @router.get("/platform-admin/me")
    async def profile(
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        admin, _session = await current_platform_admin(credentials)

        return {
            "administrator": {
                "id": admin["id"],
                "name": admin["name"],
                "email": admin["email"],
                "status": admin["status"],
            }
        }

    @router.post("/platform-admin/logout")
    async def logout(
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        admin, session = await current_platform_admin(credentials)
        now = datetime.now(timezone.utc)

        await db.platform_admin_sessions.update_one(
            {
                "session_id": session["session_id"],
                "admin_id": admin["id"],
                "status": "active",
                "revoked_at": None,
            },
            {
                "$set": {
                    "status": "revoked",
                    "revoked_at": now,
                }
            },
        )

        return {"message": "Platform administrator session ended."}


    @router.post("/advertisers/register", status_code=201)
    @limiter.limit("5/hour")
    async def register_advertiser(request: Request, data: AdvertiserRegistration):
        await ensure_advertiser_indexes()
        now = datetime.now(timezone.utc)
        registration_number_normalized = re.sub(r"\\s+", "", data.registration_number).upper()
        existing = await db.advertisers.find_one({
            "country": data.country.upper(),
            "registration_number_normalized": registration_number_normalized,
        })
        if existing:
            raise HTTPException(
                status_code=409,
                detail="An advertiser application with this registration number already exists.",
            )

        advertiser_id = str(uuid.uuid4())
        record = {
            "id": advertiser_id,
            "organization_name": data.organization_name,
            "advertiser_type": data.advertiser_type,
            "legal_name": data.legal_name,
            "registration_number": data.registration_number,
            "registration_number_normalized": registration_number_normalized,
            "contact_name": data.contact_name,
            "email": data.email,
            "phone": data.phone,
            "website": data.website,
            "country": data.country.upper(),
            "status": "pending",
            "created_at": now,
            "updated_at": now,
            "reviewed_at": None,
            "reviewed_by": None,
            "review_reason": None,
        }
        try:
            await db.advertisers.insert_one(record)
        except Exception as exc:
            # A concurrent duplicate submission can race the pre-check.
            from pymongo.errors import DuplicateKeyError
            if isinstance(exc, DuplicateKeyError):
                raise HTTPException(status_code=409, detail="An advertiser application with this registration number already exists.")
            raise
        return {
            "message": "Advertiser application received.",
            "advertiser": {
                "id": advertiser_id,
                "organization_name": record["organization_name"],
                "status": "pending",
                "created_at": now,
            },
        }

    @router.get("/platform-admin/advertisers")
    async def list_advertisers(
        status_filter: Optional[str] = None,
        limit: int = Query(default=50, ge=1, le=100),
        offset: int = Query(default=0, ge=0),
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        admin, _session = await current_platform_admin(credentials)
        query = {}
        if status_filter:
            if status_filter not in ("pending", "approved", "rejected", "suspended"):
                raise HTTPException(status_code=400, detail="Unsupported advertiser status filter.")
            query["status"] = status_filter
        total = await db.advertisers.count_documents(query)
        records = await db.advertisers.find(query, {"_id": 0, "registration_number_normalized": 0}).sort("created_at", -1).skip(offset).limit(limit).to_list(limit)
        return {
            "items": [advertiser_public_view(record) for record in records],
            "total": total,
            "limit": limit,
            "offset": offset,
        }

    @router.get("/platform-admin/advertisers/{advertiser_id}")
    async def get_advertiser(
        advertiser_id: str,
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        admin, _session = await current_platform_admin(credentials)
        record = await db.advertisers.find_one(
            {"id": advertiser_id},
            {"_id": 0, "registration_number_normalized": 0},
        )
        if not record:
            raise HTTPException(status_code=404, detail="Advertiser not found.")
        return {"advertiser": advertiser_public_view(record)}

    @router.patch("/platform-admin/advertisers/{advertiser_id}/status")
    async def change_advertiser_status(
        advertiser_id: str,
        data: AdvertiserStatusChange,
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        admin, _session = await current_platform_admin(credentials)
        record = await db.advertisers.find_one({"id": advertiser_id})
        if not record:
            raise HTTPException(status_code=404, detail="Advertiser not found.")

        current = record["status"]
        requested = data.status
        allowed = {
            "pending": {"approved", "rejected"},
            "approved": {"suspended"},
            "suspended": {"reactivated"},
            "rejected": set(),
        }
        if requested not in allowed.get(current, set()):
            raise HTTPException(
                status_code=409,
                detail=f"Cannot change advertiser status from {current} to {requested}.",
            )

        new_status = "approved" if requested == "reactivated" else requested
        now = datetime.now(timezone.utc)
        await db.advertisers.update_one(
            {"id": advertiser_id, "status": current},
            {"$set": {
                "status": new_status,
                "updated_at": now,
                "reviewed_at": now,
                "reviewed_by": admin["id"],
                "review_reason": data.reason,
            }},
        )
        await write_advertiser_audit(
            admin,
            f"advertiser_{requested}",
            advertiser_id,
            {"from_status": current, "to_status": new_status, "reason": data.reason},
        )
        updated = await db.advertisers.find_one(
            {"id": advertiser_id},
            {"_id": 0, "registration_number_normalized": 0},
        )
        return {"message": f"Advertiser {new_status}.", "advertiser": advertiser_public_view(updated)}

    return router
