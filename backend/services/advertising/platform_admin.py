"""Isolated authentication and session management for Clubvel platform administrators."""

import os
import re
import uuid
from datetime import date, datetime, timedelta, timezone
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



ADVERTISER_TOKEN_LIFETIME_MINUTES = 60 * 4


def get_advertiser_secret() -> str:
    secret = os.environ.get("ADVERTISER_JWT_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(
            status_code=503,
            detail="Advertiser authentication is not configured.",
        )
    return secret


def create_advertiser_token(advertiser: dict, session_id: str) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode(
        {
            "token_type": "advertiser",
            "advertiser_id": advertiser["id"],
            "session_id": session_id,
            "iat": now,
            "exp": now + timedelta(minutes=ADVERTISER_TOKEN_LIFETIME_MINUTES),
        },
        get_advertiser_secret(),
        algorithm=ALGORITHM,
    )


class AdvertiserLogin(BaseModel):
    email: str = Field(min_length=5, max_length=254)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        value = value.strip().lower()
        if not re.fullmatch(r"[^@\\s]+@[^@\\s]+\\.[^@\\s]+", value):
            raise ValueError("Enter a valid email address")
        return value

    @field_validator("password")
    @classmethod
    def validate_password_bytes(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("Invalid password")
        return value


class AdvertiserPasswordProvision(BaseModel):
    password: str = Field(min_length=12, max_length=128)

    @field_validator("password")
    @classmethod
    def validate_password_bytes(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("Password must not exceed 72 UTF-8 bytes.")
        return value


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
            if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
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
            "has_portal_access": bool(record.get("password_hash")),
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

    async def ensure_advertiser_session_indexes() -> None:
        await db.advertiser_sessions.create_index("session_id", unique=True)
        await db.advertiser_sessions.create_index("advertiser_id")
        await db.advertiser_sessions.create_index("expires_at", expireAfterSeconds=0)

    async def current_advertiser(
        credentials: Optional[HTTPAuthorizationCredentials],
    ) -> tuple[dict, dict]:
        if not credentials or credentials.scheme.lower() != "bearer":
            raise HTTPException(status_code=401, detail="Advertiser sign-in required.")

        try:
            payload = jwt.decode(
                credentials.credentials,
                get_advertiser_secret(),
                algorithms=[ALGORITHM],
            )
        except JWTError:
            raise HTTPException(status_code=401, detail="Invalid or expired advertiser session.")

        if payload.get("token_type") != "advertiser":
            raise HTTPException(status_code=401, detail="Invalid advertiser session.")

        advertiser_id = payload.get("advertiser_id")
        session_id = payload.get("session_id")
        if not isinstance(advertiser_id, str) or not isinstance(session_id, str):
            raise HTTPException(status_code=401, detail="Invalid advertiser session.")

        advertiser = await db.advertisers.find_one({
            "id": advertiser_id,
            "status": "approved",
            "password_hash": {"$exists": True},
        })
        if not advertiser:
            raise HTTPException(status_code=403, detail="Advertiser account is not active.")

        session = await db.advertiser_sessions.find_one({
            "session_id": session_id,
            "advertiser_id": advertiser_id,
            "status": "active",
            "revoked_at": None,
            "expires_at": {"$gt": datetime.now(timezone.utc)},
        })
        if not session:
            raise HTTPException(status_code=401, detail="Advertiser session is no longer active.")

        return advertiser, session

    @router.post("/advertiser/login")
    @limiter.limit("5/minute")
    async def advertiser_login(request: Request, data: AdvertiserLogin):
        get_advertiser_secret()
        await ensure_advertiser_session_indexes()

        advertiser = await db.advertisers.find_one({
            "email": data.email,
            "status": "approved",
        })
        if (
            not advertiser
            or not advertiser.get("password_hash")
            or not pwd_context.verify(data.password, advertiser["password_hash"])
        ):
            raise HTTPException(status_code=401, detail="Invalid email or password.")

        now = datetime.now(timezone.utc)
        session_id = str(uuid.uuid4())
        expires_at = now + timedelta(minutes=ADVERTISER_TOKEN_LIFETIME_MINUTES)
        access_token = create_advertiser_token(advertiser, session_id)

        await db.advertiser_sessions.insert_one({
            "session_id": session_id,
            "advertiser_id": advertiser["id"],
            "status": "active",
            "created_at": now,
            "expires_at": expires_at,
            "revoked_at": None,
        })

        return {
            "access_token": access_token,
            "token_type": "bearer",
            "expires_in": ADVERTISER_TOKEN_LIFETIME_MINUTES * 60,
            "advertiser": {
                "id": advertiser["id"],
                "organization_name": advertiser["organization_name"],
                "email": advertiser["email"],
            },
        }

    @router.get("/advertiser/me")
    async def advertiser_profile(
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        advertiser, _session = await current_advertiser(credentials)
        return {
            "advertiser": {
                "id": advertiser["id"],
                "organization_name": advertiser["organization_name"],
                "advertiser_type": advertiser["advertiser_type"],
                "email": advertiser["email"],
                "status": advertiser["status"],
            }
        }

    @router.post("/advertiser/logout")
    async def advertiser_logout(
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        advertiser, session = await current_advertiser(credentials)
        now = datetime.now(timezone.utc)
        await db.advertiser_sessions.update_one(
            {
                "session_id": session["session_id"],
                "advertiser_id": advertiser["id"],
                "status": "active",
                "revoked_at": None,
            },
            {"$set": {"status": "revoked", "revoked_at": now}},
        )
        return {"message": "Advertiser session ended."}

    @router.get("/advertiser/campaign-reports")
    async def advertiser_campaign_reports(
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        advertiser, _session = await current_advertiser(credentials)

        campaigns = [
            campaign async for campaign in db.advertising_campaigns.find(
                {"advertiser_id": advertiser["id"]},
                {"_id": 0},
            ).sort("created_at", -1)
        ]
        campaign_ids = [campaign["id"] for campaign in campaigns]

        event_totals = {}
        placement_totals = {}
        if campaign_ids:
            pipeline = [
                {"$match": {"campaign_id": {"$in": campaign_ids}}},
                {"$group": {
                    "_id": {
                        "campaign_id": "$campaign_id",
                        "event_type": "$event_type",
                        "placement": "$placement",
                    },
                    "count": {"$sum": 1},
                }},
            ]
            async for item in db.advertising_events.aggregate(pipeline):
                key = item["_id"]["campaign_id"]
                event_type = item["_id"]["event_type"]
                placement = item["_id"]["placement"]
                event_totals.setdefault(key, {"impressions": 0, "clicks": 0})
                placement_totals.setdefault(key, {})
                placement_totals[key].setdefault(
                    placement, {"impressions": 0, "clicks": 0}
                )
                if event_type in {"impression", "click"}:
                    field = "impressions" if event_type == "impression" else "clicks"
                    event_totals[key][field] += item["count"]
                    placement_totals[key][placement][field] += item["count"]

        reports = []
        totals = {"campaigns": len(campaigns), "impressions": 0, "clicks": 0}
        for campaign in campaigns:
            counts = event_totals.get(
                campaign["id"], {"impressions": 0, "clicks": 0}
            )
            impressions = counts["impressions"]
            clicks = counts["clicks"]
            totals["impressions"] += impressions
            totals["clicks"] += clicks

            by_placement = []
            for placement, values in placement_totals.get(campaign["id"], {}).items():
                placement_impressions = values["impressions"]
                placement_clicks = values["clicks"]
                by_placement.append({
                    "placement": placement,
                    "impressions": placement_impressions,
                    "clicks": placement_clicks,
                    "ctr": round(placement_clicks / placement_impressions * 100, 2)
                    if placement_impressions else 0.0,
                })

            reports.append({
                "campaign": campaign_public_view(campaign),
                "impressions": impressions,
                "clicks": clicks,
                "ctr": round(clicks / impressions * 100, 2) if impressions else 0.0,
                "placements": by_placement,
            })

        totals["ctr"] = (
            round(totals["clicks"] / totals["impressions"] * 100, 2)
            if totals["impressions"] else 0.0
        )
        return {
            "advertiser": {
                "id": advertiser["id"],
                "organization_name": advertiser["organization_name"],
            },
            "items": reports,
            "totals": totals,
        }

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
        registration_number_normalized = re.sub(r"\s+", "", data.registration_number).upper()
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


    @router.put("/platform-admin/advertisers/{advertiser_id}/account")
    async def provision_advertiser_account(
        advertiser_id: str,
        data: AdvertiserPasswordProvision,
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        admin, _session = await current_platform_admin(credentials)
        advertiser = await db.advertisers.find_one({"id": advertiser_id})
        if not advertiser:
            raise HTTPException(status_code=404, detail="Advertiser not found.")
        if advertiser.get("status") != "approved":
            raise HTTPException(
                status_code=409,
                detail="Only approved advertisers can receive portal access.",
            )

        email_owner = await db.advertisers.find_one({
            "email": advertiser["email"],
            "password_hash": {"$exists": True},
            "id": {"$ne": advertiser_id},
        })
        if email_owner:
            raise HTTPException(
                status_code=409,
                detail="This email address is already assigned to another advertiser account.",
            )

        password_hash = pwd_context.hash(data.password)
        now = datetime.now(timezone.utc)
        await db.advertisers.update_one(
            {"id": advertiser_id, "status": "approved"},
            {"$set": {
                "password_hash": password_hash,
                "portal_access_updated_at": now,
                "portal_access_updated_by": admin["id"],
            }},
        )

        # Revoke all existing sessions when credentials are provisioned or reset.
        await db.advertiser_sessions.update_many(
            {"advertiser_id": advertiser_id, "status": "active"},
            {"$set": {"status": "revoked", "revoked_at": now}},
        )
        await db.advertising_audit_logs.insert_one({
            "id": str(uuid.uuid4()),
            "actor_type": "platform_admin",
            "actor_id": admin["id"],
            "action": "advertiser_portal_credentials_provisioned",
            "entity_type": "advertiser",
            "entity_id": advertiser_id,
            "details": {"email": advertiser["email"]},
            "created_at": now,
        })
        return {
            "message": "Advertiser portal credentials provisioned. Existing sessions were revoked.",
            "advertiser_id": advertiser_id,
            "email": advertiser["email"],
        }


    # -------------------- CAMPAIGN MANAGEMENT --------------------

    class CampaignCreate(BaseModel):
        advertiser_id: str = Field(min_length=1, max_length=64)
        name: str = Field(min_length=3, max_length=160)
        objective: str = Field(min_length=3, max_length=300)
        headline: str = Field(min_length=2, max_length=120)
        body: str = Field(min_length=2, max_length=500)
        creative_type: str = Field(pattern="^(image|video|text)$")
        creative_url: Optional[str] = Field(default=None, max_length=1000)
        placements: list[str] = Field(min_length=1, max_length=10)
        start_date: date
        end_date: date
        budget: float = Field(gt=0, le=1000000000)
        currency: str = Field(default="ZAR", pattern="^[A-Z]{3}$")
        country: str = Field(default="ZA", min_length=2, max_length=2)
        slot: str = Field(default="banner", pattern="^(banner|spotlight)$")
        cta_label: Optional[str] = Field(default=None, min_length=2, max_length=40)
        cta_url: Optional[str] = Field(default=None, max_length=1000)

        @field_validator("cta_label")
        @classmethod
        def trim_cta_label(cls, value):
            return value.strip() if value else value

        @field_validator("cta_url")
        @classmethod
        def validate_cta_url(cls, value):
            if value is None:
                return value
            value = value.strip()
            if not re.fullmatch(r"https://[^\s]+", value):
                raise ValueError("CTA link must start with https://")
            return value

        @field_validator("name", "objective", "headline", "body")
        @classmethod
        def trim_campaign_text(cls, value: str) -> str:
            return value.strip()

        @field_validator("placements")
        @classmethod
        def validate_placements(cls, values: list[str]) -> list[str]:
            allowed = {
                "member_home", "member_claims", "member_payments",
                "member_alerts", "member_community", "member_club",
                "treasurer_dashboard",
                "treasurer_contributions", "treasurer_reports",
                "treasurer_members", "treasurer_claims",
            }
            cleaned = list(dict.fromkeys(v.strip() for v in values))
            if not cleaned or any(v not in allowed for v in cleaned):
                raise ValueError("Select valid Clubvel advertising placements.")
            return cleaned

        @field_validator("country")
        @classmethod
        def normalize_campaign_country(cls, value: str) -> str:
            return value.strip().upper()

        @field_validator("end_date")
        @classmethod
        def validate_campaign_dates(cls, value, info):
            start = info.data.get("start_date")
            if start and value < start:
                raise ValueError("Campaign end date must be on or after its start date.")
            return value

    class CampaignUpdate(BaseModel):
        name: Optional[str] = Field(default=None, min_length=3, max_length=160)
        objective: Optional[str] = Field(default=None, min_length=3, max_length=300)
        headline: Optional[str] = Field(default=None, min_length=2, max_length=120)
        body: Optional[str] = Field(default=None, min_length=2, max_length=500)
        creative_type: Optional[str] = Field(default=None, pattern="^(image|video|text)$")
        creative_url: Optional[str] = Field(default=None, max_length=1000)
        placements: Optional[list[str]] = Field(default=None, min_length=1, max_length=10)
        start_date: Optional[date] = None
        end_date: Optional[date] = None
        budget: Optional[float] = Field(default=None, gt=0, le=1000000000)
        currency: Optional[str] = Field(default=None, pattern="^[A-Z]{3}$")
        slot: Optional[str] = Field(default=None, pattern="^(banner|spotlight)$")
        cta_label: Optional[str] = Field(default=None, min_length=2, max_length=40)
        cta_url: Optional[str] = Field(default=None, max_length=1000)

        @field_validator("cta_label")
        @classmethod
        def trim_cta_label(cls, value):
            return value.strip() if value else value

        @field_validator("cta_url")
        @classmethod
        def validate_cta_url(cls, value):
            if value is None:
                return value
            value = value.strip()
            if not re.fullmatch(r"https://[^\s]+", value):
                raise ValueError("CTA link must start with https://")
            return value

    class CampaignStatusChange(BaseModel):
        status: str = Field(pattern="^(approved|rejected|paused|resumed)$")
        reason: Optional[str] = Field(default=None, max_length=500)

    def campaign_public_view(record: dict) -> dict:
        view = _campaign_public_view_base(record)
        view["slot"] = record.get("slot", "banner")
        view["cta_label"] = record.get("cta_label")
        view["cta_url"] = record.get("cta_url")
        view["is_sample"] = bool(record.get("is_sample", False))
        return view

    def _campaign_public_view_base(record: dict) -> dict:
        return {key: value for key, value in record.items() if key != "_id"}

    async def ensure_campaign_indexes() -> None:
        await db.advertising_campaigns.create_index("id", unique=True)
        await db.advertising_campaigns.create_index("advertiser_id")
        await db.advertising_campaigns.create_index("status")
        await db.advertising_campaigns.create_index([("created_at", -1)])

    async def write_campaign_audit(admin: dict, action: str, campaign_id: str, details: dict) -> None:
        await db.advertising_audit_logs.insert_one({
            "id": str(uuid.uuid4()),
            "actor_type": "platform_admin",
            "actor_id": admin["id"],
            "action": action,
            "entity_type": "campaign",
            "entity_id": campaign_id,
            "details": details,
            "created_at": datetime.now(timezone.utc),
        })

    @router.post("/platform-admin/campaigns", status_code=201)
    async def create_campaign(
        data: CampaignCreate,
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        admin, _session = await current_platform_admin(credentials)
        await ensure_campaign_indexes()

        advertiser = await db.advertisers.find_one({
            "id": data.advertiser_id,
            "status": "approved",
        })
        if not advertiser:
            raise HTTPException(
                status_code=409,
                detail="Campaigns can only be created for approved advertisers.",
            )

        if data.end_date < data.start_date:
            raise HTTPException(status_code=422, detail="Campaign end date must be on or after its start date.")

        if data.start_date < datetime.now(timezone.utc).date():
            raise HTTPException(status_code=422, detail="Campaign start date cannot be in the past.")

        if data.creative_type in {"image", "video"} and not data.creative_url:
            raise HTTPException(status_code=422, detail="A creative URL is required for image and video campaigns.")

        now = datetime.now(timezone.utc)
        campaign_id = str(uuid.uuid4())
        record = {
            "id": campaign_id,
            "advertiser_id": data.advertiser_id,
            "advertiser_name": advertiser["organization_name"],
            "name": data.name,
            "objective": data.objective,
            "headline": data.headline,
            "body": data.body,
            "creative_type": data.creative_type,
            "creative_url": data.creative_url,
            "placements": data.placements,
            "start_date": data.start_date,
            "end_date": data.end_date,
            "budget": data.budget,
            "currency": data.currency,
            "country": data.country,
            "slot": data.slot,
            "cta_label": data.cta_label,
            "cta_url": data.cta_url,
            "is_sample": False,
            "status": "draft",
            "created_at": now,
            "updated_at": now,
            "created_by": admin["id"],
            "reviewed_at": None,
            "reviewed_by": None,
            "review_reason": None,
        }
        await db.advertising_campaigns.insert_one(record)
        await write_campaign_audit(admin, "campaign_created", campaign_id, {
            "advertiser_id": data.advertiser_id,
            "name": data.name,
            "status": "draft",
        })
        return {"message": "Campaign created as draft.", "campaign": campaign_public_view(record)}

    @router.get("/platform-admin/campaigns")
    async def list_campaigns(
        status_filter: Optional[str] = Query(default=None, pattern="^(draft|approved|rejected|paused|completed)$"),
        advertiser_id: Optional[str] = Query(default=None, max_length=64),
        limit: int = Query(default=100, ge=1, le=100),
        offset: int = Query(default=0, ge=0),
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        await current_platform_admin(credentials)
        await ensure_campaign_indexes()
        query = {}
        if status_filter:
            query["status"] = status_filter
        if advertiser_id:
            query["advertiser_id"] = advertiser_id

        total = await db.advertising_campaigns.count_documents(query)
        cursor = db.advertising_campaigns.find(query, {"_id": 0}).sort("created_at", -1).skip(offset).limit(limit)
        records = [campaign_public_view(record) async for record in cursor]
        return {"items": records, "total": total, "limit": limit, "offset": offset}

    @router.get("/platform-admin/campaigns/{campaign_id}")
    async def get_campaign(
        campaign_id: str,
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        await current_platform_admin(credentials)
        record = await db.advertising_campaigns.find_one({"id": campaign_id}, {"_id": 0})
        if not record:
            raise HTTPException(status_code=404, detail="Campaign not found.")
        return {"campaign": campaign_public_view(record)}

    @router.patch("/platform-admin/campaigns/{campaign_id}")
    async def update_campaign(
        campaign_id: str,
        data: CampaignUpdate,
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        admin, _session = await current_platform_admin(credentials)
        record = await db.advertising_campaigns.find_one({"id": campaign_id})
        if not record:
            raise HTTPException(status_code=404, detail="Campaign not found.")
        if record["status"] != "draft":
            raise HTTPException(status_code=409, detail="Only draft campaigns can be edited.")

        changes = data.model_dump(exclude_unset=True)
        if not changes:
            raise HTTPException(status_code=422, detail="No campaign changes supplied.")
        if "placements" in changes:
            allowed = {
                "member_home", "member_claims", "member_payments",
                "member_alerts", "member_community", "member_club",
                "treasurer_dashboard",
                "treasurer_contributions", "treasurer_reports",
                "treasurer_members", "treasurer_claims",
            }
            changes["placements"] = list(dict.fromkeys(v.strip() for v in changes["placements"]))
            if not changes["placements"] or any(v not in allowed for v in changes["placements"]):
                raise HTTPException(status_code=422, detail="Select valid Clubvel advertising placements.")

        start = changes.get("start_date", record["start_date"])
        end = changes.get("end_date", record["end_date"])
        if end < start:
            raise HTTPException(status_code=422, detail="Campaign end date must be on or after its start date.")
        if "start_date" in changes and start < datetime.now(timezone.utc).date():
            raise HTTPException(status_code=422, detail="Campaign start date cannot be in the past.")
        if changes.get("creative_type", record["creative_type"]) in {"image", "video"}:
            creative_url = changes.get("creative_url", record.get("creative_url"))
            if not creative_url:
                raise HTTPException(status_code=422, detail="A creative URL is required for image and video campaigns.")

        changes = {key: (value.strip() if isinstance(value, str) else value) for key, value in changes.items()}
        changes["updated_at"] = datetime.now(timezone.utc)
        await db.advertising_campaigns.update_one({"id": campaign_id, "status": "draft"}, {"$set": changes})
        await write_campaign_audit(admin, "campaign_updated", campaign_id, {"fields": list(data.model_dump(exclude_unset=True).keys())})
        updated = await db.advertising_campaigns.find_one({"id": campaign_id}, {"_id": 0})
        return {"message": "Campaign updated.", "campaign": campaign_public_view(updated)}

    @router.patch("/platform-admin/campaigns/{campaign_id}/status")
    async def change_campaign_status(
        campaign_id: str,
        data: CampaignStatusChange,
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        admin, _session = await current_platform_admin(credentials)
        record = await db.advertising_campaigns.find_one({"id": campaign_id})
        if not record:
            raise HTTPException(status_code=404, detail="Campaign not found.")

        current = record["status"]
        requested = data.status
        allowed = {
            "draft": {"approved", "rejected"},
            "approved": {"paused"},
            "paused": {"resumed"},
            "rejected": set(),
            "completed": set(),
        }
        if requested not in allowed.get(current, set()):
            raise HTTPException(status_code=409, detail=f"Cannot change campaign status from {current} to {requested}.")

        new_status = "approved" if requested == "resumed" else requested
        now = datetime.now(timezone.utc)
        await db.advertising_campaigns.update_one(
            {"id": campaign_id, "status": current},
            {"$set": {
                "status": new_status,
                "updated_at": now,
                "reviewed_at": now,
                "reviewed_by": admin["id"],
                "review_reason": data.reason,
            }},
        )
        await write_campaign_audit(admin, f"campaign_{requested}", campaign_id, {
            "from_status": current,
            "to_status": new_status,
            "reason": data.reason,
        })
        updated = await db.advertising_campaigns.find_one({"id": campaign_id}, {"_id": 0})
        return {"message": f"Campaign {new_status}.", "campaign": campaign_public_view(updated)}


    @router.get("/platform-admin/campaign-reports")
    async def campaign_reports(
        advertiser_id: Optional[str] = Query(default=None, max_length=64),
        include_sample: bool = Query(default=True),
        illustrative_cpm: Optional[float] = Query(default=None, ge=0, le=100000),
        credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    ):
        await current_platform_admin(credentials)

        campaign_query = {}
        if advertiser_id:
            campaign_query["advertiser_id"] = advertiser_id
        if not include_sample:
            campaign_query["is_sample"] = {"$ne": True}

        campaigns = [
            campaign async for campaign in
            db.advertising_campaigns.find(campaign_query, {"_id": 0}).sort("created_at", -1)
        ]
        campaign_ids = [c["id"] for c in campaigns]

        per_campaign = {}
        if campaign_ids:
            pipeline = [
                {"$match": {"campaign_id": {"$in": campaign_ids}}},
                {"$group": {
                    "_id": {
                        "campaign_id": "$campaign_id",
                        "event_type": "$event_type",
                        "placement": "$placement",
                    },
                    "count": {"$sum": 1},
                }},
            ]
            async for item in db.advertising_events.aggregate(pipeline):
                cid = item["_id"]["campaign_id"]
                kind = item["_id"]["event_type"]
                placement = item["_id"]["placement"]
                if kind not in {"impression", "click"}:
                    continue
                field = "impressions" if kind == "impression" else "clicks"
                entry = per_campaign.setdefault(cid, {"impressions": 0, "clicks": 0, "placements": {}})
                entry[field] += item["count"]
                entry["placements"].setdefault(placement, {"impressions": 0, "clicks": 0})[field] += item["count"]

        def ctr_of(clicks, impressions):
            return round(clicks / impressions * 100, 2) if impressions else 0.0

        def spend_of(impressions):
            if illustrative_cpm is None:
                return None
            return round(impressions / 1000 * illustrative_cpm, 2)

        reports = []
        totals = {"campaigns": 0, "impressions": 0, "clicks": 0, "budget_allocated": 0.0}
        by_slot = {}
        by_placement = {}

        for campaign in campaigns:
            counts = per_campaign.get(campaign["id"], {"impressions": 0, "clicks": 0, "placements": {}})
            impressions, clicks = counts["impressions"], counts["clicks"]
            slot = campaign.get("slot", "banner")
            budget = float(campaign.get("budget") or 0)

            reports.append({
                "campaign": campaign_public_view(campaign),
                "impressions": impressions,
                "clicks": clicks,
                "ctr": ctr_of(clicks, impressions),
                "budget": budget,
                "currency": campaign.get("currency", "ZAR"),
                "illustrative_spend": spend_of(impressions),
                "slot": slot,
                "is_sample": bool(campaign.get("is_sample", False)),
                "placements": [
                    {"placement": k, "impressions": v["impressions"], "clicks": v["clicks"],
                     "ctr": ctr_of(v["clicks"], v["impressions"])}
                    for k, v in counts["placements"].items()
                ],
            })

            totals["campaigns"] += 1
            totals["impressions"] += impressions
            totals["clicks"] += clicks
            totals["budget_allocated"] += budget
            bucket = by_slot.setdefault(slot, {"campaigns": 0, "impressions": 0, "clicks": 0})
            bucket["campaigns"] += 1
            bucket["impressions"] += impressions
            bucket["clicks"] += clicks
            for k, v in counts["placements"].items():
                pb = by_placement.setdefault(k, {"impressions": 0, "clicks": 0})
                pb["impressions"] += v["impressions"]
                pb["clicks"] += v["clicks"]

        totals["ctr"] = ctr_of(totals["clicks"], totals["impressions"])
        totals["illustrative_spend"] = spend_of(totals["impressions"])
        for b in by_slot.values():
            b["ctr"] = ctr_of(b["clicks"], b["impressions"])
        for b in by_placement.values():
            b["ctr"] = ctr_of(b["clicks"], b["impressions"])

        return {
            "items": reports,
            "totals": totals,
            "by_slot": by_slot,
            "by_placement": by_placement,
            "notes": {
                "events": "Impressions and clicks are recorded app events.",
                "spend": (
                    "illustrative_spend is impressions/1000 x the supplied CPM. "
                    "It is not billed spend."
                    if illustrative_cpm is not None else
                    "No spend is calculated. budget_allocated is campaign budget, not spend."
                ),
            },
        }

    return router
