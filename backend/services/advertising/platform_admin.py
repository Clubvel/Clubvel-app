"""Isolated authentication and session management for Clubvel platform administrators."""

import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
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
        prefix="/advertising/platform-admin",
        tags=["Advertising Platform Administration"],
    )

    bearer_scheme = HTTPBearer(auto_error=False)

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

    @router.post("/login")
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

    @router.get("/me")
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

    @router.post("/logout")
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

    return router
