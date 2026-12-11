from fastapi import FastAPI, APIRouter, Header, HTTPException, status as http_status, Request
from fastapi.responses import HTMLResponse
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.errors import DuplicateKeyError
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
import os
import asyncio
import json
import time
import urllib.request
from urllib.parse import parse_qs
import re
import logging
import hmac
import math
import unicodedata
from decimal import Decimal
from pathlib import Path
from pydantic import BaseModel, Field, StrictBool
from typing import Literal, List, Optional
import uuid
from datetime import UTC, date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from passlib.context import CryptContext
from services.advertising.platform_admin import create_platform_admin_router
from services.advertising.delivery import create_ad_delivery_router
from jose import JWTError, jwt
import random
import base64
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

# Import notification service
from services.notification_service import (
    send_otp, get_notification_status,
    send_payment_confirmation, send_late_payment_alert,
    format_phone_number
)

from services.monthly_reports import monthly_report
from services.contribution_financials import financial_details, financial_totals
from services.intelligence.context import summary_context
from services.intelligence.schemas import SummaryContext

from services.phone_numbers import normalize_phone, phone_aliases, phone_identity_query
from services.auth_otp import AuthOTP, OTPError, runtime_mock_otp_allowed
from services.advertising.router import create_advertising_router

from services.admin_invitations import (
    reserve_invitation, accepting_slot, release_slot, grant_decision,
    cancel_admin_grant, commit_admin_grant,
)

# Import bank feed service
from services.bank_feed_service import (
    bank_feed_service, get_bank_feed_status
)
import ssl
import certifi
import certifi

ROOT_DIR = Path(__file__).parent
# Calendar-date validation follows Clubvel's South African business timezone.
BUSINESS_TIMEZONE = ZoneInfo('Africa/Johannesburg')
load_dotenv(ROOT_DIR / '.env')

# Rate limiter setup
limiter = Limiter(key_func=get_remote_address)

# MongoDB connection with SSL certificate handling
mongo_url = os.environ.get('MONGO_URL', 'mongodb://localhost:27017')

# Configure SSL for MongoDB Atlas connections
if 'mongodb+srv' in mongo_url or 'mongodb.net' in mongo_url:
    # Use certifi for SSL certificates
    client = AsyncIOMotorClient(
        mongo_url,
        tls=True,
        tlsCAFile=certifi.where(),
        serverSelectionTimeoutMS=30000,
        connectTimeoutMS=30000
    )
else:
    # Local MongoDB - no SSL needed
    client = AsyncIOMotorClient(mongo_url)

db = client[os.environ.get('DB_NAME', 'clubvel')]

# Password hashing
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

# JWT settings
def required_secret(name: str) -> str:
    value = os.environ.get(name)
    if not value or len(value) < 32:
        raise RuntimeError(f"Configure {name} privately with the existing environment key (at least 32 characters).")
    return value


SECRET_KEY = required_secret('JWT_SECRET_KEY')
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 30 * 24 * 60  # Absolute 30-day mobile session; activity never extends it.

# Field-level encryption key (for sensitive data at rest)
ENCRYPTION_KEY = required_secret('FIELD_ENCRYPTION_KEY')

def get_fernet_key():
    """Generate a Fernet-compatible key from the encryption key"""
    kdf = PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=b'clubvel_salt_v1',  # Fixed salt for consistent encryption
        iterations=100000,
    )
    key = base64.urlsafe_b64encode(kdf.derive(ENCRYPTION_KEY.encode()))
    return Fernet(key)

fernet = get_fernet_key()

def encrypt_sensitive_field(value: str) -> str:
    """Encrypt sensitive data for storage at rest"""
    if not value:
        return value
    return fernet.encrypt(value.encode()).decode()

def decrypt_sensitive_field(encrypted_value: str) -> str:
    """Decrypt sensitive data when reading"""
    if not encrypted_value:
        return encrypted_value
    try:
        return fernet.decrypt(encrypted_value.encode()).decode()
    except Exception:
        # If decryption fails, return original (might be unencrypted legacy data)
        return encrypted_value

def mask_sensitive_field(value: str, show_last: int = 4) -> str:
    """Mask sensitive data for display (e.g., ****1234)"""
    if not value or len(value) <= show_last:
        return '*' * len(value) if value else ''
    return '*' * (len(value) - show_last) + value[-show_last:]

# Create the main app
app = FastAPI(title="Clubvel API")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

api_router = APIRouter(prefix="/api")

# ==================== MODELS ====================

class UserCreate(BaseModel):
    full_name: str
    phone_number: str
    email: Optional[str] = None
    password: str
    # Accepted and ignored only so older installed clients do not fail validation.
    role: Optional[str] = None

class UserLogin(BaseModel):
    phone_number: str
    password: str

class OTPVerify(BaseModel):
    phone_number: str
    otp: str

class SendOTPRequest(BaseModel):
    phone_number: str
    channel: str = "whatsapp"  # whatsapp or sms

class ResendOTPRequest(BaseModel):
    phone_number: str
    channel: str = "whatsapp"  # whatsapp or sms

class StokvelMembership(BaseModel):
    """Represents a user's role in a specific stokvel/group"""
    stokvel_id: str
    role: str  # "treasurer", "admin", or "member"
    joined_at: datetime = Field(default_factory=datetime.utcnow)
    status: str = "active"

class User(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    full_name: str
    phone_number: str
    email: Optional[str] = None
    password_hash: str
    # Deprecated compatibility fields. They are never authorization inputs.
    role: Optional[str] = None
    roles: List[str] = Field(default_factory=list)
    # New contextual membership array - maps roles per stokvel dynamically
    stokvel_memberships: List[dict] = Field(default_factory=list)
    profile_photo: Optional[str] = None  # base64
    date_joined: datetime = Field(default_factory=datetime.utcnow)
    status: str = "active"  # active or inactive
    otp_verified: bool = False


def person_document(user: User) -> dict:
    """Serialize a new identity without deprecated account-wide role fields."""
    document = user.dict()
    document.pop("role", None)
    document.pop("roles", None)
    return document

class Group(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    group_name: str
    group_type: str  # savings, burial society, investment, grocery, social, travel
    contribution_mode: str = 'fixed_monthly'
    monthly_contribution: float = 0
    destination: Optional[str] = None
    target_amount_per_member: Optional[float] = None
    target_date: Optional[str] = None
    payment_due_date: int  # day of month (1-31)
    bank_name: str
    bank_account_number: str
    bank_account_holder: str
    payment_reference_prefix: str
    start_date: datetime
    status: str = "active"
    treasurer_user_id: str
    description: Optional[str] = None
    group_photo: Optional[str] = None  # base64

class Member(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    user_id: str
    group_id: str
    unique_reference_code: str
    date_joined_group: datetime = Field(default_factory=datetime.utcnow)
    status: str = "active"
    role_in_group: str = "member"  # member or treasurer
    payout_position: int

class Contribution(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    member_id: str
    group_id: str
    month: int
    year: int
    amount_due: float
    amount_paid: float = 0.0
    payment_date: Optional[datetime] = None
    payment_method: str = "EFT"  # EFT or cash
    reference_number: Optional[str] = None
    proof_of_payment: Optional[str] = None  # base64 image
    contribution_status: str = "pending"  # pending, proof_uploaded, confirmed, late, excused
    confirmed_by_treasurer_id: Optional[str] = None
    confirmation_date: Optional[datetime] = None
    notes: Optional[str] = None

class Claim(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    member_id: str
    group_id: str
    claim_amount: float
    scheduled_claim_date: Optional[datetime] = None
    claim_status: str = "upcoming"  # legacy payout states plus pending_review, approved, rejected
    confirmed_by_treasurer_id: Optional[str] = None
    confirmation_date: Optional[datetime] = None
    notes: Optional[str] = None
    actual_amount_paid: Optional[float] = None
    actual_payment_date: Optional[datetime] = None
    payout_payments: List[dict] = Field(default_factory=list)
    reason: Optional[str] = None
    submitted_at: Optional[datetime] = None
    reviewed_at: Optional[datetime] = None
    reviewed_by_treasurer_id: Optional[str] = None
    rejection_reason: Optional[str] = None


class ClaimSubmission(BaseModel):
    group_id: str
    claim_amount: float
    reason: str
    resubmitted_from_claim_id: Optional[str] = None


class ClaimPaymentRecord(BaseModel):
    actual_amount_paid: float = Field(gt=0, strict=True, allow_inf_nan=False)
    expected_actual_amount_paid: float = Field(ge=0, strict=True, allow_inf_nan=False)
    actual_payment_date: date


class ClaimPayoutDate(BaseModel):
    scheduled_claim_date: date


class ClaimReview(BaseModel):
    action: str
    rejection_reason: Optional[str] = None

class Alert(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    user_id: str
    group_id: Optional[str] = None
    alert_type: str  # payment_due, payment_late, payment_confirmed, claim_upcoming, claim_paid, group_announcement
    alert_message: str
    created_at: datetime = Field(default_factory=datetime.utcnow)
    read_status: bool = False
    action_url: Optional[str] = None
    contribution_id: Optional[str] = None
    proof_version: Optional[str] = None
    claim_id: Optional[str] = None

class NotificationPreferences(BaseModel):
    """User notification preferences - all default to OFF for POPIA compliance"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    user_id: str
    contribution_reminders: bool = False  # Default OFF - opt-in required
    claim_updates: bool = False  # Default OFF - opt-in required
    group_announcements: bool = False  # Default OFF - opt-in required
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime = Field(default_factory=datetime.utcnow)


class NotificationPreferencesUpdate(BaseModel):
    """Request model for updating notification preferences"""
    user_id: str
    contribution_reminders: Optional[bool] = None
    claim_updates: Optional[bool] = None
    group_announcements: Optional[bool] = None


class ProofUpload(BaseModel):
    contribution_id: str
    proof_image: str  # base64 data URL; retained for backward compatibility
    reference_number: str
    user_id: str  # Requesting user - for authorization
    proof_mime_type: Optional[str] = None
    proof_file_name: Optional[str] = None

class ConfirmPayment(BaseModel):
    contribution_id: str
    proof_version: Optional[str] = None
    notes: Optional[str] = None
    treasurer_id: str  # Requesting treasurer - for authorization

class RecordMonthlyContribution(BaseModel):
    member_id: str
    treasurer_id: str

class RecordFlexibleContribution(BaseModel):
    group_id: str
    amount: float = Field(gt=0)

class ProofReviewRequest(BaseModel):
    proof_version: str
    reason: Optional[str] = Field(default=None, max_length=200)


# ==================== HELPER FUNCTIONS ====================

def hash_password(password: str) -> str:
    return pwd_context.hash(password)

def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password, hashed_password)


# ==================== DATA ACCESS CONTROL HELPERS ====================

async def verify_user_exists(user_id: str) -> dict:
    """Verify user exists and return user data"""
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user


async def verify_member_owns_data(user_id: str, target_user_id: str) -> bool:
    """Verify that a member is only accessing their own data"""
    if user_id != target_user_id:
        raise HTTPException(
            status_code=403, 
            detail="Access denied: You can only access your own data"
        )
    return True


def get_legacy_group_admin_role(user_id: str, group: dict) -> Optional[str]:
    """Return a contextual role only when legacy group metadata proves admin access."""
    if "admin_user_ids" in group:
        return "admin" if user_id in (group.get("admin_user_ids") or []) else None
    if group.get("treasurer_user_id") == user_id:
        return "treasurer"
    if user_id in (group.get("admin_user_ids") or []):
        return "admin"
    return None


async def reconcile_legacy_group_admin_membership(user_id: str, group: dict) -> Optional[dict]:
    """Lazily migrate a proven legacy group administrator into members.

    Group ownership metadata is used only as migration evidence. The resulting
    active members record remains the authorization source for the request and
    all subsequent requests.
    """
    role_in_group = get_legacy_group_admin_role(user_id, group)
    if not role_in_group:
        return None

    group_id = group["id"]
    existing_membership = await db.members.find_one({
        "user_id": user_id, "group_id": group_id
    })
    if existing_membership:
        # Explicit membership decisions outrank historical owner metadata.
        # Never reactivate a removed member or undo a contextual demotion.
        if existing_membership.get("status") == "active" and existing_membership.get("role_in_group") in ("admin", "treasurer"):
            return existing_membership
        return None

    member_count = await db.members.count_documents({"group_id": group_id})
    reference_prefix = group.get("payment_reference_prefix", "CLB")
    await db.members.update_one(
        {"user_id": user_id, "group_id": group_id},
        {
            "$setOnInsert": {
                "status": "active", "role_in_group": role_in_group,
                "id": str(uuid.uuid4()),
                "unique_reference_code": generate_reference_code(
                    reference_prefix, member_count + 1
                ),
                "date_joined_group": datetime.utcnow(),
                "payout_position": member_count + 1
            }
        },
        upsert=True
    )
    membership = await db.members.find_one({"user_id": user_id, "group_id": group_id})
    logging.info("Reconciled legacy admin membership for user %s in group %s", user_id, group_id)
    return membership


async def reconcile_legacy_admin_memberships(user_id: str) -> None:
    """Migrate active groups that explicitly name this person as an administrator."""
    legacy_groups = await db.groups.find({
        "$or": [
            {"treasurer_user_id": user_id},
            {"admin_user_ids": user_id}
        ],
        "status": "active"
    }).to_list(100)
    for group in legacy_groups:
        await reconcile_legacy_group_admin_membership(user_id, group)


async def get_active_membership_contexts(user_id: str) -> list[tuple[dict, dict]]:
    """Return authoritative active membership/group pairs for a person."""
    await reconcile_legacy_admin_memberships(user_id)
    memberships = await db.members.find({"user_id": user_id, "status": "active"}).to_list(None)
    groups = await db.groups.find({
        "id": {"$in": [membership["group_id"] for membership in memberships]},
        "status": "active"
    }).to_list(None)
    groups_by_id = {group["id"]: group for group in groups}
    contexts = []
    for membership in memberships:
        group = groups_by_id.get(membership["group_id"])
        if group:
            contexts.append((membership, group))
    return contexts


async def verify_user_is_group_member(user_id: str, group_id: str) -> dict:
    """Verify user is an active member of the specified group"""
    membership = await db.members.find_one({
        "user_id": user_id, 
        "group_id": group_id,
        "status": "active"
    })
    if not membership or membership.get("role_in_group") not in ("admin", "treasurer"):
        group = await db.groups.find_one({"id": group_id})
        if group:
            reconciled = await reconcile_legacy_group_admin_membership(user_id, group)
            if reconciled:
                membership = reconciled
    if not membership:
        raise HTTPException(
            status_code=403, 
            detail="Access denied: You are not a member of this group"
        )
    return membership


async def verify_user_is_group_treasurer(user_id: str, group_id: str) -> dict:
    """Verify the user's active membership grants administration in this group."""
    group = await db.groups.find_one({"id": group_id})
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")

    if group.get('status') != 'active':
        raise HTTPException(403, 'An active group is required')
    membership = await db.members.find_one({
        "user_id": user_id,
        "group_id": group_id,
        "status": "active",
        "role_in_group": {"$in": ["admin", "treasurer"]}
    })
    if not membership:
        membership = await reconcile_legacy_group_admin_membership(user_id, group)
    if not membership:
        raise HTTPException(
            status_code=403, 
            detail="Access denied: Group admin access required"
        )
    return group


async def verify_treasurer_owns_groups(user_id: str) -> list:
    """Get groups where the user's contextual membership is administrative."""
    await reconcile_legacy_admin_memberships(user_id)

    memberships = await db.members.find({
        "user_id": user_id,
        "status": "active",
        "role_in_group": {"$in": ["admin", "treasurer"]}
    }).to_list(100)
    group_ids = [membership["group_id"] for membership in memberships]
    groups = await db.groups.find({"id": {"$in": group_ids}, "status": "active"}).to_list(100)
    return groups


async def verify_contribution_access(user_id: str, contribution_id: str, require_treasurer: bool = False) -> dict:
    """
    Verify user has access to a contribution record.
    - Members can only access their own contributions
    - Treasurers can access contributions from their groups
    """
    contribution = await db.contributions.find_one({"id": contribution_id})
    if not contribution:
        raise HTTPException(status_code=404, detail="Contribution not found")
    
    # Get the member record for this contribution
    member = await db.members.find_one({"id": contribution['member_id']})
    if not member:
        raise HTTPException(status_code=404, detail="Member record not found")
    
    # Check if user owns this contribution (is the member)
    if member['user_id'] == user_id:
        if require_treasurer:
            raise HTTPException(
                status_code=403, 
                detail="Access denied: Treasurer access required"
            )
        return contribution
    
    admin_membership = await db.members.find_one({
        "user_id": user_id, "group_id": contribution['group_id'], "status": "active",
        "role_in_group": {"$in": ["admin", "treasurer"]}
    })
    if admin_membership:
        return contribution
    
    raise HTTPException(
        status_code=403, 
        detail="Access denied: You cannot access this contribution"
    )


async def verify_member_access(user_id: str, member_id: str) -> dict:
    """
    Verify user has access to a member record.
    - Members can only access their own member records
    - Treasurers can access member records from their groups
    """
    member = await db.members.find_one({"id": member_id})
    if not member:
        raise HTTPException(status_code=404, detail="Member not found")
    
    # Check if user owns this member record
    if member['user_id'] == user_id:
        return member
    
    admin_membership = await db.members.find_one({
        "user_id": user_id, "group_id": member['group_id'], "status": "active",
        "role_in_group": {"$in": ["admin", "treasurer"]}
    })
    if admin_membership:
        return member
    
    raise HTTPException(
        status_code=403, 
        detail="Access denied: You cannot access this member's data"
    )

def create_access_token(data: dict, expires_delta: timedelta = None):
    """Create JWT access token with session expiration"""
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.utcnow() + expires_delta
    else:
        expire = datetime.utcnow() + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    
    # Include issued time for session tracking
    to_encode.update({
        "exp": expire,
        "iat": datetime.utcnow(),  # Issued at time
        "session_id": str(uuid.uuid4())  # Unique session identifier
    })
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

def verify_token(token: str) -> dict:
    """Verify JWT token and check expiration"""
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        return payload
    except JWTError:
        raise HTTPException(
            status_code=401,
            detail="Session expired or invalid. Please log in again."
        )


def authenticated_user_id(authorization: Optional[str]) -> str:
    """Return the person identified by a Bearer session token."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Authentication required")
    payload = verify_token(authorization[7:])
    user_id = payload.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Invalid session")
    return user_id


def require_account_owner(user_id: str, authorization: Optional[str]) -> None:
    """Account identity comes from the signed session, never a supplied ID."""
    if authenticated_user_id(authorization) != user_id:
        raise HTTPException(status_code=403, detail="You may only access your own account")


def phone_variants(phone_number: str) -> list[str]:
    return sorted(set(phone_aliases(phone_number)) | {phone_number})

def generate_reference_code(prefix: str, member_position: int) -> str:
    """Generate unique reference code for member"""
    return f"{prefix}{member_position:03d}"

def calculate_contribution_status(contribution: dict, due_day: int) -> str:
    """Calculate if contribution is late, due, or pending"""
    if contribution['contribution_status'] in ('confirmed', 'paid', 'excused'):
        return contribution['contribution_status']
    
    now = datetime.utcnow()
    current_due_date = datetime(contribution['year'], contribution['month'], min(due_day, 28))
    
    if contribution['contribution_status'] == 'proof_uploaded':
        return 'proof_uploaded'
    
    if now > current_due_date + timedelta(days=2):
        return 'late'
    elif now.date() == current_due_date.date():
        return 'due'
    else:
        return 'pending'


def contribution_metadata_projection():
    """Return proof presence, never the proof file, for payment list reads."""
    fields = ('id', 'member_id', 'group_id', 'month', 'year', 'amount_due', 'amount_paid',
              'contribution_status', 'payment_date', 'reference_number', 'due_date',
              'proof_version', 'proof_review_status', 'proof_decline_reason',
              'proof_declined_by', 'proof_declined_at', 'uploaded_by_admin',
              'proof_uploaded_by_user_id',
              'proof_deleted_at', 'confirmation_date', 'proof_dismissed_by_user_id', 'proof_dismissed_version')
    return {**{field: 1 for field in fields}, '_id': 0,
            'proof_of_payment': {'$ne': [{'$ifNull': ['$proof_of_payment', '']}, '']}}


async def get_group_payment_records(group_id, month, year, members, include_historical=False):
    records = await db.contributions.aggregate([
        {'$match': {'group_id': group_id, 'month': month, 'year': year,
                    **({} if include_historical else {'member_id': {'$in': [member['id'] for member in members]}})}},
        {'$project': contribution_metadata_projection()},
    ]).to_list(None)
    if include_historical:
        known_ids = {member['id'] for member in members}
        unmatched = {record['member_id'] for record in records} - known_ids
        linked = await db.members.find({'id': {'$in': list(unmatched)}}).to_list(None) if unmatched else []
        foreign_ids = {member['id'] for member in linked if member.get('group_id') != group_id}
        records = [record for record in records if record['member_id'] not in foreign_ids]
    users = await db.users.find({'id': {'$in': [member['user_id'] for member in members]}},
                               {'id': 1, 'full_name': 1, 'phone_number': 1, '_id': 0}).to_list(None)
    by_member = {}
    for record in records:
        by_member.setdefault(record['member_id'], []).append(record)
    return by_member, {user['id']: user for user in users}


def contribution_outstanding(contribution: dict) -> Optional[float]:
    """Unknown/malformed amounts must never become an invented payment obligation."""
    due, paid = contribution.get('amount_due'), contribution.get('amount_paid')
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v)
           for v in (due, paid)) or due < 0 or paid < 0:
        return None
    if contribution.get('contribution_status') in ('confirmed', 'paid', 'excused'):
        return 0
    return round(max(0, due - paid), 2)


def proof_is_eligible(contribution: dict) -> bool:
    outstanding = contribution_outstanding(contribution)
    return bool(contribution.get('id') and
                contribution.get('contribution_status') in ('pending', 'due', 'late') and
                (not contribution.get('proof_of_payment') or contribution.get('proof_review_status') == 'declined') and
                outstanding is not None and outstanding > 0)


def proof_version(record: dict) -> Optional[str]:
    if not record.get('proof_of_payment'):
        return None
    # Existing proofs need no backfill; new uploads always receive a unique version.
    return record.get('proof_version') or f"legacy:{record['id']}:{record.get('payment_date')}"


def proof_is_pending(record: dict) -> bool:
    outstanding = contribution_outstanding(record)
    return bool(record.get('proof_of_payment') and record.get('contribution_status') == 'proof_uploaded'
                and record.get('proof_review_status') in (None, 'pending')
                and outstanding is not None and outstanding > 0)


def proof_review_details(record: dict) -> dict:
    return {
        'proof_version': proof_version(record),
        'proof_review_status': record.get('proof_review_status'),
        'proof_decline_reason': record.get('proof_decline_reason'),
        'proof_declined_by': record.get('proof_declined_by'),
        'proof_declined_at': record.get('proof_declined_at'),
        'proof_delete_eligible': proof_is_pending(record) and not record.get('uploaded_by_admin'),
    }


def proof_update_filter(record: dict) -> dict:
    return {key: record.get(key) for key in (
        'id', 'contribution_status', 'amount_due', 'amount_paid', 'proof_of_payment',
        'proof_version', 'proof_review_status', 'payment_date', 'uploaded_by_admin',
        'proof_uploaded_by_user_id', 'proof_deleted_at')}


def require_pending_proof(record: dict, expected_version: Optional[str]):
    if not proof_is_pending(record) or not expected_version or expected_version != proof_version(record):
        raise HTTPException(status_code=409, detail='This proof changed or is no longer awaiting review. Refresh before trying again.')


async def get_person_contribution_records(user_id: str, include_historical=False):
    """One person-level source for all roles; never use group totals or create records."""
    # Read active records directly: do not reconcile/create memberships or contributions here.
    memberships = await db.members.find({'user_id': user_id, **({} if include_historical else {'status': 'active'})}).to_list(None)
    groups = await db.groups.find({'id': {'$in': [m['group_id'] for m in memberships]}, **({} if include_historical else {'status': 'active'})}).to_list(None)
    groups_by_id = {g['id']: g for g in groups}
    members_by_id = {m['id']: m for m in memberships if m['group_id'] in groups_by_id}
    records = await db.contributions.aggregate([
        {'$match': {'member_id': {'$in': list(members_by_id)}}},
        {'$project': contribution_metadata_projection()},
    ]).to_list(None)
    personal = []
    for record in records:
        membership = members_by_id.get(record['member_id'])
        if not membership or record.get('group_id') != membership['group_id']:
            continue
        personal.append((record, membership, groups_by_id[record['group_id']]))
    return personal


def personal_contribution_status(record: dict, group: dict) -> str:
    raw = record['contribution_status']
    if raw not in ('pending', 'due', 'late', 'proof_uploaded'):
        return raw
    if contribution_outstanding(record) == 0:
        return 'paid'
    if record.get('proof_of_payment') and record.get('proof_review_status') != 'declined':
        return 'proof_uploaded'
    if group.get('contribution_mode') == 'flexible_goal' or group.get('group_type') == 'travel':
        return raw
    return calculate_contribution_status(record, group['payment_due_date'])


def personal_contribution_view(record: dict, membership: dict, group: dict) -> dict:
    financial = financial_details(record, contribution_outstanding)
    if financial['payment_state'] == 'invalid_amount':
        raise HTTPException(status_code=409, detail='Invalid Amount: contribution amounts could not be verified. Please contact your group administrator.')
    outstanding = financial['outstanding_amount']
    history_only = membership.get('status') != 'active' or group.get('status') != 'active'
    flexible = group.get('contribution_mode') == 'flexible_goal' or group.get('group_type') == 'travel'
    return {
        'contribution_id': record['id'], 'group_id': group['id'], 'group_name': group['group_name'],
        'amount_due': record.get('amount_due'), 'amount_paid': record.get('amount_paid'),
        'outstanding_amount': outstanding, 'contribution_status': record['contribution_status'],
        'status': personal_contribution_status(record, group),
        'proof_uploaded': bool(record.get('proof_of_payment')) or record['contribution_status'] == 'proof_uploaded',
        'proof_eligible': not history_only and proof_is_eligible(record), 'month': record['month'], 'year': record['year'],
        'payment_reference': membership.get('unique_reference_code'),
        'payment_date': record.get('payment_date'),
        'reference_number': record.get('reference_number'),
        'confirmation_date': record.get('confirmation_date'),
        **proof_review_details(record), **financial,
        'historical_only': history_only,
        'proof_delete_eligible': not history_only and proof_review_details(record)['proof_delete_eligible'],
        'proof_dismissed': (record.get('proof_review_status') == 'declined' and
                            record.get('proof_dismissed_by_user_id') == membership['user_id'] and
                            record.get('proof_dismissed_version') == proof_version(record)),
        'due_date': None if flexible else f"{record['year']}-{record['month']:02d}-{min(group['payment_due_date'], 28):02d}",
    }


@api_router.get('/member/contributions/{user_id}')
async def get_personal_contributions(user_id: str, authorization: Optional[str] = Header(None)):
    if authenticated_user_id(authorization) != user_id:
        raise HTTPException(status_code=403, detail='You can only view your own contributions')
    records = await get_person_contribution_records(user_id, include_historical=True)
    return {'contributions': [personal_contribution_view(*row) for row in records]}


@api_router.get('/member/proof-eligible/{user_id}')
async def get_proof_eligible_contributions(user_id: str, authorization: Optional[str] = Header(None)):
    if authenticated_user_id(authorization) != user_id:
        raise HTTPException(status_code=403, detail='You can only view your own contributions')
    records = await get_person_contribution_records(user_id)
    return {'contributions': [personal_contribution_view(*row) for row in records if proof_is_eligible(row[0])]}


@api_router.post('/member/contributions/flexible')
async def record_flexible_contribution(
    data: RecordFlexibleContribution,
    authorization: Optional[str] = Header(None)
):
    """Explicit member action to record a payment amount for a flexible or Travel group."""
    user_id = authenticated_user_id(authorization)

    group = await db.groups.find_one({
        'id': data.group_id,
        'status': 'active'
    })
    if not group:
        raise HTTPException(status_code=404, detail='Active group not found')

    membership = await db.members.find_one({
        'user_id': user_id,
        'group_id': data.group_id,
        'status': 'active'
    })
    if not membership:
        raise HTTPException(
            status_code=403,
            detail='You are not an active member of this group'
        )

    flexible = (
        group.get('contribution_mode') == 'flexible_goal'
        or group.get('group_type') == 'travel'
    )
    if not flexible:
        raise HTTPException(
            status_code=409,
            detail='This action is only available for flexible or Travel groups'
        )

    amount = float(data.amount)
    if not math.isfinite(amount) or amount <= 0:
        raise HTTPException(status_code=422, detail='Enter a valid contribution amount')

    now = datetime.utcnow()
    record = Contribution(
        member_id=membership['id'],
        group_id=data.group_id,
        month=now.month,
        year=now.year,
        amount_due=round(amount, 2)
    ).dict()

    await db.contributions.insert_one(record)

    return {
        'contribution_id': record['id'],
        'group_id': data.group_id,
        'amount_due': record['amount_due'],
        'status': record['contribution_status']
    }


def fixed_monthly_contribution_amount(group):
    if group.get('contribution_mode', 'fixed_monthly') != 'fixed_monthly' or group.get('group_type') == 'travel':
        return None
    amount = group.get('monthly_contribution')
    if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount) or amount <= 0:
        return None
    return amount


async def ensure_monthly_contribution(group, member, now=None):
    """Idempotently create the current fixed-monthly obligation for an active member."""
    if group.get('status') != 'active' or member.get('status') != 'active':
        return None
    amount = fixed_monthly_contribution_amount(group)
    if amount is None:
        return None
    now = now or datetime.now(BUSINESS_TIMEZONE)
    period = {'member_id': member['id'], 'group_id': group['id'], 'month': now.month, 'year': now.year}
    existing = await db.contributions.find_one(period)
    if existing:
        return existing
    record = Contribution(**period, amount_due=amount).dict()
    record['_id'] = f"monthly:{group['id']}:{member['id']}:{now.year}:{now.month}"
    try:
        await db.contributions.update_one(period, {'$setOnInsert': record}, upsert=True)
    except DuplicateKeyError:
        pass
    recorded = await db.contributions.find_one(period)
    if not recorded:
        raise HTTPException(status_code=409, detail='Could not record this contribution. Please retry.')
    return recorded


@api_router.post('/treasurer/contributions/{group_id}/current')
async def record_monthly_contribution(group_id: str, data: RecordMonthlyContribution,
                                      authorization: Optional[str] = Header(None)):
    """Explicit admin action; ordinary reads never establish financial obligations."""
    if authenticated_user_id(authorization) != data.treasurer_id:
        raise HTTPException(status_code=403, detail='You can only act as yourself')
    await verify_user_is_group_treasurer(data.treasurer_id, group_id)
    group = await db.groups.find_one({'id': group_id, 'status': 'active'})
    member = await db.members.find_one({'id': data.member_id, 'group_id': group_id, 'status': 'active'})
    if not group or not member:
        raise HTTPException(status_code=404, detail='Active group membership not found')
    if group.get('contribution_mode', 'fixed_monthly') != 'fixed_monthly' or group.get('group_type') == 'travel':
        raise HTTPException(status_code=409, detail='Flexible or Travel groups do not create automatic monthly obligations')
    if fixed_monthly_contribution_amount(group) is None:
        raise HTTPException(status_code=409, detail='No valid monthly contribution amount is configured')
    recorded = await ensure_monthly_contribution(group, member)
    if not recorded:
        raise HTTPException(status_code=409, detail='Could not record this contribution. Please retry.')
    return {'contribution_id': recorded['id']}

# ==================== AUTHENTICATION ROUTES ====================

auth_otp = AuthOTP(
    db.auth_otp_challenges, send_otp, get_notification_status, SECRET_KEY,
    allow_mock=runtime_mock_otp_allowed(os.environ),
)


def auth_phone(phone: str) -> str:
    try:
        return normalize_phone(phone)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error))


async def find_auth_user(phone: str):
    matches = await db.users.find(phone_identity_query(auth_phone(phone))).to_list(2)
    if len(matches) > 1:
        # Never select or merge two existing identities based on a phone alias.
        raise HTTPException(status_code=409, detail="Multiple accounts use this phone number. Please contact support.")
    return matches[0] if matches else None


async def issue_auth_code(phone: str, purpose: str, channel: str = "whatsapp"):
    if channel not in ("whatsapp", "sms"):
        raise HTTPException(status_code=422, detail="Choose WhatsApp or SMS.")
    try:
        return await auth_otp.issue(auth_phone(phone), purpose, channel)
    except OTPError as error:
        raise HTTPException(status_code=503, detail=str(error))


async def check_auth_code(phone: str, purpose: str, otp: str, consume: bool = False):
    try:
        await auth_otp.check(auth_phone(phone), purpose, otp, consume=consume)
    except OTPError as error:
        raise HTTPException(status_code=400, detail=str(error))


@api_router.post("/auth/register")
@limiter.limit("5/minute")
async def register(request: Request, user_data: UserCreate):
    phone = auth_phone(user_data.phone_number)
    if not user_data.full_name.strip() or len(user_data.password) < 6:
        raise HTTPException(status_code=422, detail="Enter your name and a password of at least 6 characters.")
    existing = await find_auth_user(phone)
    if existing:
        if existing.get('otp_verified') is not False or not verify_password(user_data.password, existing['password_hash']):
            return {"message": "This phone number already has a Clubvel account. Please sign in.",
                    "already_registered": True}
        # Resume interrupted registration without replacing its password or identity.
        result = await issue_auth_code(phone, "registration")
        return {**result, "user_id": existing['id'], "already_registered": False}

    # A sparse unique key protects new registrations against concurrent alias requests.
    # Legacy records remain untouched and are checked above before insertion.
    await db.users.create_index("phone_e164", unique=True, sparse=True)
    user = User(full_name=user_data.full_name.strip(), phone_number=phone, email=user_data.email,
                password_hash=hash_password(user_data.password), stokvel_memberships=[], otp_verified=False)
    document = person_document(user)
    document['phone_e164'] = phone
    try:
        await db.users.insert_one(document)
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="An account was just created for this number. Please sign in.")
    result = await issue_auth_code(phone, "registration")
    return {**result, "user_id": user.id, "already_registered": False}


@api_router.post("/auth/send-otp")
@limiter.limit("3/minute")
async def send_otp_endpoint(request: Request, otp_request: SendOTPRequest):
    user = await find_auth_user(otp_request.phone_number)
    if not user:
        raise HTTPException(status_code=404, detail="User not found. Please register first.")
    if user.get('otp_verified') is not False:
        raise HTTPException(status_code=400, detail="Phone already verified. Please sign in.")
    return await issue_auth_code(otp_request.phone_number, "registration", otp_request.channel)


@api_router.post("/auth/verify-otp")
async def verify_otp(otp_data: OTPVerify):
    user = await find_auth_user(otp_data.phone_number)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    await check_auth_code(otp_data.phone_number, "registration", otp_data.otp, consume=True)
    await db.users.update_one({"id": user['id']}, {"$set": {"otp_verified": True}})
    return {"message": "Phone verified. You can now sign in."}


@api_router.get("/auth/notification-status")
async def get_notification_service_status():
    return get_notification_status()


@api_router.post("/auth/login")
@limiter.limit("10/minute")
async def login(request: Request, login_data: UserLogin):
    user = await find_auth_user(login_data.phone_number)
    if not user or not verify_password(login_data.password, user['password_hash']):
        raise HTTPException(status_code=401, detail="Invalid phone number or password")
    if user.get('otp_verified') is False:
        raise HTTPException(status_code=403, detail={"code": "verification_required",
                            "message": "Please verify your phone number to finish registration."})
    await reconcile_legacy_admin_memberships(user['id'])
    access_token = create_access_token(data={"user_id": user['id'], "phone": user['phone_number']})
    return {"access_token": access_token, "token_type": "bearer", "user": {
        "id": user['id'], "full_name": user['full_name'], "phone_number": user['phone_number'],
        "profile_photo": user.get('profile_photo')}}


class ForgotPasswordRequest(BaseModel):
    phone_number: str


class VerifyResetOTPRequest(BaseModel):
    phone_number: str
    otp: str


class ResetPasswordRequest(BaseModel):
    phone_number: str
    otp: str
    new_password: str


@api_router.post("/auth/forgot-password")
@limiter.limit("3/minute")
async def forgot_password(request: Request, data: ForgotPasswordRequest):
    user = await find_auth_user(data.phone_number)
    if not user:
        raise HTTPException(status_code=404, detail="No account found with this phone number")
    return await issue_auth_code(data.phone_number, "password_reset")


@api_router.post("/auth/verify-reset-otp")
async def verify_reset_otp(data: VerifyResetOTPRequest):
    user = await find_auth_user(data.phone_number)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    await check_auth_code(data.phone_number, "password_reset", data.otp)
    return {"message": "Code verified", "can_reset": True}


@api_router.post("/auth/reset-password")
async def reset_password(data: ResetPasswordRequest):
    if len(data.new_password) < 6:
        raise HTTPException(status_code=422, detail="Password must be at least 6 characters")
    user = await find_auth_user(data.phone_number)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    new_hash = hash_password(data.new_password)
    await check_auth_code(data.phone_number, "password_reset", data.otp, consume=True)
    await db.users.update_one({"id": user['id']}, {"$set": {"password_hash": new_hash, "otp_verified": True}})
    return {"message": "Password reset successful"}


# ==================== USER STATS ENDPOINTS ====================

@api_router.get("/user/stats/{user_id}")
async def get_user_stats(user_id: str, authorization: Optional[str] = Header(None)):
    if authenticated_user_id(authorization) != user_id:
        raise HTTPException(status_code=403, detail="You may only view your own statistics")
    """Get truthful profile statistics from authoritative records."""
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    contexts = await get_active_membership_contexts(user_id)
    total_saved = 0.0
    total_contributions = 0
    on_time_contributions = 0
    for membership, _group in contexts:
        contributions = await db.contributions.find({"member_id": membership["id"], "contribution_status": "confirmed"}).to_list(1000)
        for contribution in contributions:
            total_saved += contribution.get("amount_paid", 0)
            total_contributions += 1
            if contribution.get("payment_date") and contribution.get("confirmation_date"):
                on_time_contributions += 1
    on_time_percentage = int(on_time_contributions / total_contributions * 100) if total_contributions else 0
    return {"clubs_count": len(contexts), "total_saved": total_saved, "on_time_percentage": on_time_percentage, "trust_score": None, "date_joined": user.get("date_joined")}

@api_router.get("/member/clubs/{user_id}")
async def get_member_clubs(user_id: str, authorization: Optional[str] = Header(None)):
    require_account_owner(user_id, authorization)
    if not await db.users.find_one({"id": user_id}):
        raise HTTPException(status_code=404, detail="User not found")
    clubs = [{
        "id": group["id"],
        "membership_id": membership["id"],
        "membership_status": membership["status"],
        "role": membership.get("role_in_group", "member"),
        "name": group["group_name"],
        "group_photo": group.get("photo_data_url"),
        "monthly_contribution": group["monthly_contribution"],
        "group_type": group.get("group_type", "savings"),
        "contribution_mode": group.get("contribution_mode", "fixed_monthly"),
        "destination": group.get("destination"),
        "target_amount_per_member": group.get("target_amount_per_member"),
        "target_date": group.get("target_date"),
    } for membership, group in await get_active_membership_contexts(user_id)]
    return {"clubs": clubs}

@api_router.get("/member/payout-schedule/{user_id}")
async def get_member_payout_schedule(user_id: str, authorization: Optional[str] = Header(None)):
    """Return only stored payout/claim records; never manufacture dates or amounts."""
    require_account_owner(user_id, authorization)
    if not await db.users.find_one({"id": user_id}):
        raise HTTPException(status_code=404, detail="User not found")
    schedules = []
    for membership, group in await get_active_membership_contexts(user_id):
        claims = await db.claims.find({"member_id": membership["id"], "group_id": group["id"]}).sort("scheduled_claim_date", 1).to_list(100)
        for claim in claims:
            scheduled = claim.get("scheduled_claim_date")
            schedules.append({"club_name": group["group_name"], "payout_date": scheduled.strftime("%B %Y") if scheduled else None, "amount": claim.get("claim_amount"), "position": None})
    return {"schedules": schedules}


@api_router.post("/member/claims")
async def submit_member_claim(data: ClaimSubmission, authorization: Optional[str] = Header(None)):
    """Submit a claim for the authenticated person's active membership."""
    user_id = authenticated_user_id(authorization)

    group = await db.groups.find_one({
        "id": data.group_id,
        "status": "active"
    })
    if not group:
        raise HTTPException(status_code=404, detail="Active group not found")

    membership = await db.members.find_one({
        "user_id": user_id,
        "group_id": data.group_id,
        "status": "active"
    })
    if not membership:
        raise HTTPException(
            status_code=403,
            detail="You must be an active member of this group to submit a claim"
        )

    amount = data.claim_amount
    if (
        isinstance(amount, bool)
        or not isinstance(amount, (int, float))
        or not math.isfinite(amount)
        or amount <= 0
    ):
        raise HTTPException(
            status_code=422,
            detail="Claim amount must be greater than zero"
        )

    reason = data.reason.strip()
    if not reason:
        raise HTTPException(
            status_code=422,
            detail="Please provide a reason for the claim"
        )
    if len(reason) > 1000:
        raise HTTPException(
            status_code=422,
            detail="Claim reason must be 1000 characters or fewer"
        )

    claim = Claim(
        member_id=membership["id"],
        group_id=data.group_id,
        claim_amount=round(float(amount), 2),
        claim_status="pending_review",
        reason=reason,
        submitted_at=datetime.utcnow(),
    )

    record = claim.dict()
    source_id = getattr(data, 'resubmitted_from_claim_id', None)
    if source_id:
        original = await db.claims.find_one({'id': source_id, 'member_id': membership['id'],
            'group_id': data.group_id, 'claim_status': 'rejected'})
        if not original:
            raise HTTPException(status_code=409, detail='Only your own rejected claim can be resubmitted')
        record['resubmitted_from_claim_id'] = source_id
    await db.claims.insert_one(record)

    return {
        "claim_id": claim.id,
        "status": claim.claim_status,
        "message": "Claim submitted for review"
    }


@api_router.get("/member/claims/{user_id}")
async def get_member_claims(user_id: str, authorization: Optional[str] = Header(None)):
    """Return claims belonging only to the authenticated person's active memberships."""
    require_account_owner(user_id, authorization)

    memberships = await db.members.find({
        "user_id": user_id,
        "status": "active"
    }).to_list(None)

    membership_by_id = {membership["id"]: membership for membership in memberships}
    if not membership_by_id:
        return {"claims": []}

    groups = await db.groups.find({
        "id": {"$in": [membership["group_id"] for membership in memberships]},
        "status": "active"
    }).to_list(None)
    groups_by_id = {group["id"]: group for group in groups}

    records = await db.claims.find({
        "member_id": {"$in": list(membership_by_id)}
    }).to_list(None)

    claims = []
    for claim in records:
        membership = membership_by_id.get(claim.get("member_id"))
        if not membership:
            continue

        group = groups_by_id.get(claim.get("group_id"))
        if not group or membership.get("group_id") != group.get("id"):
            continue

        if claim.get("dismissed_by_user_id") == user_id and claim.get("claim_status") == "rejected":
            continue
        claims.append({
            "claim_id": claim.get("id"),
            "group_id": group["id"],
            "group_name": group["group_name"],
            "amount": claim.get("claim_amount"),
            "reason": claim.get("reason"),
            "status": claim.get("claim_status"),
            "submitted_at": claim.get("submitted_at"),
            "scheduled_claim_date": claim.get("scheduled_claim_date"),
            "actual_amount_paid": claim.get("actual_amount_paid"),
            "actual_payment_date": claim.get("actual_payment_date"),
            "rejection_reason": claim.get("rejection_reason"),
        })

    claims.sort(
        key=lambda item: item.get("submitted_at")
        or item.get("scheduled_claim_date")
        or datetime.min,
        reverse=True
    )

    return {"claims": claims}


@api_router.post('/member/claims/{claim_id}/dismiss')
async def dismiss_rejected_claim(claim_id: str, authorization: Optional[str] = Header(None)):
    actor = authenticated_user_id(authorization)
    claim = await db.claims.find_one({'id': claim_id})
    if not claim:
        raise HTTPException(status_code=404, detail='Claim not found')
    member = await db.members.find_one({'id': claim['member_id'], 'user_id': actor,
                                       'group_id': claim['group_id'], 'status': 'active'})
    if not member:
        raise HTTPException(status_code=403, detail='You may only dismiss your own rejected claim')
    if claim.get('claim_status') != 'rejected':
        raise HTTPException(status_code=409, detail='Only rejected claims can be dismissed')
    result = await db.claims.update_one({'id': claim_id, 'claim_status': 'rejected'},
        {'$set': {'dismissed_by_user_id': actor, 'dismissed_at': datetime.utcnow()}})
    if not result.matched_count:
        raise HTTPException(status_code=409, detail='Claim changed. Please refresh.')
    return {'message': 'Claim removed from your view'}


@api_router.get("/treasurer/groups/{group_id}/claims")
async def get_group_claims(group_id: str, authorization: Optional[str] = Header(None)):
    """Return claims for a group only to an authenticated admin/treasurer."""
    user_id = authenticated_user_id(authorization)
    group = await verify_user_is_group_treasurer(user_id, group_id)

    records = await db.claims.find({
        "group_id": group_id
    }).to_list(None)

    claims = []
    for claim in records:
        member = await db.members.find_one({
            "id": claim.get("member_id"),
            "group_id": group_id
        })
        person = await db.users.find_one({
            "id": member.get("user_id")
        }) if member else None

        claims.append({
            "claim_id": claim.get("id"),
            "group_id": group_id,
            "group_name": group.get("group_name"),
            "member_name": person.get("full_name") if person else "Member",
            "amount": claim.get("claim_amount"),
            "reason": claim.get("reason"),
            "status": claim.get("claim_status"),
            "submitted_at": claim.get("submitted_at"),
            "scheduled_claim_date": claim.get("scheduled_claim_date"),
            "actual_amount_paid": claim.get("actual_amount_paid"),
            "actual_payment_date": claim.get("actual_payment_date"),
            "rejection_reason": claim.get("rejection_reason"),
        })

    claims.sort(
        key=lambda item: item.get("submitted_at")
        or item.get("scheduled_claim_date")
        or datetime.min,
        reverse=True
    )

    return {"claims": claims}


@api_router.post("/treasurer/groups/{group_id}/claims/{claim_id}/record-payment")
async def record_claim_payment(
    group_id: str,
    claim_id: str,
    data: ClaimPaymentRecord,
    authorization: Optional[str] = Header(None)
):
    """Record an externally completed payout; this endpoint never moves money."""
    user_id = authenticated_user_id(authorization)
    await verify_user_is_group_treasurer(user_id, group_id)
    claim = await db.claims.find_one({"id": claim_id, "group_id": group_id})
    if not claim:
        raise HTTPException(status_code=404, detail="Claim not found")

    total = Decimal(str(data.actual_amount_paid))
    expected = Decimal(str(data.expected_actual_amount_paid))
    if total.as_tuple().exponent < -2 or expected.as_tuple().exponent < -2:
        raise HTTPException(status_code=422, detail="Payment amounts must have at most two decimal places")
    if data.actual_payment_date > datetime.now(BUSINESS_TIMEZONE).date():
        raise HTTPException(status_code=422, detail="Actual payment date cannot be in the future")

    # The same actor/base/total/date identifies one recording, including a lost-response retry.
    payment_id = str(uuid.uuid5(uuid.NAMESPACE_URL,
        f"clubvel:claim-payment:{group_id}:{claim_id}:{user_id}:{expected:.2f}:{total:.2f}:{data.actual_payment_date.isoformat()}"))
    if any(payment.get('id') == payment_id for payment in (claim.get('payout_payments') or [])):
        return {"claim_id": claim_id, "status": claim['claim_status'],
                "actual_amount_paid": claim['actual_amount_paid'],
                "actual_payment_date": claim['actual_payment_date'], "already_recorded": True}

    if claim.get('claim_status') != 'approved':
        raise HTTPException(status_code=409, detail="Only approved claims awaiting payout can have payment recorded")
    previous = Decimal(str(claim.get('actual_amount_paid') or 0))
    approved = Decimal(str(claim['claim_amount']))
    if previous != expected:
        raise HTTPException(status_code=409, detail="The recorded payment changed. Refresh before recording payment.")
    if total <= previous or total > approved:
        raise HTTPException(status_code=422, detail="Total paid must exceed the amount already recorded and cannot exceed the approved amount")

    now = datetime.utcnow()
    paid_on = datetime.combine(data.actual_payment_date, datetime.min.time())
    new_status = 'paid' if total == approved else 'approved'
    payment = {"id": payment_id, "recorded_by_user_id": user_id, "recorded_at": now,
               "amount": float(total - previous), "previous_amount_paid": float(previous),
               "total_amount_paid": float(total), "actual_payment_date": paid_on}
    result = await db.claims.update_one(
        {"id": claim_id, "group_id": group_id, "claim_status": "approved",
         "claim_amount": claim['claim_amount'], "actual_amount_paid": claim.get('actual_amount_paid')},
        {"$set": {"actual_amount_paid": float(total), "actual_payment_date": paid_on, "claim_status": new_status},
         "$push": {"payout_payments": payment}}
    )
    if result.modified_count != 1:
        # If an identical concurrent request won, return its receipt without another write.
        current = await db.claims.find_one({"id": claim_id, "group_id": group_id})
        if current and any(p.get('id') == payment_id for p in (current.get('payout_payments') or [])):
            return {"claim_id": claim_id, "status": current['claim_status'],
                    "actual_amount_paid": current['actual_amount_paid'],
                    "actual_payment_date": current['actual_payment_date'], "already_recorded": True}
        raise HTTPException(status_code=409, detail="This claim changed. Refresh before recording payment.")
    return {"claim_id": claim_id, "status": new_status, "actual_amount_paid": float(total),
            "actual_payment_date": paid_on, "already_recorded": False}


@api_router.post("/treasurer/groups/{group_id}/claims/{claim_id}/payout-date")
async def set_claim_payout_date(
    group_id: str,
    claim_id: str,
    data: ClaimPayoutDate,
    authorization: Optional[str] = Header(None)
):
    """Schedule an approved claim without recording payment or changing its amount."""
    user_id = authenticated_user_id(authorization)
    await verify_user_is_group_treasurer(user_id, group_id)
    claim = await db.claims.find_one({"id": claim_id, "group_id": group_id})
    if not claim:
        raise HTTPException(status_code=404, detail="Claim not found")
    if claim.get("claim_status") != "approved" or (claim.get("actual_amount_paid") or 0) >= claim["claim_amount"]:
        raise HTTPException(status_code=409, detail="Only approved claims awaiting payout can be scheduled")

    scheduled = datetime.combine(data.scheduled_claim_date, datetime.min.time())
    result = await db.claims.update_one(
        {"id": claim_id, "group_id": group_id, "claim_status": "approved",
         "actual_amount_paid": claim.get("actual_amount_paid")},
        {"$set": {"scheduled_claim_date": scheduled,
                  "payout_scheduled_by_user_id": user_id, "payout_scheduled_at": datetime.utcnow()}}
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail="This claim changed. Please refresh before scheduling.")
    return {"claim_id": claim_id, "scheduled_claim_date": scheduled}


@api_router.post("/treasurer/groups/{group_id}/claims/{claim_id}/review")
async def review_group_claim(
    group_id: str,
    claim_id: str,
    data: ClaimReview,
    authorization: Optional[str] = Header(None)
):
    """Approve or reject a pending member claim."""
    user_id = authenticated_user_id(authorization)
    await verify_user_is_group_treasurer(user_id, group_id)

    action = data.action.strip().lower()
    if action not in ("approve", "reject"):
        raise HTTPException(
            status_code=422,
            detail="Action must be approve or reject"
        )

    claim = await db.claims.find_one({
        "id": claim_id,
        "group_id": group_id
    })
    if not claim:
        raise HTTPException(status_code=404, detail="Claim not found")

    retry_rejection = (data.action.strip().lower() == "reject" and claim.get("claim_status") == "rejected"
                       and claim.get("reviewed_by_treasurer_id") == user_id
                       and claim.get("rejection_reason") == (data.rejection_reason or "").strip())
    if claim.get("claim_status") != "pending_review" and not retry_rejection:
        raise HTTPException(
            status_code=409,
            detail="Only pending claims can be reviewed"
        )

    rejection_reason = (
        data.rejection_reason.strip()
        if data.rejection_reason else ""
    )

    if action == "reject" and not rejection_reason:
        raise HTTPException(
            status_code=422,
            detail="Please provide a reason for rejecting the claim"
        )

    if len(rejection_reason) > 1000:
        raise HTTPException(
            status_code=422,
            detail="Rejection reason must be 1000 characters or fewer"
        )

    new_status = "approved" if action == "approve" else "rejected"
    now = datetime.utcnow()

    result = await db.claims.update_one(
        {
            "id": claim_id,
            "group_id": group_id,
            "claim_status": "pending_review"
        },
        {
            "$set": {
                "claim_status": new_status,
                "reviewed_at": now,
                "reviewed_by_treasurer_id": user_id,
                "rejection_reason": rejection_reason if action == "reject" else None,
            }
        }
    )

    if result.modified_count != 1 and not retry_rejection:
        raise HTTPException(status_code=409, detail="This claim has already been reviewed. Please refresh.")
    if action == 'reject':
        member = await db.members.find_one({'id': claim['member_id'], 'group_id': group_id})
        group = await db.groups.find_one({'id': group_id})
        if member and group:
            alert_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f'clubvel:claim-rejected:{claim_id}'))
            alert = Alert(id=alert_id, user_id=member['user_id'], group_id=group_id,
                          alert_type='claim_rejected', claim_id=claim_id,
                          alert_message=f"Your R{claim['claim_amount']:,.2f} claim for {group['group_name']} was rejected. Reason: {rejection_reason}",
                          action_url='/(member)/claims')
            await db.alerts.update_one({'_id': alert_id}, {'$setOnInsert': alert.dict()}, upsert=True)

    return {
        "claim_id": claim_id,
        "status": new_status,
        "message": "Claim approved" if action == "approve" else "Claim rejected"
    }


# ==================== ADMIN ENDPOINTS ====================

@api_router.get("/admin/stats/{user_id}")
async def get_admin_stats(user_id: str, authorization: str | None = Header(None)):
    """Get admin statistics for profile display"""
    require_account_owner(user_id, authorization)
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    # Get all groups managed by this admin
    groups = await verify_treasurer_owns_groups(user_id)
    
    clubs_managed = len(groups)
    total_members = 0
    total_collected = 0.0
    
    for group in groups:
        # Count members
        member_count = await db.members.count_documents({"group_id": group['id'], "status": "active"})
        total_members += member_count
        
        # Sum confirmed contributions
        contributions = await db.contributions.find({
            "group_id": group['id'],
            "contribution_status": "confirmed"
        }).to_list(10000)
        
        for c in contributions:
            total_collected += c.get('amount_paid', 0)
    
    return {
        "clubs_managed": clubs_managed,
        "total_members": total_members,
        "total_collected": total_collected
    }

@api_router.get("/admin/clubs/{user_id}")
async def get_admin_clubs(user_id: str, authorization: str | None = Header(None)):
    """Get all clubs managed by an admin"""
    require_account_owner(user_id, authorization)
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    groups = await verify_treasurer_owns_groups(user_id)
    
    clubs = []
    for group in groups:
        member_count = await db.members.count_documents({"group_id": group['id'], "status": "active"})
        clubs.append({
            "id": group['id'],
            "name": group['group_name'],
            "member_count": member_count,
            "monthly_contribution": group['monthly_contribution']
        })
    
    return {"clubs": clubs}

@api_router.get("/admin/payout-schedules/{user_id}")
async def get_admin_payout_schedules(user_id: str, authorization: str | None = Header(None)):
    """Get payout schedules for all clubs managed by an admin"""
    require_account_owner(user_id, authorization)
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    groups = await verify_treasurer_owns_groups(user_id)
    
    # Only explicitly stored claims support a schedule. Membership ordering and
    # contribution configuration never establish a recipient, amount or date.
    schedules = []
    for group in groups:
        claims = await db.claims.find({'group_id': group['id']}).sort('scheduled_claim_date', 1).to_list(None)
        for claim in claims:
            member = await db.members.find_one({'id': claim['member_id'], 'group_id': group['id']})
            recipient = await db.users.find_one({'id': member['user_id']}) if member else None
            scheduled = claim.get('scheduled_claim_date')
            schedules.append({
                'claim_id': claim['id'], 'club_name': group['group_name'],
                'recipient': recipient.get('full_name') if recipient else None,
                'payout_date': scheduled.strftime('%Y-%m-%d') if scheduled else None,
                'amount': claim.get('claim_amount'), 'status': claim.get('claim_status'),
            })

    return {"schedules": schedules}

@api_router.get("/admin/dashboard/{user_id}")
async def get_admin_dashboard(user_id: str, authorization: str | None = Header(None)):
    """Get admin/treasurer dashboard data"""
    require_account_owner(user_id, authorization)
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    # Get all groups managed by this admin
    groups = await verify_treasurer_owns_groups(user_id)
    
    total_clubs = len(groups)
    total_members = 0
    total_collected_this_month = 0.0
    late_members_count = 0
    urgent_alerts = []
    urgent_alerts_by_group = {}
    clubs_data = []
    next_claim = None
    authoritative_details = []
    financial_period = datetime.now(BUSINESS_TIMEZONE)
    
    now = datetime.utcnow()
    
    for group in groups:
        # Get members
        members = await db.members.find({"group_id": group['id'], "status": "active"}).to_list(100)
        member_count = len(members)
        total_members += member_count
        
        collected = 0.0
        expected = group['monthly_contribution'] * member_count
        late_in_club = 0
        
        for member in members:
            # Get current month contribution
            contribution = await db.contributions.find_one({
                "member_id": member['id'],
                "group_id": group['id'],
                "month": now.month,
                "year": now.year
            })
            
            if contribution:
                if contribution['contribution_status'] == 'confirmed':
                    collected += contribution.get('amount_paid', 0)
                    total_collected_this_month += contribution.get('amount_paid', 0)
                elif contribution['contribution_status'] in ['late', 'pending']:
                    # Check if actually late
                    due_date = datetime(now.year, now.month, min(group['payment_due_date'], 28))
                    if now > due_date + timedelta(days=2):
                        late_in_club += 1
                        late_members_count += 1
                        
                        # Get member user info for urgent alert
                        member_user = await db.users.find_one({"id": member['user_id']})
                        if member_user and urgent_alerts_by_group.get(group['id'], 0) < 5:
                            urgent_alerts_by_group[group['id']] = urgent_alerts_by_group.get(group['id'], 0) + 1
                            days_late = (now - due_date).days
                            urgent_alerts.append({
                                "group_id": group['id'],
                                "contribution_id": contribution['id'],
                                "user_id": member['user_id'],
                                "member_name": member_user['full_name'],
                                "group_name": group['group_name'],
                                "days_late": days_late,
                                "amount": group['monthly_contribution'],
                                "phone": member_user['phone_number']
                            })
        
        recorded = await db.contributions.find({'group_id': group['id'], 'month': financial_period.month, 'year': financial_period.year}, contribution_metadata_projection()).to_list(None)
        recorded_details = [financial_details(record, contribution_outstanding) for record in recorded]
        authoritative_details.extend(recorded_details)
        recorded_summary = financial_totals(recorded_details)
        clubs_data.append({
            "id": group['id'],
            "name": group['group_name'],
            "member_count": member_count,
            "due_date": group['payment_due_date'],
            "collected": collected,
            "expected": expected,
            "status": "active",
            "late_count": late_in_club,
            "financial_summary": recorded_summary,
            "contribution_mode": group.get("contribution_mode", "fixed_monthly"),
            "target_amount_per_member": group.get("target_amount_per_member"),
            "period": {"month": financial_period.month, "year": financial_period.year, "timezone": "Africa/Johannesburg"}
        })
    
    return {
        "summary": {
            "total_clubs": total_clubs,
            "total_members": total_members,
            "total_collected_this_month": total_collected_this_month,
            "late_members_count": late_members_count,
            "confirmed_collected_current_period": financial_totals(authoritative_details)["collected"],
            "financial_period": {"month": financial_period.month, "year": financial_period.year, "timezone": "Africa/Johannesburg"}
        },
        "urgent_alerts": urgent_alerts,
        "clubs": clubs_data,
        "next_claim": next_claim
    }


# ==================== GROUP/CLUB MANAGEMENT ====================

class CreateGroupRequest(BaseModel):
    group_name: str
    group_type: str = "savings"
    contribution_mode: str = "fixed_monthly"
    monthly_contribution: float = 0
    destination: Optional[str] = None
    target_amount_per_member: Optional[float] = None
    target_date: Optional[str] = None
    payment_due_date: int = 25
    bank_name: Optional[str] = None
    bank_account_number: Optional[str] = None
    bank_account_holder: Optional[str] = None
    admin_user_id: str
    payment_reference_prefix: str = "CLB"
    start_date: Optional[str] = None
    description: Optional[str] = None

@api_router.post("/groups/create")
async def create_group(data: CreateGroupRequest, authorization: Optional[str] = Header(None)):
    if authenticated_user_id(authorization) != data.admin_user_id:
        raise HTTPException(status_code=403, detail="You may only create a group for yourself")
    """Create a new club/group"""
    # Verify admin user exists
    admin_user = await db.users.find_one({"id": data.admin_user_id})
    if not admin_user:
        raise HTTPException(status_code=404, detail="Admin user not found")
    
    # Create group
    group_id = str(uuid.uuid4())
    start_date = datetime.fromisoformat(data.start_date.replace('Z', '+00:00')) if data.start_date else datetime.utcnow()
    
    group = {
        "id": group_id,
        "group_name": data.group_name,
        "group_type": data.group_type,
        "contribution_mode": data.contribution_mode,
        "monthly_contribution": data.monthly_contribution,
        "destination": data.destination,
        "target_amount_per_member": data.target_amount_per_member,
        "target_date": data.target_date,
        "payment_due_date": data.payment_due_date,
        "bank_name": encrypt_sensitive_field(data.bank_name) if data.bank_name else None,
        "bank_account_number": encrypt_sensitive_field(data.bank_account_number) if data.bank_account_number else None,
        "bank_account_holder": encrypt_sensitive_field(data.bank_account_holder) if data.bank_account_holder else None,
        "payment_reference_prefix": data.payment_reference_prefix,
        "start_date": start_date,
        "status": "active",
        "treasurer_user_id": data.admin_user_id,
        "admin_user_ids": [data.admin_user_id],  # Support for multiple admins (max 5)
        "max_admins": 5,
        "description": data.description,
        "created_at": datetime.utcnow()
    }
    
    await db.groups.insert_one(group)
    
    # Add creator as first member with admin role
    member = {
        "id": str(uuid.uuid4()),
        "user_id": data.admin_user_id,
        "group_id": group_id,
        "unique_reference_code": f"{data.payment_reference_prefix}001",
        "date_joined_group": datetime.utcnow(),
        "status": "active",
        "role_in_group": "admin",
        "payout_position": 1
    }
    
    await db.members.insert_one(member)
    
    # Update user's stokvel_memberships array with contextual role
    await db.users.update_one(
        {"id": data.admin_user_id},
        {
            "$addToSet": {
                "stokvel_memberships": {
                    "stokvel_id": group_id,
                    "role": "admin",
                    "joined_at": datetime.utcnow(),
                    "status": "active"
                }
            }
        }
    )
    
    await ensure_monthly_contribution(group, member)

    logging.info(f"Group created: {data.group_name} by user {data.admin_user_id}")
    
    return {
        "message": "Club created successfully",
        "group_id": group_id,
        "group_name": data.group_name
    }



class UpdateGroupRequest(BaseModel):
    group_id: str
    admin_user_id: str
    group_name: Optional[str] = None
    group_type: Optional[str] = None
    monthly_contribution: Optional[float] = None
    payment_due_date: Optional[int] = None
    bank_name: Optional[str] = None
    bank_account_number: Optional[str] = None
    bank_account_holder: Optional[str] = None
    description: Optional[str] = None

@api_router.put("/groups/update")
async def update_group(data: UpdateGroupRequest, authorization: str | None = Header(None)):
    """Update an existing club/group"""
    require_account_owner(data.admin_user_id, authorization)
    # Find the group
    group = await db.groups.find_one({"id": data.group_id})
    if not group:
        raise HTTPException(status_code=404, detail="Club not found")
    
    await verify_user_is_group_treasurer(data.admin_user_id, data.group_id)
    
    # Build update dict with only provided fields
    update_fields = {}
    if data.group_name is not None:
        update_fields['group_name'] = data.group_name
    if data.group_type is not None:
        update_fields['group_type'] = data.group_type
    if data.monthly_contribution is not None:
        update_fields['monthly_contribution'] = data.monthly_contribution
    if data.payment_due_date is not None:
        update_fields['payment_due_date'] = data.payment_due_date
    if data.bank_name is not None:
        update_fields['bank_name'] = encrypt_sensitive_field(data.bank_name)
    if data.bank_account_number is not None:
        update_fields['bank_account_number'] = encrypt_sensitive_field(data.bank_account_number)
    if data.bank_account_holder is not None:
        update_fields['bank_account_holder'] = encrypt_sensitive_field(data.bank_account_holder)
    if data.description is not None:
        update_fields['description'] = data.description
    
    if not update_fields:
        return {"message": "No fields to update"}
    
    update_fields['updated_at'] = datetime.utcnow()
    
    await db.groups.update_one(
        {"id": data.group_id},
        {"$set": update_fields}
    )
    
    logging.info(f"Group updated: {data.group_id} by user {data.admin_user_id}")
    
    return {
        "message": "Club updated successfully",
        "group_id": data.group_id
    }

# ==================== DELETE CLUB ENDPOINT ====================

class DeleteClubRequest(BaseModel):
    group_id: str
    admin_user_id: str
    confirmation: str = "DELETE"

@api_router.delete("/groups/delete")
async def delete_club(data: DeleteClubRequest, authorization: str | None = Header(None)):
    """Delete a club/group (admin only)"""
    require_account_owner(data.admin_user_id, authorization)
    # Find the group
    group = await db.groups.find_one({"id": data.group_id})
    if not group:
        raise HTTPException(status_code=404, detail="Club not found")
    
    await verify_user_is_group_treasurer(data.admin_user_id, data.group_id)
    
    if data.confirmation != "DELETE":
        raise HTTPException(status_code=400, detail="Confirmation required")
    
    # Close new reservations first. Every eligible issuer is now an existing
    # row; revoke those issuers before the separate prepared-recipient sweep.
    await db.groups.update_one({"id": data.group_id}, {"$set": {"admin_invitations_closed": True}})
    await db.members.update_many(
        {"group_id": data.group_id, "role_in_group": {"$in": ["admin", "treasurer"]}},
        {"$set": {"status": "removed"}})
    # Any receipt that won before issuer revocation already has its recipient
    # row. This sweep fences projection before the Club becomes inactive.
    await db.members.update_many({"group_id": data.group_id}, {"$set": {"status": "removed"}})
    await db.groups.update_one({"id": data.group_id}, {"$set": {"status": "deleting"}})
    # Keep Admin/grant and explicit legacy-owner tombstones. Historical owner
    # metadata must not recreate a demoted membership during Club deletion.
    await db.members.delete_many({
        "group_id": data.group_id, "role_in_group": {"$nin": ["admin", "treasurer"]},
        "user_id": {"$nin": list(set(group.get('admin_user_ids', [])) | {group.get('treasurer_user_id')})},
        "admin_invitation_decisions": {"$exists": False},
        "admin_invitation_id": {"$exists": False}, "admin_grant_applied": {"$exists": False}
    })
    
    # Delete all contributions for this group
    await db.contributions.delete_many({"group_id": data.group_id})
    
    # Delete the group
    await db.groups.delete_one({"id": data.group_id})
    
    logging.info(f"Club deleted: {data.group_id} by user {data.admin_user_id}")
    
    return {"message": "Club deleted successfully"}

# ==================== DELETE MEMBER ENDPOINT ====================

class DeleteMemberRequest(BaseModel):
    group_id: str
    member_user_id: str
    admin_user_id: str
    reason: Optional[str] = None

@api_router.delete("/groups/member/delete")
async def delete_member(data: DeleteMemberRequest, authorization: str | None = Header(None)):
    """Remove a member from a club (admin only, notifies the member)"""
    require_account_owner(data.admin_user_id, authorization)
    # Find the group
    group = await db.groups.find_one({"id": data.group_id})
    if not group:
        raise HTTPException(status_code=404, detail="Club not found")
    
    await verify_user_is_group_treasurer(data.admin_user_id, data.group_id)
    admin_user_ids = group.get('admin_user_ids', [])
    
    # Can't delete self if you're the only admin
    if data.member_user_id == data.admin_user_id:
        if len(admin_user_ids) <= 1:
            raise HTTPException(status_code=400, detail="Cannot remove yourself as the only admin. Transfer admin rights first.")
    
    # Find and remove the member
    member = await db.members.find_one({
        "group_id": data.group_id,
        "user_id": data.member_user_id
    })
    
    if not member:
        raise HTTPException(status_code=404, detail="Member not found in this club")
    
    # Ordinary Member removal retains its old behavior; any possible Admin
    # grant keeps the exact membership as a revocation/receipt tombstone.
    deleted = await db.members.delete_one({
        "id": member['id'], "role_in_group": {"$nin": ["admin", "treasurer"]},
        "admin_invitation_id": {"$exists": False},
        "admin_invitation_decisions": {"$exists": False}
    })
    if not deleted.deleted_count:
        await db.members.update_one(
            {"id": member['id']},
            {"$set": {"status": "removed", "removed_at": datetime.now(UTC).replace(tzinfo=None)}})
    
    # Remove from admin list if they were an admin
    if data.member_user_id in admin_user_ids:
        await db.groups.update_one(
            {"id": data.group_id},
            {"$pull": {"admin_user_ids": data.member_user_id}}
        )
    
    # Get member details for notification
    removed_user = await db.users.find_one({"id": data.member_user_id})
    
    # TODO: Send notification to removed member (SMS/WhatsApp when Twilio is configured)
    # For now, log the removal
    logging.info(f"Member {data.member_user_id} removed from club {data.group_id} by admin {data.admin_user_id}. Reason: {data.reason}")
    
    return {
        "message": "Member removed successfully",
        "notification_sent": True,  # Will be true when Twilio is configured
        "notification_note": "Demo mode - notification logged. Real SMS will be sent when Twilio is configured."
    }

# ==================== INVITE ADMIN ENDPOINT ====================

class InviteAdminRequest(BaseModel):
    group_id: str
    admin_user_id: str | None = None  # Compatibility only; never authorization.
    new_admin_phone: str
    channel: Literal["whatsapp", "sms"] = "whatsapp"


@api_router.post("/groups/admin/invite")
async def invite_admin(data: InviteAdminRequest, authorization: str | None = Header(None)):
    """Invite an addressed person; no role or membership is granted here."""
    actor = authenticated_user_id(authorization)
    inviter = await verify_user_exists(actor)
    group = await verify_user_is_group_treasurer(actor, data.group_id)
    if group.get('status') != 'active':
        raise HTTPException(403, 'An active group is required')
    try:
        phone = format_phone_number(data.new_admin_phone)
        aliases = phone_variants(data.new_admin_phone)
    except ValueError as error:
        raise HTTPException(422, str(error))
    recipient = await db.users.find_one({'phone_number': {'$in': aliases}})
    if recipient:
        membership = await db.members.find_one({'group_id': data.group_id, 'user_id': recipient['id']})
        if membership and membership.get('status') == 'invitation_accepting':
            previous = await db.invitations.find_one({'id': membership.get('admin_invitation_id')})
            if previous and previous.get('intended_role') == 'admin' and previous.get('status') in ('declined', 'expired'):
                decision = await grant_decision(db, previous)
                if decision and decision['decision'] == 'cancelled':
                    await cancel_admin_grant(db, previous, previous['status'])
                    membership = await db.members.find_one({'group_id': data.group_id, 'user_id': recipient['id']})
        if membership and membership.get('status') != 'active':
            raise HTTPException(400, 'This person has an inactive or removed membership; it cannot be reactivated by an invitation')
        if ((membership and membership.get('role_in_group') in ('admin', 'treasurer')) or
                (not membership and recipient['id'] in set(group.get('admin_user_ids', [])) | {group.get('treasurer_user_id')})):
            raise HTTPException(400, 'This person is already an Admin of this club')
    invitation, group, reused = await reserve_invitation(
        db, data.group_id, phone, aliases, 'admin', inviter)
    if recipient:
        alert_id = str(uuid.uuid5(uuid.NAMESPACE_URL, 'clubvel:admin-invitation:' + invitation['id']))
        alert = Alert(id=alert_id, user_id=recipient['id'], group_id=group['id'],
                      alert_type='admin_invitation',
                      alert_message=f"{invitation['treasurer_name']} invited you to become an Admin of {group['group_name']}. Open My Clubvel → Join Group to review and accept or decline.")
        await db.alerts.update_one({'_id': alert_id}, {'$setOnInsert': alert.dict()}, upsert=True)
    validity = f"Your invitation expires on {invitation['expires_at'].strftime('%d %b %Y')} (UTC)."
    message = (f"{invitation['treasurer_name']} invited you to become an Admin of {group['group_name']} on Clubvel. "
               "Sign in or register with this mobile number, then open My Clubvel → Join Group to review and accept. " + validity)
    delivery_status = 'ready'
    if data.channel == 'sms':
        from services.notification_service import send_invitation_sms
        try:
            result = await send_invitation_sms(phone, message)
            delivery_status = 'mock' if result.get('mock') else 'submitted' if result.get('success') else 'failed'
        except Exception:  # noqa: BLE001 - Delivery failure must preserve the invitation.
            delivery_status = 'failed'
    return {'message': 'Admin invitation created', 'invitation_id': invitation['id'],
            'phone_number': phone, 'invitation_message': message,
            'intended_role': 'admin', 'reused': reused,
            'expires_at': invitation['expires_at'].isoformat(), 'delivery_status': delivery_status}


@api_router.get("/groups/{group_id}")
async def get_group_details(group_id: str, user_id: str, authorization: str | None = Header(None)):
    """Get details of a specific group"""
    require_account_owner(user_id, authorization)
    group = await db.groups.find_one({"id": group_id})
    if not group:
        raise HTTPException(status_code=404, detail="Club not found")
    
    membership = await verify_user_is_group_member(user_id, group_id)
    is_admin = membership.get('role_in_group') in ['admin', 'treasurer']
    
    # Get member count
    member_count = await db.members.count_documents({"group_id": group_id, "status": "active"})
    
    return {
        "id": group['id'],
        "group_name": group['group_name'],
        "group_type": group.get('group_type', 'savings'),
        "monthly_contribution": group['monthly_contribution'],
        "payment_due_date": group['payment_due_date'],
        "bank_name": decrypt_sensitive_field(group.get('bank_name', '')) if is_admin else '****',
        "bank_account_number": decrypt_sensitive_field(group.get('bank_account_number', '')) if is_admin else '****',
        "bank_account_holder": decrypt_sensitive_field(group.get('bank_account_holder', '')) if is_admin else '****',
        "description": group.get('description'),
        "member_count": member_count,
        "status": group.get('status', 'active'),
        "created_at": group.get('created_at'),
        "is_admin": is_admin
    }




# ==================== MEMBER ROUTES ====================

class PersonalProfileUpdate(BaseModel):
    full_name: str

    model_config = {'extra': 'forbid'}


@api_router.put("/user/profile")
async def update_personal_profile(data: PersonalProfileUpdate, authorization: Optional[str] = Header(None)):
    """Update only the authenticated person's display name, never identity or roles."""
    actor = authenticated_user_id(authorization)
    name = ' '.join(data.full_name.split())
    if not 2 <= len(name) <= 100 or not any(character.isalpha() for character in name):
        raise HTTPException(status_code=422, detail="Enter a name between 2 and 100 characters")
    if any(ord(character) < 32 for character in data.full_name):
        raise HTTPException(status_code=422, detail="Name must not contain control characters")
    if not all(unicodedata.category(character)[0] in ('L', 'M') or character in " '-.‘’" for character in name):
        raise HTTPException(status_code=422, detail="Use letters, spaces, apostrophes, periods or hyphens in your name")
    user = await db.users.find_one({"id": actor, "status": {"$ne": "inactive"}})
    if not user:
        raise HTTPException(status_code=404, detail="Active user not found")
    result = await db.users.update_one({"id": actor, "status": {"$ne": "inactive"}}, {"$set": {"full_name": name}})
    if not result.matched_count:
        raise HTTPException(status_code=404, detail="Active user not found")
    return {"full_name": name}


class ContactVisibilityUpdate(BaseModel):
    share_mobile_with_clubs: StrictBool


@api_router.get("/user/contact-visibility/{user_id}")
async def get_contact_visibility(user_id: str, authorization: Optional[str] = Header(None)):
    require_account_owner(user_id, authorization)
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "status": 1, "share_mobile_with_clubs": 1})
    if not user or user.get("status", "active") != "active":
        raise HTTPException(status_code=403, detail="Active account required")
    return {"share_mobile_with_clubs": user.get("share_mobile_with_clubs") is True}


@api_router.put("/user/contact-visibility/{user_id}")
async def update_contact_visibility(user_id: str, data: ContactVisibilityUpdate, authorization: Optional[str] = Header(None)):
    require_account_owner(user_id, authorization)
    user = await db.users.find_one({"id": user_id})
    if not user or user.get("status", "active") != "active":
        raise HTTPException(status_code=403, detail="Active account required")
    result = await db.users.update_one({"id": user_id, "status": user.get("status")},
                                       {"$set": {"share_mobile_with_clubs": data.share_mobile_with_clubs}})
    if not result.matched_count:
        raise HTTPException(status_code=409, detail="Account changed; refresh your preference")
    return {"share_mobile_with_clubs": data.share_mobile_with_clubs}


class ProfilePhotoUpdate(BaseModel):
    user_id: str
    profile_photo: Optional[str] = None  # null removes the profile photo

@api_router.post("/user/profile-photo")
async def update_profile_photo(data: ProfilePhotoUpdate, authorization: Optional[str] = Header(None)):
    """Update user's profile photo"""
    if authenticated_user_id(authorization) != data.user_id:
        raise HTTPException(status_code=403, detail="You may only update your own profile")
    user = await db.users.find_one({"id": data.user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    if data.profile_photo:
        await db.users.update_one(
            {"id": data.user_id},
            {"$set": {"profile_photo": data.profile_photo}}
        )
        return {"message": "Profile photo updated successfully"}

    await db.users.update_one(
        {"id": data.user_id},
        {"$unset": {"profile_photo": ""}}
    )
    return {"message": "Profile photo removed successfully"}


@api_router.get("/alerts/{user_id}")
async def get_user_alerts(user_id: str, authorization: Optional[str] = Header(None)):
    if authenticated_user_id(authorization) != user_id:
        raise HTTPException(status_code=403, detail="You may only view your own alerts")
    records = await db.alerts.find({"user_id": user_id, "dismissed": {"$ne": True}}, {"_id": 0}).sort("created_at", -1).to_list(1000)
    return {"alerts": records}


@api_router.post('/alerts/{alert_id}/dismiss')
async def dismiss_alert(alert_id: str, authorization: Optional[str] = Header(None)):
    actor = authenticated_user_id(authorization)
    result = await db.alerts.update_one({'id': alert_id, 'user_id': actor},
        {'$set': {'dismissed': True, 'dismissed_at': datetime.utcnow()}})
    if not result.matched_count:
        raise HTTPException(status_code=404, detail='Alert not found')
    return {'message': 'Alert dismissed'}


# ==================== NOTIFICATION PREFERENCES ====================

@api_router.get("/user/notification-preferences/{user_id}")
async def get_notification_preferences(user_id: str, authorization: Optional[str] = Header(None)):
    """Get user's notification preferences. Creates default (all OFF) if not exists."""
    if authenticated_user_id(authorization) != user_id:
        raise HTTPException(status_code=403, detail="You may only view your own notification preferences")
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    # Find existing preferences
    prefs = await db.notification_preferences.find_one({"user_id": user_id})
    
    if not prefs:
        # Create default preferences (all OFF for POPIA compliance)
        default_prefs = NotificationPreferences(user_id=user_id)
        await db.notification_preferences.insert_one(default_prefs.dict())
        prefs = default_prefs.dict()
    
    return {
        "user_id": prefs['user_id'],
        "contribution_reminders": prefs.get('contribution_reminders', False),
        "claim_updates": prefs.get('claim_updates', False),
        "group_announcements": prefs.get('group_announcements', False),
        "updated_at": prefs.get('updated_at', datetime.utcnow()).isoformat() if isinstance(prefs.get('updated_at'), datetime) else prefs.get('updated_at')
    }


@api_router.put("/user/notification-preferences")
async def update_notification_preferences(prefs_update: NotificationPreferencesUpdate, authorization: Optional[str] = Header(None)):
    """Update user's notification preferences"""
    if authenticated_user_id(authorization) != prefs_update.user_id:
        raise HTTPException(status_code=403, detail="You may only update your own notification preferences")
    user = await db.users.find_one({"id": prefs_update.user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    # Find or create preferences
    existing = await db.notification_preferences.find_one({"user_id": prefs_update.user_id})
    
    update_data = {"updated_at": datetime.utcnow()}
    
    if prefs_update.contribution_reminders is not None:
        update_data["contribution_reminders"] = prefs_update.contribution_reminders
    if prefs_update.claim_updates is not None:
        update_data["claim_updates"] = prefs_update.claim_updates
    if prefs_update.group_announcements is not None:
        update_data["group_announcements"] = prefs_update.group_announcements
    
    if existing:
        await db.notification_preferences.update_one(
            {"user_id": prefs_update.user_id},
            {"$set": update_data}
        )
    else:
        # Create new with defaults, then apply updates
        new_prefs = NotificationPreferences(user_id=prefs_update.user_id)
        prefs_dict = new_prefs.dict()
        prefs_dict.update(update_data)
        await db.notification_preferences.insert_one(prefs_dict)
    
    # Return updated preferences
    updated = await db.notification_preferences.find_one({"user_id": prefs_update.user_id})
    
    logging.info(f"Notification preferences updated for user {prefs_update.user_id}: {update_data}")
    
    return {
        "message": "Notification preferences updated successfully",
        "preferences": {
            "contribution_reminders": updated.get('contribution_reminders', False),
            "claim_updates": updated.get('claim_updates', False),
            "group_announcements": updated.get('group_announcements', False)
        }
    }


async def check_user_notification_preference(user_id: str, notification_type: str) -> bool:
    """
    Check if user has opted in for a specific notification type.
    Returns False if no preference exists (default OFF for POPIA compliance).
    """
    prefs = await db.notification_preferences.find_one({"user_id": user_id})
    if not prefs:
        return False  # Default to OFF
    
    # Map notification type to preference field
    type_mapping = {
        "contribution_reminder": "contribution_reminders",
        "payment_reminder": "contribution_reminders",
        "payment_due": "contribution_reminders",
        "payment_late": "contribution_reminders",
        "claim_update": "claim_updates",
        "claim_upcoming": "claim_updates",
        "claim_paid": "claim_updates",
        "group_announcement": "group_announcements",
        "payment_confirmed": "contribution_reminders"
    }
    
    pref_field = type_mapping.get(notification_type, None)
    if not pref_field:
        return False
    
    return prefs.get(pref_field, False)


class DeleteAccountRequest(BaseModel):
    user_id: str
    confirmation: str = "DELETE"  # Must match to confirm


@api_router.delete("/user/delete-account")
async def delete_user_account(data: DeleteAccountRequest, authorization: Optional[str] = Header(None)):
    if authenticated_user_id(authorization) != data.user_id:
        raise HTTPException(status_code=403, detail="You may only delete your own account")
    """
    POPIA-compliant account deletion.
    - Deletes personal information (name, contact details, login credentials)
    - Keeps contribution/claims records but replaces member name with "Deleted Member"
    - Logs the deletion request with timestamp for compliance records
    """
    user = await db.users.find_one({"id": data.user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    if data.confirmation != "DELETE":
        raise HTTPException(status_code=400, detail="Confirmation text must be 'DELETE'")
    
    deletion_timestamp = datetime.utcnow()
    user_phone = user.get("phone_number", "unknown")
    user_name = user.get("full_name", "unknown")
    
    # 1. Log the deletion request for compliance records
    deletion_log = {
        "id": str(uuid.uuid4()),
        "original_user_id": data.user_id,
        "original_phone_hash": hash_password(user_phone),  # Hash for compliance, not reversible
        "deletion_reason": "user_requested",
        "deleted_at": deletion_timestamp,
        "data_retained": ["contributions", "claims"],
        "personal_data_deleted": ["full_name", "phone_number", "email", "password_hash", "profile_photo"]
    }
    await db.deletion_logs.insert_one(deletion_log)
    
    # Fence new Admin preparation before enumerating every membership.
    await db.users.update_one({"id": data.user_id}, {"$set": {"account_deletion_started": True}})
    # 2. Get all memberships for this user (including Admins beyond the first 100).
    memberships = await db.members.find({"user_id": data.user_id}).to_list(None)
    member_ids = [m["id"] for m in memberships]
    
    # 3. Update contribution records - replace with "Deleted Member" identifier
    # Keep the financial records but anonymize the member reference
    for member_id in member_ids:
        # Update the member record to show as deleted (keep for financial history)
        await db.members.update_one(
            {"id": member_id},
            {"$set": {
                "status": "deleted",
                "deleted_at": deletion_timestamp,
                "anonymized_name": "Deleted Member"
            }}
        )
    
    # 4. Update claims to anonymize member name (records kept for group accounting)
    await db.claims.update_many(
        {"member_id": {"$in": member_ids}},
        {"$set": {"anonymized": True}}
    )
    
    # 5. Update contributions to anonymize (records kept for group accounting)  
    await db.contributions.update_many(
        {"member_id": {"$in": member_ids}},
        {"$set": {"anonymized": True}}
    )
    
    # 6. Delete user's personal alerts
    await db.alerts.delete_many({"user_id": data.user_id})
    
    # 7. Delete trust score
    await db.trust_scores.delete_many({"user_id": data.user_id})
    
    # 8. Delete the user record (personal information)
    await db.users.delete_one({"id": data.user_id})
    
    logging.info(f"Account deletion completed for user {data.user_id} at {deletion_timestamp}")
    
    return {
        "message": "Account successfully deleted",
        "deleted_at": deletion_timestamp.isoformat(),
        "note": "Financial records have been retained with anonymized references for group accounting purposes"
    }


@api_router.get("/member/dashboard/{user_id}")
async def get_member_dashboard(user_id: str, authorization: str | None = Header(None)):
    require_account_owner(user_id, authorization)
    # Get user
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    contexts = await get_active_membership_contexts(user_id)
    memberships = [membership for membership, _group in contexts]
    
    total_saved = 0.0
    clubs = []
    overdue_count = 0
    upcoming_payments = 0
    upcoming_payout_amount = 0.0
    days_until_next_claim = None
    
    own_records = await get_person_contribution_records(user_id) if contexts else []
    confirmed_collected = financial_totals([financial_details(record, contribution_outstanding)
                                           for record, _membership, _group in own_records])['collected']
    for membership, group in contexts:
        
        # Financial reads must never settle a contribution or invent an obligation.
        now = datetime.now(BUSINESS_TIMEZONE)
        club_records = [record for record, _membership, _group in own_records
                        if record['group_id'] == group['id']]
        current_records = [record for record in club_records
                           if record['month'] == now.month and record['year'] == now.year]
        details = [financial_details(record, contribution_outstanding) for record in current_records]
        current_summary = financial_totals(details)
        states = [detail['payment_state'] for detail in details]
        status = ('invalid_amount' if 'invalid_amount' in states else
                  'proof_declined' if 'proof_declined' in states else
                  'proof_uploaded' if 'awaiting_confirmation' in states else
                  'pending' if 'awaiting_payment' in states else
                  'confirmed' if states and all(state in ('confirmed', 'excused') for state in states) else None)
        if status in ('pending', 'proof_uploaded', 'proof_declined'):
            upcoming_payments += sum(detail['outstanding_amount'] is not None and detail['outstanding_amount'] > 0
                                     for detail in details)
        if any(record.get('contribution_status') == 'late' and
               contribution_outstanding(record) not in (None, 0) for record in current_records):
            overdue_count += 1

        # Approval is not payment. Only approved outstanding claims contribute to this total.
        approved_claims = await db.claims.find({
            "member_id": membership["id"], "group_id": group["id"], "claim_status": "approved"
        }).to_list(None)
        upcoming_payout_amount += math.fsum(
            max(claim["claim_amount"] - (claim.get("actual_amount_paid") or 0), 0)
            for claim in approved_claims
        )

        # Compatibility: the installed APK sums raw confirmed payments for this membership.
        # Preserve the original 1000-record bound and reject unknowable legacy totals.
        legacy_records = await db.contributions.find({
            'member_id': membership['id'], 'contribution_status': 'confirmed'
        }).to_list(1000)
        if any(record.get('group_id') != group['id'] for record in legacy_records):
            raise HTTPException(status_code=409, detail='Confirmed payment ownership could not be verified. Please contact your group administrator.')
        legacy_amounts = [record.get('amount_paid') for record in legacy_records]
        if any(isinstance(amount, bool) or not isinstance(amount, (int, float)) or
               not math.isfinite(amount) or amount < 0 for amount in legacy_amounts):
            raise HTTPException(status_code=409, detail='Confirmed payment amounts could not be verified. Please contact your group administrator.')
        total_saved += sum(legacy_amounts)
        if not math.isfinite(total_saved):
            raise HTTPException(status_code=409, detail='Confirmed payment total could not be verified. Please contact your group administrator.')

        # Get member count
        member_count = await db.members.count_documents({"group_id": membership['group_id'], "status": "active"})
        
        clubs.append({
            "id": group['id'],
            "name": group['group_name'],
            "member_count": member_count,
            "monthly_contribution": group.get('monthly_contribution', 0),
            "group_type": group.get('group_type', 'savings'),
            "contribution_mode": group.get('contribution_mode', 'fixed_monthly'),
            "destination": group.get('destination'),
            "target_amount_per_member": group.get('target_amount_per_member'),
            "target_date": group.get('target_date'),
            "role": membership.get('role_in_group', 'member'),
            "financial_summary": current_summary,
            "status": status,
            "status_label": {
                "confirmed": "Paid",
                "pending": "Pending",
                "due": "Due Today",
                "late": "Late",
                "proof_uploaded": "Awaiting Confirmation",
                "proof_declined": "Proof Declined",
                "invalid_amount": "Invalid Amount"
            }.get(status, "Goal based" if group.get('contribution_mode') == 'flexible_goal' else "No contribution recorded")
        })
    
    # Get next claim
    next_claim = await db.claims.find_one(
        {"member_id": {"$in": [m['id'] for m in memberships]}, "claim_status": "upcoming"},
        sort=[("scheduled_claim_date", 1)]
    )
    
    if next_claim:
        days_until_next_claim = (next_claim['scheduled_claim_date'] - datetime.utcnow()).days

    claims_count = await db.claims.count_documents({
        "member_id": {"$in": [m['id'] for m in memberships]}
    })
    
    return {
        "user": {
            "id": user['id'],
            "full_name": user['full_name'],
            "first_name": user['full_name'].split()[0],
            "profile_photo": user.get('profile_photo')
        },
        "summary": {
            "total_saved": total_saved,
            "confirmed_collected": confirmed_collected,
            "confirmed_collected_availability": "UNAVAILABLE" if confirmed_collected is None else "AVAILABLE",
            "active_clubs": len(clubs),
            "upcoming_payments": upcoming_payments,
            "upcoming_payout_amount": round(upcoming_payout_amount, 2),
            "claims_count": claims_count,
            "days_until_next_claim": days_until_next_claim,
            "overdue_contributions": overdue_count
        },
        "clubs": clubs
    }


class UpdateGroupPhotoRequest(BaseModel):
    group_id: str
    photo_data_url: str = Field(..., min_length=1, max_length=1_500_000)


@api_router.put("/groups/photo")
async def update_group_photo(
    data: UpdateGroupPhotoRequest,
    authorization: Optional[str] = Header(None),
):
    """Save a club photo for all active members; only club admins may change it."""
    actor = authenticated_user_id(authorization)
    group = await db.groups.find_one({"id": data.group_id, "status": "active"})
    if not group:
        raise HTTPException(status_code=404, detail="Active club not found")

    membership = await db.members.find_one({
        "user_id": actor,
        "group_id": data.group_id,
        "status": "active",
    })
    if not membership or membership.get("role_in_group") != "admin":
        raise HTTPException(status_code=403, detail="Club Admin role required")

    photo = data.photo_data_url
    if not re.fullmatch(r"data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}", photo):
        raise HTTPException(status_code=422, detail="Use a valid JPEG, PNG or WebP image")

    try:
        raw = base64.b64decode(photo.split(",", 1)[1], validate=True)
    except Exception:
        raise HTTPException(status_code=422, detail="Invalid image encoding")

    if not raw or len(raw) > 1_000_000:
        raise HTTPException(status_code=413, detail="Club photo must be no larger than 1 MB")

    await db.groups.update_one(
        {"id": data.group_id},
        {"$set": {"photo_data_url": photo, "updated_at": datetime.utcnow()}},
    )
    return {"message": "Club photo updated", "group_id": data.group_id}


@api_router.get("/groups/{group_id}/context")
async def get_club_home_context(group_id: str, authorization: Optional[str] = Header(None), month: int | None = None, year: int | None = None):
    """Read-only active club context and the caller's recorded obligations only."""
    actor = authenticated_user_id(authorization)
    person = await db.users.find_one({"id": actor})
    if not person or person.get("status", "active") != "active":
        raise HTTPException(status_code=403, detail="Active account required")
    memberships = await db.members.find({"user_id": actor, "status": "active"}).to_list(None)
    groups = await db.groups.find({"id": {"$in": [row["group_id"] for row in memberships]}, "status": "active"}).to_list(None)
    groups_by_id = {row["id"]: row for row in groups}
    club_memberships = [row for row in memberships if row["group_id"] == group_id]
    membership = next((row for row in club_memberships if row.get("role_in_group") in ("admin", "treasurer")), next(iter(club_memberships), None))
    group = groups_by_id.get(group_id)
    if not membership or not group:
        raise HTTPException(status_code=403, detail="Active club membership required")
    now = datetime.now(BUSINESS_TIMEZONE)
    month = now.month if month is None else month
    year = now.year if year is None else year
    if not 1 <= month <= 12 or not 1 <= year <= 9999:
        raise HTTPException(status_code=422, detail="Invalid contribution period")
    records = await db.contributions.aggregate([
        {"$match": {"member_id": {"$in": [row["id"] for row in club_memberships]}, "group_id": group_id, "month": month, "year": year}},
        {"$project": contribution_metadata_projection()},
    ]).to_list(None)
    details = [financial_details(row, contribution_outstanding) for row in records]
    totals = financial_totals(details)
    return {
        "club": {"id": group_id, "name": group["group_name"], "created_at": group.get("created_at"), "photo_data_url": group.get("photo_data_url"), "group_photo": group.get("photo_data_url")},
        "membership": {"id": membership["id"], "role": membership.get("role_in_group", "member"), "status": "active"},
        "clubs": [{"id": row["id"], "name": row["group_name"]} for row in groups],
        "period": {"month": month, "year": year, "timezone": "Africa/Johannesburg"},
        "own_financial_summary": totals,
        "availability": {key: "AVAILABLE" if value is not None else "UNAVAILABLE" for key, value in totals.items()},
        "record_count": len(records),
    }


class SendGroupMessageRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)


@api_router.get("/groups/{group_id}/messages")
async def get_group_messages(
    group_id: str,
    authorization: Optional[str] = Header(None),
    before: Optional[datetime] = None,
    limit: int = 50,
):
    actor = authenticated_user_id(authorization)
    group = await db.groups.find_one({"id": group_id, "status": "active"})
    if not group:
        raise HTTPException(status_code=404, detail="Active club not found")
    membership = await db.members.find_one({
        "user_id": actor, "group_id": group_id, "status": "active"
    })
    if not membership:
        raise HTTPException(status_code=403, detail="Active club membership required")

    query = {"group_id": group_id}
    if before is not None:
        query["created_at"] = {"$lt": before}

    safe_limit = max(1, min(limit, 100))
    messages = await db.group_messages.find(
        query, {"_id": 0}
    ).sort("created_at", -1).limit(safe_limit).to_list(length=safe_limit)

    return {"group_id": group_id, "messages": list(reversed(messages))}


@api_router.post("/groups/{group_id}/messages")
@limiter.limit("20/minute")
async def send_group_message(
    request: Request,
    group_id: str,
    payload: SendGroupMessageRequest,
    authorization: Optional[str] = Header(None),
):
    actor = authenticated_user_id(authorization)
    group = await db.groups.find_one({"id": group_id, "status": "active"})
    if not group:
        raise HTTPException(status_code=404, detail="Active club not found")
    membership = await db.members.find_one({
        "user_id": actor, "group_id": group_id, "status": "active"
    })
    if not membership:
        raise HTTPException(status_code=403, detail="Active club membership required")

    sender = await db.users.find_one({"id": actor})
    if not sender or sender.get("status", "active") != "active":
        raise HTTPException(status_code=403, detail="Active account required")

    message_text = payload.text.strip()
    if not message_text:
        raise HTTPException(status_code=422, detail="Message cannot be empty")

    message = {
        "id": str(uuid.uuid4()),
        "group_id": group_id,
        "sender_user_id": actor,
        "sender_name": sender.get("full_name") or "Member",
        "sender_profile_photo": sender.get("profile_photo"),
        "text": message_text,
        "created_at": datetime.now(UTC),
    }
    await db.group_messages.insert_one(message)
    return {"message": message}


@api_router.get("/messages/inbox")
async def get_messages_inbox(authorization: Optional[str] = Header(None)):
    actor = authenticated_user_id(authorization)
    contexts = await get_active_membership_contexts(actor)
    inbox = []

    for membership, group in contexts:
        last_read_at = membership.get("last_read_at")
        if last_read_at is None:
            last_read_at = datetime.now(UTC)
            await db.members.update_one(
                {"user_id": actor, "group_id": group["id"], "status": "active"},
                {"$set": {"last_read_at": last_read_at}}
            )

        latest = await db.group_messages.find_one(
            {"group_id": group["id"]},
            {"_id": 0},
            sort=[("created_at", -1)]
        )
        unread_count = await db.group_messages.count_documents({
            "group_id": group["id"],
            "sender_user_id": {"$ne": actor},
            "created_at": {"$gt": last_read_at}
        })

        inbox.append({
            "group_id": group["id"],
            "group_name": group.get("group_name") or "Club",
            "group_photo": group.get("photo_data_url"),
            "unread_count": unread_count,
            "latest_message": latest
        })

    inbox.sort(
        key=lambda item: (
            item["latest_message"].get("created_at")
            if item["latest_message"] else datetime.min.replace(tzinfo=UTC)
        ),
        reverse=True
    )
    return {
        "conversations": inbox,
        "total_unread": sum(item["unread_count"] for item in inbox)
    }


@api_router.post("/groups/{group_id}/read")
async def mark_group_messages_read(
    group_id: str,
    authorization: Optional[str] = Header(None)
):
    actor = authenticated_user_id(authorization)
    membership = await db.members.find_one({
        "user_id": actor, "group_id": group_id, "status": "active"
    })
    if not membership:
        raise HTTPException(status_code=403, detail="Active club membership required")

    last_read_at = datetime.now(UTC)
    await db.members.update_one(
        {"user_id": actor, "group_id": group_id, "status": "active"},
        {"$set": {"last_read_at": last_read_at}}
    )
    return {"group_id": group_id, "last_read_at": last_read_at}


@api_router.get("/groups/{group_id}/directory")
async def get_club_directory(group_id: str, authorization: Optional[str] = Header(None)):
    """Public-to-active-club-members identity and explicitly shared contact fields; no financial data."""
    actor = authenticated_user_id(authorization)
    group = await db.groups.find_one({"id": group_id, "status": "active"})
    if not group:
        raise HTTPException(status_code=404, detail="Active club not found")
    membership = await db.members.find_one({"user_id": actor, "group_id": group_id, "status": "active"})
    if not membership:
        raise HTTPException(status_code=403, detail="Active club membership required")
    memberships = await db.members.find({"group_id": group_id, "status": "active"},
                                       {"_id": 0, "id": 1, "user_id": 1, "role_in_group": 1}).to_list(None)
    identities = await db.users.find({"id": {"$in": [row["user_id"] for row in memberships]}},
                                     {"_id": 0, "id": 1, "full_name": 1, "profile_photo": 1, "status": 1, "phone_number": 1}).to_list(None)
    users = {row["id"]: row for row in identities if row.get("status", "active") == "active"}
    if actor not in users:
        raise HTTPException(status_code=403, detail="Active account required")
    members = []
    for row in memberships:
        person = users.get(row["user_id"])
        if person:
            entry = {"id": row["id"], "name": person.get("full_name") or "Member",
                     "profile_photo": person.get("profile_photo"),
                     "role": row.get("role_in_group", "member"), "phone_visibility": "unavailable"}
            try:
                phone = normalize_phone(person.get("phone_number"))
                # South African landlines are not registered mobile contacts.
                if not phone.startswith("+27") or phone[3:4] in "678":
                    entry.update(phone_visibility="shared", phone_number=phone)
            except (TypeError, ValueError):
                pass
            members.append(entry)
    return {"group_id": group_id, "members": members}


@api_router.get("/member/club/{group_id}/user/{user_id}")
async def get_member_club_details(group_id: str, user_id: str, authorization: str | None = Header(None), month: int | None = None, year: int | None = None):
    require_account_owner(user_id, authorization)
    # Get group
    group = await db.groups.find_one({"id": group_id, "status": "active"})
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")
    
    # Get membership
    membership = await db.members.find_one({"user_id": user_id, "group_id": group_id, "status": "active"})
    if not membership:
        raise HTTPException(status_code=404, detail="Not a member of this group")
    
    now = datetime.now(BUSINESS_TIMEZONE)
    selected_month = now.month if month is None else month
    selected_year = now.year if year is None else year
    if not 1 <= selected_month <= 12 or not 1 <= selected_year <= 9999:
        raise HTTPException(status_code=422, detail='Invalid contribution period')
    owned = await get_person_contribution_records(user_id, include_historical=True)
    history = [personal_contribution_view(*row) for row in owned if row[0]['group_id'] == group_id]
    history.sort(key=lambda row: (-row['year'], -row['month'], row['contribution_id']))
    selected = [row for row in history if (row['year'], row['month']) == (selected_year, selected_month)]
    # Compatibility alias is deterministic; new clients display every distinct record.
    current_contribution = next((row[0] for row in owned if selected and row[0]['id'] == selected[0]['contribution_id']), None)
    flexible = group.get('contribution_mode') == 'flexible_goal' or group.get('group_type') == 'travel'
    status = personal_contribution_status(current_contribution, group) if current_contribution else None

    return {
        "group": {
            "id": group['id'],
            "name": group['group_name'],
            "group_photo": group.get("photo_data_url"),
            "created_at": group.get("created_at"),
            "type": group['group_type'],
            "contribution_mode": group.get('contribution_mode', 'fixed_monthly'),
            "monthly_contribution": group['monthly_contribution'],
            "payment_due_date": group['payment_due_date'],
            "bank_name": group.get('bank_name'),
            "bank_account_number": decrypt_sensitive_field(group.get('bank_account_number')),  # Decrypted for display
            "bank_account_holder": group.get('bank_account_holder')
        },
        "membership": {"role": membership.get("role_in_group")},
        "period": {"month": selected_month, "year": selected_year, "timezone": "Africa/Johannesburg"},
        "contributions": selected,
        "financial_summary": financial_totals(selected),
        "current_contribution": {
            "id": current_contribution['id'],
            "amount_due": current_contribution['amount_due'],
            "amount_paid": current_contribution.get('amount_paid'),
            "outstanding_amount": contribution_outstanding(current_contribution),
            "proof_eligible": proof_is_eligible(current_contribution),
            **proof_review_details(current_contribution),
            "status": status,
            "due_date": None if flexible else f"{selected_year}-{selected_month:02d}-{min(group['payment_due_date'], 28):02d}",
            "proof_uploaded": bool(current_contribution.get('proof_of_payment')),
            "payment_date": current_contribution.get('payment_date')
        } if current_contribution else None,
        "payment_reference": {
            "reference_code": membership.get('unique_reference_code'),
            "bank_name": group.get('bank_name'),
            "account_number": decrypt_sensitive_field(group.get('bank_account_number')),  # Decrypted for display
            "amount": contribution_outstanding(current_contribution) if current_contribution else None
        },
        "payment_history": [{**row, 'amount': row['amount_paid']} for row in history]

    }

@api_router.post("/contributions/upload-proof")
async def upload_proof_of_payment(proof_data: ProofUpload, authorization: Optional[str] = Header(None)):
    actor_id = authenticated_user_id(authorization)
    if actor_id != proof_data.user_id:
        raise HTTPException(status_code=403, detail='You can only upload your own proof of payment')
    # DATA ACCESS CONTROL: Verify user can only upload proof for their own contribution
    contribution = await db.contributions.find_one({"id": proof_data.contribution_id})
    if not contribution:
        raise HTTPException(status_code=404, detail="Contribution not found")
    
    # Get the member record to verify ownership
    member = await db.members.find_one({"id": contribution['member_id']})
    if not member:
        raise HTTPException(status_code=404, detail="Member record not found")
    
    # AUTHORIZATION CHECK: Only the member who owns this contribution can upload proof
    if member['user_id'] != proof_data.user_id:
        raise HTTPException(
            status_code=403, 
            detail="Access denied: You can only upload proof for your own contributions"
        )

    group = await db.groups.find_one({'id': contribution['group_id'], 'status': 'active'})
    if member.get('status') != 'active' or member.get('group_id') != contribution['group_id'] or not group:
        raise HTTPException(status_code=403, detail='An active group membership is required')
    if not proof_is_eligible(contribution):
        raise HTTPException(status_code=409, detail='This contribution no longer needs a new proof. Refresh your contributions.')
    
    # Update contribution with proof
    updated = await db.contributions.update_one(
        proof_update_filter(contribution),
        {"$set": {
            "proof_of_payment": proof_data.proof_image,
            "proof_mime_type": proof_data.proof_mime_type,
            "proof_file_name": proof_data.proof_file_name,
            "reference_number": proof_data.reference_number,
            "contribution_status": "proof_uploaded",
            "payment_date": datetime.utcnow(),
            "proof_version": str(uuid.uuid4()),
            "proof_review_status": "pending",
            "proof_uploaded_by_user_id": actor_id
        }, "$unset": {
            "proof_decline_reason": "", "proof_declined_by": "", "proof_declined_at": "",
            "uploaded_by_admin": "", "proof_deleted_at": ""
        }}
    )
    if updated.modified_count != 1:
        raise HTTPException(status_code=409, detail='This contribution changed. Refresh before uploading proof.')
    
    # Get group info for alert
    group = await db.groups.find_one({"id": contribution['group_id']})
    user = await db.users.find_one({"id": member['user_id']})
    
    # Create alert for treasurer
    alert = Alert(
        user_id=group['treasurer_user_id'],
        group_id=group['id'],
        alert_type="payment_proof_uploaded",
        alert_message=f"{user['full_name']} has uploaded proof of payment for {group['group_name']} - {contribution['month']}/{contribution['year']}",
        action_url=f"/treasurer/contributions/{group['id']}"
    )
    await db.alerts.insert_one(alert.dict())
    
    return {
        "message": "Proof of payment uploaded successfully",
        "status": "proof_uploaded"
    }


@api_router.get("/contributions/{contribution_id}/proof")
async def get_contribution_proof(contribution_id: str, user_id: str, authorization: str | None = Header(None)):
    """Get proof of payment image for a contribution"""
    require_account_owner(user_id, authorization)
    contribution = await db.contributions.find_one({"id": contribution_id})
    if not contribution:
        raise HTTPException(status_code=404, detail="Contribution not found")
    
    # Get the member record
    member = await db.members.find_one({"id": contribution['member_id']})
    if not member:
        raise HTTPException(status_code=404, detail="Member record not found")
    
    # AUTHORIZATION CHECK: User must be either:
    # 1. The member who made this contribution
    # 2. An admin/treasurer of this group
    group = await db.groups.find_one({"id": contribution['group_id'], "status": "active"})
    if not group:
        raise HTTPException(status_code=403, detail="Access denied: Club is not active")
    is_owner = (member['user_id'] == user_id and member.get('status') == 'active'
                and member.get('group_id') == contribution['group_id'])
    admin_membership = await db.members.find_one({
        "user_id": user_id, "group_id": contribution['group_id'], "status": "active",
        "role_in_group": {"$in": ["admin", "treasurer"]}
    })
    is_admin = bool(admin_membership)
    
    if not is_owner and not is_admin:
        raise HTTPException(
            status_code=403, 
            detail="Access denied: You can only view proof for your own contributions or clubs you manage"
        )
    
    proof_image = contribution.get('proof_of_payment')
    if not proof_image:
        raise HTTPException(status_code=404, detail="No proof of payment uploaded for this contribution")
    
    return {
        "contribution_id": contribution_id,
        "proof_image": proof_image,
        **proof_review_details(contribution),
        "proof_mime_type": contribution.get('proof_mime_type') or (
            'application/pdf' if proof_image.startswith('data:application/pdf')
            else 'image/jpeg'
        ),
        "proof_file_name": contribution.get('proof_file_name'),
        "reference_number": contribution.get('reference_number'),
        "upload_date": contribution.get('payment_date'),
        "status": contribution.get('contribution_status')
    }


@api_router.post('/contributions/{contribution_id}/decline-proof')
async def decline_contribution_proof(contribution_id: str, review: ProofReviewRequest,
                                     authorization: Optional[str] = Header(None)):
    actor_id = authenticated_user_id(authorization)
    contribution = await db.contributions.find_one({'id': contribution_id})
    if not contribution:
        raise HTTPException(status_code=404, detail='Contribution not found')
    group = await verify_user_is_group_treasurer(actor_id, contribution['group_id'])
    if group.get('status') != 'active':
        raise HTTPException(status_code=403, detail='An active group is required')
    member = await db.members.find_one({'id': contribution['member_id'], 'group_id': contribution['group_id']})
    if not member:
        raise HTTPException(status_code=404, detail='Contribution owner not found')
    # A retry of the same completed review can repair alert persistence, never
    # decline a replacement proof or overwrite the original review reason.
    already_declined = (contribution.get('contribution_status') in ('pending', 'due', 'late') and
                        contribution_outstanding(contribution) is not None and
                        contribution_outstanding(contribution) > 0 and
                        contribution.get('proof_review_status') == 'declined' and
                        contribution.get('proof_declined_by') == actor_id and
                        review.proof_version is not None and
                        proof_version(contribution) == review.proof_version)
    reason = contribution.get('proof_decline_reason') if already_declined else (review.reason or '').strip() or None
    if not already_declined:
        require_pending_proof(contribution, review.proof_version)
        updated = await db.contributions.update_one(proof_update_filter(contribution), {'$set': {
            'contribution_status': 'pending', 'proof_review_status': 'declined',
            'proof_decline_reason': reason,
            'proof_declined_by': actor_id, 'proof_declined_at': datetime.utcnow(),
        }})
        if updated.modified_count != 1:
            raise HTTPException(status_code=409, detail='This proof changed. Refresh before declining it.')
    alert_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"clubvel:proof-declined:{contribution_id}:{review.proof_version}"))
    message = (f"Your proof for {group['group_name']} — R{contribution['amount_due']:.2f}, "
               f"{contribution['month']:02d}/{contribution['year']} — was declined.")
    if reason:
        message += f" Decline reason: {reason}"
    alert = Alert(id=alert_id, user_id=member['user_id'], group_id=group['id'],
                  alert_type='payment_proof_declined', alert_message=message,
                  contribution_id=contribution_id, proof_version=review.proof_version,
                  action_url='/(member)/proofs')
    # Mongo's existing unique _id guarantees one alert per reviewed proof version.
    await db.alerts.update_one({'_id': alert_id}, {'$setOnInsert': alert.dict()}, upsert=True)
    return {'message': 'Proof declined', 'contribution_id': contribution_id, 'proof_review_status': 'declined'}


@api_router.post('/contributions/{contribution_id}/proof/dismiss')
async def dismiss_declined_proof(contribution_id: str, review: ProofReviewRequest,
                                 authorization: Optional[str] = Header(None)):
    actor = authenticated_user_id(authorization)
    record = await db.contributions.find_one({'id': contribution_id})
    if not record:
        raise HTTPException(status_code=404, detail='Contribution not found')
    member = await db.members.find_one({'id': record['member_id'], 'user_id': actor,
                                       'group_id': record['group_id'], 'status': 'active'})
    if not member:
        raise HTTPException(status_code=403, detail='You may only dismiss your own declined proof')
    if (record.get('proof_review_status') != 'declined' or not proof_is_eligible(record)
            or not review.proof_version or proof_version(record) != review.proof_version):
        raise HTTPException(status_code=409, detail='Only the current declined unpaid proof can be dismissed')
    result = await db.contributions.update_one(proof_update_filter(record), {'$set': {
        'proof_dismissed_by_user_id': actor, 'proof_dismissed_version': review.proof_version,
        'proof_dismissed_at': datetime.utcnow(),
    }})
    if not result.matched_count:
        raise HTTPException(status_code=409, detail='Proof changed. Please refresh.')
    return {'message': 'Declined proof removed from your view'}


@api_router.delete('/contributions/{contribution_id}/proof')
async def delete_contribution_proof(contribution_id: str, review: ProofReviewRequest,
                                    authorization: Optional[str] = Header(None)):
    actor_id = authenticated_user_id(authorization)
    contribution = await db.contributions.find_one({'id': contribution_id})
    if not contribution:
        raise HTTPException(status_code=404, detail='Contribution not found')
    member = await db.members.find_one({'id': contribution['member_id']})
    group = await db.groups.find_one({'id': contribution['group_id'], 'status': 'active'})
    if (not member or member.get('user_id') != actor_id or member.get('status') != 'active'
            or member.get('group_id') != contribution['group_id'] or not group):
        raise HTTPException(status_code=403, detail='You can only delete proof for your own active contribution')
    # Old member uploads lack an uploader field; Admin uploads have their own marker.
    if (contribution.get('uploaded_by_admin') or
            contribution.get('proof_uploaded_by_user_id') not in (None, actor_id)):
        raise HTTPException(status_code=403, detail='You can only delete a proof you uploaded')
    require_pending_proof(contribution, review.proof_version)
    updated = await db.contributions.update_one(proof_update_filter(contribution), {
        '$set': {'contribution_status': 'pending', 'proof_deleted_at': datetime.utcnow()},
        '$unset': {key: '' for key in (
            'proof_of_payment', 'proof_mime_type', 'proof_file_name', 'reference_number',
            'payment_date', 'proof_version', 'proof_review_status', 'proof_uploaded_by_user_id',
            'proof_decline_reason', 'proof_declined_by', 'proof_declined_at')},
    })
    if updated.modified_count != 1:
        raise HTTPException(status_code=409, detail='This proof changed. Refresh before deleting it.')
    return {'message': 'Pending proof deleted', 'contribution_id': contribution_id}


@api_router.post("/contributions/admin-upload-proof")
async def admin_upload_proof_of_payment(proof_data: ProofUpload, authorization: str | None = Header(None)):
    """Allow admin/treasurer to upload proof for any contribution in their managed groups"""
    require_account_owner(proof_data.user_id, authorization)
    contribution = await db.contributions.find_one({"id": proof_data.contribution_id})
    if not contribution:
        raise HTTPException(status_code=404, detail="Contribution not found")
    
    # Get the group to verify admin access
    group = await db.groups.find_one({"id": contribution['group_id']})
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")
    
    await verify_user_is_group_treasurer(proof_data.user_id, contribution['group_id'])
    
    # Update contribution with proof
    await db.contributions.update_one(
        {"id": proof_data.contribution_id},
        {"$set": {
            "proof_of_payment": proof_data.proof_image,
            "proof_mime_type": proof_data.proof_mime_type,
            "proof_file_name": proof_data.proof_file_name,
            "reference_number": proof_data.reference_number,
            "contribution_status": "proof_uploaded",
            "payment_date": datetime.utcnow(),
            "uploaded_by_admin": proof_data.user_id,
            "proof_version": str(uuid.uuid4()),
            "proof_review_status": "pending"
        }, "$unset": {
            "proof_decline_reason": "", "proof_declined_by": "", "proof_declined_at": "",
            "proof_uploaded_by_user_id": "", "proof_deleted_at": ""
        }}
    )
    
    return {
        "message": "Proof of payment uploaded successfully by admin",
        "status": "proof_uploaded"
    }



def contribution_report(group: dict, records: list, memberships: list, users: list,
                        year: int, month: Optional[int]) -> dict:
    """Normalize recorded obligations once for both display and export. Never write data."""
    members = {m['id']: m for m in memberships if m.get('group_id') == group['id']}
    people = {u['id']: u for u in users}
    rows, seen, late_people = [], set(), set()
    collected = expected = applied = outstanding = awaiting = 0
    for record in records:
        if record.get('group_id') != group['id'] or record.get('year') != year or (month and record.get('month') != month):
            continue
        identity = record.get('id')
        member = members.get(record.get('member_id'))
        raw = record.get('contribution_status')
        balance = contribution_outstanding(record)
        if (not identity or identity in seen or not member or not member.get('user_id') or balance is None or
                raw not in ('pending', 'due', 'late', 'proof_uploaded', 'confirmed', 'paid', 'excused') or
                type(record.get('month')) is not int or not 1 <= record['month'] <= 12):
            raise HTTPException(status_code=409, detail='Report records could not be verified. Ask your group administrator to review them.')
        seen.add(identity)
        due, paid = round(record['amount_due'] * 100), round(record['amount_paid'] * 100)
        status = personal_contribution_status(record, group)
        # Phase 2 settled/excused rules apply. Uploaded proof is awaiting review, not a payment request.
        remaining = round(balance * 100)
        pending_review = remaining if status == 'proof_uploaded' else 0
        payable = remaining if status in ('pending', 'due', 'late') else 0
        collected += paid
        if raw != 'excused':
            expected += due
            applied += min(due, paid)
        outstanding += payable
        awaiting += pending_review
        if status == 'late' and payable > 0:
            late_people.add(member['user_id'])
        person = people.get(member['user_id'], {})
        date = record.get('payment_date')
        rows.append({
            'contribution_id': identity, 'member_id': member['id'], 'person_id': member['user_id'],
            'member_name': person.get('full_name'), 'month': record['month'], 'year': record['year'],
            'amount_due': due / 100, 'amount_paid': paid / 100, 'outstanding': payable / 100,
            'awaiting_verification': pending_review / 100, 'status': status, 'recorded_status': raw,
            'payment_date': date.isoformat() if isinstance(date, datetime) else date,
        })
    rows.sort(key=lambda r: (r['month'], r['member_name'] or '', r['contribution_id']))
    return {
        'schema_version': 1, 'group_id': group['id'], 'group_name': group['group_name'],
        'year': year, 'month': month, 'generated_at': datetime.utcnow().isoformat() + 'Z',
        'rows': rows, 'summary': {
            'total_collected': collected / 100, 'recorded_obligations': expected / 100,
            'collection_rate': round(applied / expected * 100, 2) if expected > 0 else None,
            'outstanding': outstanding / 100, 'awaiting_verification': awaiting / 100,
            'late_members': len(late_people),
        },
    }


@api_router.get('/treasurer/reports/{group_id}')
async def get_group_report(group_id: str, year: int, month: Optional[int] = None,
                           authorization: Optional[str] = Header(None)):
    person = authenticated_user_id(authorization)
    # Strict active contextual authorization; reporting never reconciles or creates memberships.
    membership = await db.members.find_one({'user_id': person, 'group_id': group_id, 'status': 'active',
                                           'role_in_group': {'$in': ['admin', 'treasurer']}})
    if not membership:
        raise HTTPException(status_code=403, detail='Active group administration membership required')
    if not 1 <= year <= 9999 or (month is not None and not 1 <= month <= 12):
        raise HTTPException(status_code=422, detail='Invalid report period')
    group = await db.groups.find_one({'id': group_id, 'status': 'active'})
    if not group:
        raise HTTPException(status_code=404, detail='Active group not found')
    query = {'group_id': group_id, 'year': year}
    if month is not None:
        query['month'] = month
    records = await db.contributions.find(query, {'proof_of_payment': 0}).to_list(None)
    # Include former members' historical records, but never unrelated-group records.
    members = await db.members.find({'group_id': group_id, 'id': {'$in': [r.get('member_id') for r in records]}}).to_list(None)
    users = await db.users.find({'id': {'$in': [m.get('user_id') for m in members]}}).to_list(None)
    return contribution_report(group, records, members, users, year, month)


@api_router.get('/treasurer/reports/{group_id}/monthly')
async def get_monthly_group_report(group_id: str, year: int, month: int,
                                   authorization: str | None = Header(None)):
    person = authenticated_user_id(authorization)
    membership = await db.members.find_one({'user_id': person, 'group_id': group_id, 'status': 'active',
                                           'role_in_group': {'$in': ['admin', 'treasurer']}})
    if not membership:
        raise HTTPException(status_code=403, detail='Active group administration membership required')
    if not 1 <= year <= 9999 or not 1 <= month <= 12:
        raise HTTPException(status_code=422, detail='Invalid report period')
    group = await db.groups.find_one({'id': group_id, 'status': 'active'})
    if not group:
        raise HTTPException(status_code=404, detail='Active group not found')
    # Read-only: no reconciliation, obligation generation or proof content retrieval.
    records = await db.contributions.find({'group_id': group_id, 'year': year, 'month': month},
                                         {'proof_of_payment': 0}).to_list(None)
    claims = await db.claims.find({'group_id': group_id}).to_list(None)
    member_ids = [r.get('member_id') for r in records + claims]
    members = await db.members.find({'group_id': group_id, 'id': {'$in': member_ids}}).to_list(None)
    users = await db.users.find({'id': {'$in': [m.get('user_id') for m in members]}},
                               {'id': 1, 'full_name': 1, '_id': 0}).to_list(None)
    try:
        return monthly_report(group, records, claims, members, users, year, month, contribution_outstanding)
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@api_router.get('/intelligence/{group_id}/summary', response_model=SummaryContext)
async def get_intelligence_summary(group_id: str, year: int, month: int,
                                   authorization: str | None = Header(None)):
    """Admin-only aggregate facts. Explicit reads never reconcile or update records."""
    person = authenticated_user_id(authorization)
    account = await db.users.find_one({'id': person, 'status': 'active'}, {'id': 1, '_id': 0})
    if not account:
        raise HTTPException(status_code=403, detail='Active account required')
    if not 1 <= year <= 9999 or not 1 <= month <= 12:
        raise HTTPException(status_code=422, detail='Invalid summary period')
    group = await db.groups.find_one({'id': group_id, 'status': 'active'},
                                     {'id': 1, 'group_name': 1, '_id': 0})
    if not group:
        raise HTTPException(status_code=404, detail='Active group not found')
    membership = await db.members.find_one({'user_id': person, 'group_id': group_id, 'status': 'active',
                                           'role_in_group': {'$in': ['admin', 'treasurer']}}, {'id': 1, '_id': 0})
    if not membership:
        raise HTTPException(status_code=403, detail='Active group administration membership required')
    active_members = await db.members.find({'group_id': group_id, 'status': 'active'},
                                           {'group_id': 1, 'status': 1, '_id': 0}).to_list(None)
    records = await db.contributions.find({'group_id': group_id, 'year': year, 'month': month}, {
        'id': 1, 'group_id': 1, 'year': 1, 'month': 1, 'amount_due': 1, 'amount_paid': 1,
        'contribution_status': 1, 'proof_review_status': 1, 'confirmation_date': 1, '_id': 0,
    }).to_list(None)
    claims = await db.claims.find({'group_id': group_id}, {
        'id': 1, 'group_id': 1, 'claim_amount': 1, 'claim_status': 1, 'submitted_at': 1,
        'reviewed_at': 1, 'scheduled_claim_date': 1, 'actual_amount_paid': 1,
        'payout_payments.id': 1, 'payout_payments.amount': 1,
        'payout_payments.actual_payment_date': 1, '_id': 0,
    }).to_list(None)
    return summary_context(group, records, claims, active_members, year, month, contribution_outstanding)


@api_router.get('/treasurer/contributions/{contribution_id}/reminder')
async def get_contribution_reminder(contribution_id: str, group_id: str,
                                   authorization: Optional[str] = Header(None)):
    """Read-only reminder preparation; never send, record a send, or create an obligation."""
    person = authenticated_user_id(authorization)
    admin = await db.members.find_one({'user_id': person, 'group_id': group_id, 'status': 'active',
                                       'role_in_group': {'$in': ['admin', 'treasurer']}})
    if not admin:
        raise HTTPException(status_code=403, detail='Active group administration membership required')
    group = await db.groups.find_one({'id': group_id, 'status': 'active'})
    record = await db.contributions.find_one({'id': contribution_id, 'group_id': group_id})
    if not group or not record:
        raise HTTPException(status_code=404, detail='Recorded contribution unavailable')
    if not proof_is_eligible(record):
        raise HTTPException(status_code=409, detail='This contribution does not require a payment reminder. Refresh its payment details.')
    member = await db.members.find_one({'id': record['member_id'], 'group_id': group_id, 'status': 'active'})
    if not member:
        raise HTTPException(status_code=409, detail='Active recipient membership unavailable')
    recipient = await db.users.find_one({'id': member['user_id']})
    if not recipient:
        raise HTTPException(status_code=409, detail='Recipient details unavailable')
    return {
        'contribution_id': record['id'], 'member_id': member['id'],
        'group_id': group_id, 'group_name': group['group_name'],
        'member_name': recipient.get('full_name'), 'phone': recipient.get('phone_number'),
        'amount_due': record['amount_due'], 'amount_paid': record['amount_paid'],
        'contribution_status': record['contribution_status'],
        'status': personal_contribution_status(record, group), 'proof_uploaded': False,
        'month': record['month'], 'year': record['year'],
    }


# ==================== TREASURER ROUTES ====================

@api_router.get("/treasurer/dashboard/{user_id}")
async def get_treasurer_dashboard(user_id: str, authorization: str | None = Header(None)):
    require_account_owner(user_id, authorization)
    # Get all groups where user is treasurer
    groups = await verify_treasurer_owns_groups(user_id)
    
    total_members = 0
    total_collected_this_month = 0.0
    late_members_count = 0
    late_members_list = []
    
    clubs_summary = []
    
    now = datetime.utcnow()
    
    for group in groups:
        # Get all members of this group
        members = await db.members.find({"group_id": group['id'], "status": "active"}).to_list(1000)
        group_member_count = len(members)
        total_members += group_member_count
        
        collected = 0.0
        expected = group_member_count * group['monthly_contribution']
        late_count = 0
        
        for member in members:
            # Get current month contribution
            contribution = await db.contributions.find_one({
                "member_id": member['id'],
                "group_id": group['id'],
                "month": now.month,
                "year": now.year
            })
            
            if contribution:
                status = calculate_contribution_status(contribution, group['payment_due_date'])
                
                if status == "confirmed":
                    collected += contribution['amount_paid']
                elif status == "late":
                    late_count += 1
                    late_members_count += 1
                    
                    # Get user info
                    user = await db.users.find_one({"id": member['user_id']})
                    
                    due_date = datetime(now.year, now.month, min(group['payment_due_date'], 28))
                    days_late = (now - due_date).days
                    
                    late_members_list.append({
                        "member_name": user['full_name'],
                        "group_name": group['group_name'],
                        "days_late": days_late,
                        "amount": group['monthly_contribution'],
                        "phone": user['phone_number']
                    })
        
        total_collected_this_month += collected
        
        clubs_summary.append({
            "id": group['id'],
            "name": group['group_name'],
            "member_count": group_member_count,
            "due_date": group['payment_due_date'],
            "collected": collected,
            "expected": expected,
            "status": "all_paid" if late_count == 0 and collected == expected else "pending",
            "late_count": late_count
        })
    
    # Get next upcoming claim
    managed_group_ids = [group['id'] for group in groups]
    next_claim = await db.claims.find_one(
        {"group_id": {"$in": managed_group_ids}, "claim_status": "upcoming"},
        sort=[("scheduled_claim_date", 1)]
    )
    
    next_claim_info = None
    if next_claim:
        claim_member = await db.members.find_one({"id": next_claim['member_id']})
        claim_user = await db.users.find_one({"id": claim_member['user_id']})
        claim_group = await db.groups.find_one({"id": next_claim['group_id']})
        
        next_claim_info = {
            "member_name": claim_user['full_name'],
            "group_name": claim_group['group_name'],
            "amount": next_claim['claim_amount'],
            "date": next_claim['scheduled_claim_date'].strftime("%Y-%m-%d")
        }
    
    return {
        "summary": {
            "total_clubs": len(groups),
            "total_members": total_members,
            "total_collected_this_month": total_collected_this_month,
            "late_members_count": late_members_count
        },
        "urgent_alerts": late_members_list,
        "clubs": clubs_summary,
        "next_claim": next_claim_info
    }

@api_router.get("/treasurer/contributions/{group_id}/month/{month}/year/{year}")
async def get_group_contributions(group_id: str, month: int, year: int, treasurer_id: str, authorization: str | None = Header(None)):
    require_account_owner(treasurer_id, authorization)
    if not 1 <= month <= 12 or not 1 <= year <= 9999:
        raise HTTPException(status_code=422, detail='Invalid contribution period')
    # DATA ACCESS CONTROL: Verify treasurer owns this group
    group = await db.groups.find_one({"id": group_id})
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")
    
    await verify_user_is_group_treasurer(treasurer_id, group_id)
    
    members = await db.members.find({'group_id': group_id}).to_list(None)
    by_member, users = await get_group_payment_records(group_id, month, year, members, include_historical=True)
    memberships = {member['id']: member for member in members}
    contributions_list = []
    financial_rows = []
    for member_id, records in by_member.items():
        member = memberships.get(member_id)
        person = users.get(member['user_id'], {}) if member else {}
        for contribution in records:
            financial = financial_details(contribution, contribution_outstanding)
            financial_rows.append(financial)
            contributions_list.append({
                'id': contribution['id'], 'contribution_id': contribution['id'], 'group_id': group_id,
                'month': month, 'year': year, 'member_id': member_id,
                'user_id': member['user_id'] if member else '',
                'member_name': person.get('full_name') or 'Former / unknown member',
                'reference_code': member.get('unique_reference_code', '') if member else '',
                'amount_due': contribution.get('amount_due'), 'amount_paid': contribution.get('amount_paid'),
                'status': ('invalid_amount' if financial['payment_state'] == 'invalid_amount' else contribution.get('contribution_status') if group.get('contribution_mode') == 'flexible_goal' or group.get('group_type') == 'travel'
                           else calculate_contribution_status(contribution, group['payment_due_date'])),
                'contribution_status': contribution.get('contribution_status'),
                'proof_uploaded': bool(contribution.get('proof_of_payment')),
                **proof_review_details(contribution), **financial,
                'historical_only': not member or member.get('status') != 'active',
                'payment_date': contribution.get('payment_date'), 'reference_number': contribution.get('reference_number')})
    for member in members:
        if member.get('status') == 'active' and not by_member.get(member['id']):
            contributions_list.append({'id': None, 'contribution_id': None, 'group_id': group_id,
                'month': month, 'year': year, 'member_id': member['id'],
                'member_name': users.get(member['user_id'], {}).get('full_name', 'Unknown member'),
                'reference_code': member.get('unique_reference_code', ''), 'amount_due': None,
                'amount_paid': 0.0, 'status': 'unrecorded', 'contribution_status': None,
                'proof_uploaded': False, 'payment_date': None, 'reference_number': None,
                **financial_details(None, contribution_outstanding)})
    summary = financial_totals(financial_rows)

    # Sort: confirmed last, proof_uploaded first, then late, then pending
    status_order = {"late": 0, "proof_uploaded": 1, "due": 2, "pending": 3, "confirmed": 4}
    contributions_list.sort(key=lambda x: status_order.get(x['status'], 99))
    
    return {
        "group": {
            "id": group['id'],
            "name": group['group_name']
        },
        "month": month,
        "year": year,
        "summary": summary,
        "contributions": contributions_list
    }

@api_router.get("/treasurer/club/{group_id}")
async def get_club_detail(group_id: str, treasurer_id: str, authorization: str | None = Header(None), financial_scope: bool = False, month: int | None = None, year: int | None = None):
    """Get detailed information about a specific club for the treasurer"""
    require_account_owner(treasurer_id, authorization)
    # DATA ACCESS CONTROL: Verify treasurer owns this group
    group = await db.groups.find_one({"id": group_id})
    if not group:
        raise HTTPException(status_code=404, detail="Club not found")
    
    await verify_user_is_group_treasurer(treasurer_id, group_id)
    
    # A group's member count and roster include active memberships only. Pending
    # invitations do not have member records and therefore never appear here.
    members = await db.members.find({
        "group_id": group_id,
        "status": "active"
    }).to_list(None)
    
    now = datetime.now(BUSINESS_TIMEZONE) if financial_scope else datetime.now()
    month = month if financial_scope and month is not None else now.month
    year = year if financial_scope and year is not None else now.year
    if not 1 <= month <= 12 or not 1 <= year <= 9999:
        raise HTTPException(status_code=422, detail='Invalid contribution period')

    collected = 0.0
    expected = 0.0
    
    by_member, users = await get_group_payment_records(group_id, month, year, members)
    members_list = []
    payment_rows = []

    def payment_row(member, contribution):
        user = users.get(member['user_id'], {'full_name': 'Unknown member', 'phone_number': ''})
        status = "unrecorded"
        amount_due = None
        amount_paid = 0.0
        has_proof = False
        if contribution:
            status = (contribution['contribution_status'] if group.get('contribution_mode') == 'flexible_goal' or group.get('group_type') == 'travel'
                      else calculate_contribution_status(contribution, group['payment_due_date']))
            amount_due = contribution.get('amount_due')
            amount_paid = contribution.get('amount_paid', 0)
            has_proof = bool(contribution.get('proof_of_payment'))
        return {
            "id": member['id'],
            "contribution_id": contribution['id'] if contribution else None,
            "user_id": member['user_id'],
            "name": user['full_name'],
            "phone": user['phone_number'],
            "reference": member['unique_reference_code'],
            "membership_status": member['status'],
            "role_in_group": member.get('role_in_group', 'member'),
            # Payment status is intentionally separate from membership status.
            # A new active admin may not have a contribution yet.
            "status": status,
            "amount_paid": amount_paid,
            "amount_due": amount_due,
            "has_proof": has_proof,
            **(proof_review_details(contribution) if contribution else {})
        }

    for member in members:
        records = by_member.get(member['id'], [])
        # Preserve the membership roster; Payments has one row per financial record.
        members_list.append(payment_row(member, records[0] if records and not financial_scope else None))
        if financial_scope:
            continue
        for contribution in records:
            payment_rows.append(payment_row(member, contribution))
            if contribution_outstanding(contribution) is not None and contribution.get('contribution_status') != 'excused':
                expected += contribution['amount_due']
                collected += contribution['amount_paid']

    financial_summary = None
    if financial_scope:
        monthly = await get_group_contributions(group_id, month, year, treasurer_id, authorization)
        financial_summary = monthly['summary']
        payment_rows = [{**row, 'contribution_id': row['id'], 'id': row['member_id'],
                         'name': row['member_name'], 'has_proof': row['proof_uploaded'],
                         'user_id': row.get('user_id', ''), 'phone': '', 'reference': row['reference_code']}
                        for row in monthly['contributions']]
        collected = financial_summary['collected']
        expected = financial_summary['total_expected']

    return {
        "id": group['id'],
        "name": group['group_name'],
        "type": group.get('group_type', 'savings'),
        "contribution_mode": group.get('contribution_mode', 'fixed_monthly'),
        "monthly_contribution": group['monthly_contribution'],
        "due_date": group['payment_due_date'],
        "bank_name": group.get('bank_name', 'N/A'),
        "bank_account": decrypt_sensitive_field(group.get('bank_account_number', 'N/A')),  # Decrypted for display
        "member_count": len(members),
        "collected": collected,
        "expected": expected,
        "members": members_list,
        "contributions": payment_rows,
        **({"financial_summary": financial_summary, "month": month, "year": year} if financial_scope else {})
    }

@api_router.post("/treasurer/confirm-payment")
async def confirm_payment(confirm_data: ConfirmPayment, authorization: str | None = Header(None)):
    require_account_owner(confirm_data.treasurer_id, authorization)
    # DATA ACCESS CONTROL: Verify treasurer owns the group for this contribution
    contribution = await db.contributions.find_one({"id": confirm_data.contribution_id})
    if not contribution:
        raise HTTPException(status_code=404, detail="Contribution not found")
    
    # Get the group to verify treasurer authorization
    group = await db.groups.find_one({"id": contribution['group_id']})
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")
    
    await verify_user_is_group_treasurer(confirm_data.treasurer_id, contribution['group_id'])

    outstanding = contribution_outstanding(contribution)
    if (contribution.get('contribution_status') not in ('pending', 'due', 'late', 'proof_uploaded') or
            outstanding is None or outstanding <= 0):
        raise HTTPException(status_code=409, detail='This contribution is not awaiting payment confirmation. Refresh the group.')
    
    # A versioned review cannot approve a deleted, declined, or replacement proof.
    if confirm_data.proof_version is not None or contribution.get('proof_of_payment'):
        require_pending_proof(contribution, confirm_data.proof_version)
    if contribution.get('proof_review_status') == 'declined' or contribution.get('proof_deleted_at'):
        raise HTTPException(status_code=409, detail='A declined or deleted proof must be replaced before approval')

    # Update contribution
    updated = await db.contributions.update_one(
        proof_update_filter(contribution),
        {"$set": {
            "contribution_status": "confirmed",
            "proof_review_status": "approved" if contribution.get('proof_of_payment') else None,
            "amount_paid": contribution['amount_due'],
            "confirmation_date": datetime.utcnow(),
            "confirmed_by_treasurer_id": confirm_data.treasurer_id,
            "notes": confirm_data.notes
        }}
    )
    if updated.modified_count != 1:
        raise HTTPException(status_code=409, detail='This contribution changed. Refresh before confirming payment.')
    
    # Get member and user info
    member = await db.members.find_one({"id": contribution['member_id']})
    user = await db.users.find_one({"id": member['user_id']})
    
    # Create alert for member
    alert = Alert(
        user_id=user['id'],
        group_id=group['id'],
        alert_type="payment_confirmed",
        alert_message=f"Your R{contribution['amount_due']:.2f} payment for {group['group_name']} has been confirmed by your treasurer.",
        action_url=f"/member/club/{group['id']}"
    )
    await db.alerts.insert_one(alert.dict())
    
    # Send WhatsApp notification to member
    notification_result = await send_payment_confirmation(
        phone=user['phone_number'],
        member_name=user['full_name'].split()[0],  # First name
        group_name=group['group_name'],
        amount=contribution['amount_due']
    )
    
    # Recalculate trust score (simplified)
    trust_score = await db.trust_scores.find_one({"user_id": user['id']})
    if trust_score:
        # Simple increment for on-time payment
        new_score = min(100, trust_score['overall_score'] + 2)
        await db.trust_scores.update_one(
            {"user_id": user['id']},
            {"$set": {
                "overall_score": new_score,
                "payment_consistency_score": min(100, trust_score['payment_consistency_score'] + 3),
                "last_calculated": datetime.utcnow()
            }}
        )
    
    return {
        "message": "Payment confirmed successfully",
        "member_notified": True,
        "notification_channel": notification_result.get('channel', 'whatsapp'),
        "notification_mock": notification_result.get('mock', True)
    }


class InviteMemberRequest(BaseModel):
    phone_number: str
    name: Optional[str] = None
    group_id: str
    # Retained for request compatibility; display names and identity come from records/session.
    group_name: Optional[str] = None
    invited_by: Optional[str] = None
    treasurer_name: Optional[str] = None
    channel: Literal["whatsapp", "sms"] = "sms"


@api_router.post("/treasurer/invite-member")
async def invite_member(request: InviteMemberRequest, authorization: Optional[str] = Header(None)):
    """Create/reuse one pending invitation; delivery never creates membership."""
    inviter_id = authenticated_user_id(authorization)
    group = await verify_user_is_group_treasurer(inviter_id, request.group_id)
    inviter = await verify_user_exists(inviter_id)
    try:
        invited_phone = format_phone_number(request.phone_number)
        aliases = phone_variants(request.phone_number)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error))

    existing_user = await db.users.find_one({"phone_number": {"$in": aliases}})
    if existing_user and await db.members.find_one({
        "user_id": existing_user['id'], "group_id": request.group_id
    }):
        raise HTTPException(status_code=400, detail="This person is already a member of this club")

    invitation, group, reused = await reserve_invitation(
        db, request.group_id, invited_phone, aliases, 'member', inviter, request.name)

    # A retry retains the original expiry; do not promise a fresh seven days.
    validity = ("Your invitation is valid for 7 days." if not reused else
                f"Your invitation expires on {invitation['expires_at'].strftime('%d %b %Y')} (UTC).")
    invite_message = (
        f"Hi! {inviter['full_name']} has invited you to join {group['group_name']} on Clubvel. "
        "Sign in or register using this phone number, then open My Clubvel → Join Group and accept. "
        + validity
    )
    delivery_status = "ready"
    if request.channel == "sms":
        from services.notification_service import send_invitation_sms
        try:
            result = await send_invitation_sms(invited_phone, invite_message)
            delivery_status = "mock" if result.get('mock') else "submitted" if result.get('success') else "failed"
        except Exception:
            delivery_status = "failed"

    return {
        "message": "Pending invitation ready",
        "invitation_id": invitation['id'], "phone_number": invited_phone,
        "group_name": group['group_name'], "invitation_message": invite_message,
        "expires_at": invitation['expires_at'].isoformat(), "reused": reused,
        "channel": request.channel, "delivery_status": delivery_status
    }


class AcceptInvitationRequest(BaseModel):
    invitation_id: str
    user_id: str


@api_router.get("/invitations/pending/{user_id}")
async def get_pending_invitations(user_id: str, authorization: Optional[str] = Header(None)):
    """Return active invitations addressed to this person's account phone."""
    if authenticated_user_id(authorization) != user_id:
        raise HTTPException(status_code=403, detail="You can only view your own invitations")
    user = await verify_user_exists(user_id)
    invitations = await db.invitations.find({
        "phone_number": {"$in": phone_variants(user['phone_number'])},
        "status": "pending",
        "expires_at": {"$gt": datetime.utcnow()}
    }).to_list(100)
    # Interrupted Admin acceptance stays discoverable for the same recipient;
    # ordinary Member discovery remains pending and unexpired only.
    accepting = await db.invitations.find({
        'phone_number': {'$in': phone_variants(user['phone_number'])},
        'status': 'accepting', 'intended_role': 'admin', 'accepting_by': user_id,
    }).to_list(100)
    invitations.extend(accepting)
    result = []
    for invitation in invitations:
        group = await db.groups.find_one({'id': invitation['group_id'], 'status': 'active'})
        if group:
            result.append({'id': invitation['id'], 'group_id': group['id'],
                           'group_name': group['group_name'],
                           'intended_role': invitation.get('intended_role', 'member'),
                           'status': invitation['status'],
                           'invited_by_name': invitation.get('treasurer_name'),
                           'expires_at': invitation['expires_at'].isoformat()})
    return {'invitations': result}


@api_router.post("/invitations/accept")
async def accept_invitation(request: AcceptInvitationRequest, authorization: Optional[str] = Header(None)):
    """Create contextual membership only after the addressed person accepts."""
    if authenticated_user_id(authorization) != request.user_id:
        raise HTTPException(status_code=403, detail="You can only accept your own invitations")
    user = await verify_user_exists(request.user_id)
    invitation = await db.invitations.find_one({
        'id': request.invitation_id,
        'phone_number': {'$in': phone_variants(user['phone_number'])},
    })
    resumable = (invitation and invitation.get('intended_role') == 'admin' and
                 invitation.get('status') in ('accepting', 'accepted') and
                 invitation.get('accepting_by', invitation.get('accepted_by')) == user['id'])
    if not invitation or (not resumable and
                          (invitation['status'] != 'pending' or invitation['expires_at'] <= datetime.now(UTC).replace(tzinfo=None))):
        raise HTTPException(404, 'Pending invitation not found or expired')
    if invitation.get('intended_role') == 'admin' and user.get('otp_verified') is False:
        raise HTTPException(403, 'Verify your mobile number before accepting an Admin invitation')
    if resumable and invitation['status'] == 'accepted':
        await release_slot(db, invitation)
        return await admin_invitation_result(invitation, user, 'already_granted')

    role = invitation.get('intended_role', 'member')
    if role not in ('member', 'admin'):
        raise HTTPException(409, 'Invalid invitation role')
    if role == 'admin':
        return await accept_admin_invitation(invitation, user)

    existing_member = await db.members.find_one({
        "user_id": request.user_id,
        "group_id": invitation['group_id']
    })
    if existing_member:
        raise HTTPException(status_code=400, detail="You already belong to this group")

    group = await db.groups.find_one({"id": invitation['group_id'], "status": "active"})
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")

    # Claim the invitation before creating membership so repeated taps cannot
    # create duplicate contextual memberships.
    claimed = await db.invitations.update_one(
        {"id": invitation['id'], "status": "pending"},
        {"$set": {"status": "accepting", "accepting_by": request.user_id}}
    )
    if claimed.modified_count != 1:
        raise HTTPException(status_code=409, detail="Invitation is already being accepted")

    member_count = await db.members.count_documents({"group_id": invitation['group_id']})
    member = Member(
        user_id=request.user_id,
        group_id=invitation['group_id'],
        unique_reference_code=generate_reference_code(
            group.get('payment_reference_prefix', 'CLB'), member_count + 1
        ),
        status="active",
        role_in_group="member",
        payout_position=member_count + 1
    )
    try:
        member_document = member.dict()
        # A deterministic Mongo key closes the race between two invitations for
        # the same person and group, while the lookup above handles legacy rows.
        member_document["_id"] = f"membership:{request.user_id}:{invitation['group_id']}"
        await db.members.insert_one(member_document)
        await db.users.update_one(
            {"id": request.user_id},
            {"$addToSet": {"stokvel_memberships": {
                "stokvel_id": invitation['group_id'],
                "role": "member",
                "status": "active"
            }}}
        )
        await db.invitations.update_one(
            {"id": invitation['id'], "status": "accepting",
             "accepting_by": request.user_id},
            {"$set": {"status": "accepted", "accepted_at": datetime.utcnow(),
                      "accepted_by": request.user_id},
             "$unset": {"accepting_by": ""}}
        )
        await ensure_monthly_contribution(group, member_document)
    except Exception as error:
        await db.invitations.update_one(
            {"id": invitation['id'], "status": "accepting",
             "accepting_by": request.user_id},
            {"$set": {"status": "pending"}, "$unset": {"accepting_by": ""}}
        )
        if isinstance(error, DuplicateKeyError):
            raise HTTPException(status_code=400, detail="You already belong to this group")
        await db.members.delete_one({"id": member.id,
                                     "role_in_group": "member",
                                     "admin_invitation_id": {"$exists": False},
                                     "admin_grant_applied": {"$exists": False}})
        await db.users.update_one(
            {"id": request.user_id},
            {"$pull": {"stokvel_memberships": {
                "stokvel_id": invitation['group_id'],
                "role": "member"
            }}}
        )
        raise
    await release_slot(db, invitation)
    return {"message": "Invitation accepted", "group_id": invitation['group_id']}


async def admin_invitation_result(invitation, user, outcome):
    """Report current access separately from the immutable invitation receipt."""
    decision = await grant_decision(db, invitation)
    membership = None
    if decision and decision['decision'] == 'granted' and decision['recipient_user_id'] == user['id']:
        membership = await db.members.find_one({
            'id': decision['recipient_membership_id'], 'user_id': user['id'],
            'group_id': invitation['group_id'], 'status': 'active',
            'role_in_group': {'$in': ['admin', 'treasurer']},
        })
    group = await db.groups.find_one({'id': invitation['group_id'], 'status': 'active'})
    active = bool(membership and group)
    return {'message': 'Admin invitation accepted' if active else 'Invitation processed; Admin access is no longer active',
            'group_id': invitation['group_id'], 'intended_role': 'admin',
            'admin_access': active, 'acceptance_outcome': outcome if active else 'access_revoked'}


async def accept_admin_invitation(invitation, user):
    """An immutable issuer decision precedes resumable membership projection."""
    group = await db.groups.find_one({'id': invitation['group_id'], 'status': 'active'})
    if not group:
        raise HTTPException(404, 'Active group not found')
    decision = await grant_decision(db, invitation)
    outcome = 'recovered' if decision else 'newly_granted'
    if decision and decision['decision'] == 'cancelled':
        await cancel_admin_grant(db, invitation, 'declined')
        raise HTTPException(409, 'Invitation was cancelled')
    if not decision:
        if invitation['expires_at'] <= datetime.now(UTC).replace(tzinfo=None):
            await cancel_admin_grant(db, invitation, 'expired')
            raise HTTPException(404, 'Invitation expired before grant')
        try:
            await verify_user_is_group_treasurer(invitation['invited_by'], group['id'])
            await verify_user_exists(invitation['invited_by'])
        except HTTPException:
            await cancel_admin_grant(db, invitation, 'declined')
            raise
        membership = await db.members.find_one({'user_id': user['id'], 'group_id': group['id']})
        if membership and (membership.get('status') not in ('active', 'invitation_accepting') or
                           (membership.get('status') == 'invitation_accepting' and membership.get('admin_invitation_id') != invitation['id'])):
            raise HTTPException(400, 'Inactive or removed memberships cannot accept this invitation')
        if membership and membership.get('role_in_group') in ('admin', 'treasurer'):
            # Another device may have committed and projected since our first read.
            decision = await grant_decision(db, invitation)
            if not decision or decision['decision'] != 'granted':
                raise HTTPException(400, 'You are already an Admin of this club')
        if not decision:
            claimed = await db.invitations.update_one(
                {'id': invitation['id'], 'status': 'pending', 'expires_at': {'$gt': datetime.now(UTC).replace(tzinfo=None)}},
                {'$set': {'status': 'accepting', 'accepting_by': user['id']}})
            if not claimed.modified_count:
                current = await db.invitations.find_one({'id': invitation['id']})
                if current.get('status') != 'accepting' or current.get('accepting_by') != user['id']:
                    raise HTTPException(409, 'Invitation changed. Please refresh')
            await accepting_slot(db, invitation, user['id'])
            if not membership:
                count = await db.members.count_documents({'group_id': group['id']})
                member = Member(user_id=user['id'], group_id=group['id'], status='invitation_accepting',
                                role_in_group='member', payout_position=count + 1,
                                unique_reference_code=generate_reference_code(group.get('payment_reference_prefix', 'CLB'), count + 1))
                document = member.dict()
                document.update(_id=f"membership:{user['id']}:{group['id']}", admin_invitation_id=invitation['id'])
                await db.members.update_one({'_id': document['_id']}, {'$setOnInsert': document}, upsert=True)
                membership = await db.members.find_one({'user_id': user['id'], 'group_id': group['id']})
            else:
                await db.members.update_one(
                    {'id': membership['id'], 'status': 'active', 'role_in_group': 'member'},
                    {'$set': {'admin_invitation_id': invitation['id']}})
            # Account deletion fences new preparation before enumerating memberships.
            try:
                current_user = await verify_user_exists(user['id'])
            except HTTPException:
                await cancel_admin_grant(db, invitation, 'declined')
                raise
            if current_user.get('account_deletion_started'):
                await cancel_admin_grant(db, invitation, 'declined')
                raise HTTPException(403, 'Account deletion prevents acceptance')
            decision = await commit_admin_grant(db, invitation, user['id'], membership['id'])
    if decision['recipient_user_id'] != user['id']:
        raise HTTPException(403, 'Invitation grant belongs to another recipient')
    # Never upsert on recovery. Removal or deletion of this exact row must win.
    await db.members.update_one(
        {'id': decision['recipient_membership_id'], 'user_id': user['id'], 'group_id': group['id'],
         'status': {'$in': ['active', 'invitation_accepting']}, 'role_in_group': 'member',
         'admin_invitation_id': invitation['id'], 'admin_grant_applied': {'$ne': invitation['id']}},
        {'$set': {'status': 'active', 'role_in_group': 'admin', 'admin_grant_applied': invitation['id']}})
    membership = await db.members.find_one({'id': decision['recipient_membership_id']})
    active = bool(membership and membership.get('status') == 'active' and
                  membership.get('role_in_group') == 'admin' and membership.get('admin_grant_applied') == invitation['id'])
    if active:
        await ensure_monthly_contribution(group, membership)
        await db.groups.update_one({'id': group['id'], 'status': 'active'}, {'$addToSet': {'admin_user_ids': user['id']}})
        for _ in range(20):
            current = await db.users.find_one({'id': user['id']})
            if not current or current.get('account_deletion_started'):
                break
            previous = current.get('stokvel_memberships', [])
            entries = [dict(entry) for entry in previous]
            if not any(item.get('stokvel_id') == group['id'] for item in entries):
                entries.append({'stokvel_id': group['id'], 'role': 'admin', 'status': 'active'})
            else:
                for item in entries:
                    if item.get('stokvel_id') == group['id']:
                        item.update(role='admin', status='active')
            result = await db.users.update_one(
                {'id': user['id'], 'account_deletion_started': {'$ne': True},
                 'stokvel_memberships': current.get('stokvel_memberships')},
                {'$set': {'stokvel_memberships': entries}})
            if result.modified_count or previous == entries:
                break
        else:
            raise HTTPException(409, 'Account changed. Retry accepting this invitation')
    elif membership and membership.get('status') in ('active', 'invitation_accepting') and not membership.get('admin_grant_applied'):
        raise HTTPException(409, 'Membership changed before projection')
    await db.invitations.update_one(
        {'id': invitation['id'], 'status': 'accepting', 'accepting_by': user['id']},
        {'$set': {'status': 'accepted', 'accepted_by': user['id'], 'accepted_at': datetime.now(UTC).replace(tzinfo=None)},
         '$unset': {'accepting_by': ''}})
    await release_slot(db, invitation)
    return await admin_invitation_result(invitation, user, outcome)

@api_router.post('/invitations/decline')
async def decline_invitation(request: AcceptInvitationRequest, authorization: str | None = Header(None)):
    if authenticated_user_id(authorization) != request.user_id:
        raise HTTPException(403, 'You can only decline your own invitations')
    user = await verify_user_exists(request.user_id)
    invitation = await db.invitations.find_one({'id': request.invitation_id,
                                               'phone_number': {'$in': phone_variants(user['phone_number'])}})
    if not invitation:
        raise HTTPException(404, 'Invitation not found')
    if invitation.get('intended_role') == 'admin':
        if not await cancel_admin_grant(db, invitation, 'declined'):
            raise HTTPException(409, 'The Admin grant is already committed')
        return {'message': 'Invitation declined'}
    if invitation['status'] != 'declined':
        result = await db.invitations.update_one({'id': invitation['id'], 'status': 'pending'},
                                                {'$set': {'status': 'declined', 'declined_by': user['id'], 'declined_at': datetime.now(UTC).replace(tzinfo=None)}})
        if result.modified_count != 1:
            current = await db.invitations.find_one({'id': invitation['id']})
            if current.get('status') != 'declined' or current.get('declined_by') != user['id']:
                raise HTTPException(409, 'Invitation can no longer be declined')
    await release_slot(db, invitation)
    return {'message': 'Invitation declined'}


class SendReminderRequest(BaseModel):
    contribution_id: str


@api_router.post("/treasurer/send-reminder")
async def send_payment_reminder_endpoint(request: SendReminderRequest,
                                         authorization: Optional[str] = Header(None)):
    """Persist an in-app reminder for one recorded outstanding contribution."""
    actor_id = authenticated_user_id(authorization)
    contribution = await db.contributions.find_one({'id': request.contribution_id})
    if not contribution:
        raise HTTPException(status_code=404, detail='Contribution not found')
    group = await verify_user_is_group_treasurer(actor_id, contribution['group_id'])
    if group.get('status') != 'active':
        raise HTTPException(status_code=403, detail='An active group is required')
    if not proof_is_eligible(contribution):
        raise HTTPException(status_code=409, detail='This contribution does not require a payment reminder. Refresh its payment details.')
    member = await db.members.find_one({'id': contribution['member_id'],
                                      'group_id': contribution['group_id'], 'status': 'active'})
    if not member:
        raise HTTPException(status_code=409, detail='Active recipient membership unavailable')
    if member['user_id'] == actor_id:
        raise HTTPException(status_code=400, detail='You cannot send yourself a payment reminder')
    recipient = await db.users.find_one({'id': member['user_id']})
    if not recipient:
        raise HTTPException(status_code=404, detail='Recipient not found')
    try:
        phone = format_phone_number(recipient['phone_number'])
    except ValueError:
        phone = None
    outstanding = contribution_outstanding(contribution)
    message = (f"Reminder: Your {group['group_name']} contribution for "
               f"{contribution['month']:02d}/{contribution['year']} is R{contribution['amount_due']:.2f}, "
               f"with R{outstanding:.2f} outstanding. Please pay and upload proof in Clubvel.")
    alert = Alert(user_id=member['user_id'], group_id=group['id'],
                  contribution_id=contribution['id'], alert_type='payment_reminder',
                  alert_message=message, action_url='/(member)/proofs')
    await db.alerts.insert_one(alert.dict())
    return {'message': 'Reminder added to member Alerts', 'contribution_id': contribution['id'],
            'phone_number': phone,
            'reminder_message': message}


@api_router.post("/treasurer/send-late-alert/{member_id}")
async def send_late_payment_alert_endpoint(member_id: str, authorization: str | None = Header(None)):
    """Send late payment alert to a member via WhatsApp"""
    actor_id = authenticated_user_id(authorization)
    # Get member and user info
    member = await db.members.find_one({"id": member_id})
    if not member:
        raise HTTPException(status_code=404, detail="Member not found")
    
    await verify_user_is_group_treasurer(actor_id, member['group_id'])
    user = await db.users.find_one({"id": member['user_id']})
    group = await db.groups.find_one({"id": member['group_id']})
    
    if not user or not group:
        raise HTTPException(status_code=404, detail="User or group not found")
    
    # Calculate days late
    now = datetime.utcnow()
    due_date = datetime(now.year, now.month, min(group['payment_due_date'], 28))
    days_late = max(0, (now - due_date).days)
    
    # Send WhatsApp alert
    notification_result = await send_late_payment_alert(
        phone=user['phone_number'],
        member_name=user['full_name'].split()[0],
        group_name=group['group_name'],
        amount=group['monthly_contribution'],
        days_late=days_late
    )
    
    return {
        "message": f"Late payment alert sent to {user['full_name']}",
        "days_late": days_late,
        "channel": notification_result.get('channel', 'whatsapp'),
        "mock": notification_result.get('mock', True),
        "success": notification_result.get('success', False)
    }

# ==================== BANK FEED ROUTES ====================

@api_router.get("/bank-feed/status")
async def get_bank_feed_service_status():
    """Get current bank feed service configuration status"""
    return await get_bank_feed_status()


@api_router.get("/bank-feed/accounts")
async def get_linked_bank_accounts():
    """Get all linked bank accounts"""
    return await bank_feed_service.get_linked_accounts()


@api_router.get("/bank-feed/accounts/{account_id}/balance")
async def get_account_balance_endpoint(account_id: str):
    """Get balance for a specific bank account"""
    result = await bank_feed_service.get_account_balance(account_id)
    if not result.get('success'):
        raise HTTPException(status_code=404, detail=result.get('error', 'Account not found'))
    return result


@api_router.get("/bank-feed/accounts/{account_id}/transactions")
async def get_account_transactions(account_id: str, days_back: int = 30):
    """Get transactions for a specific bank account"""
    return await bank_feed_service.get_transactions(account_id, days_back=days_back)


@api_router.post("/bank-feed/sync")
async def sync_all_bank_transactions(days_back: int = 30):
    """Sync transactions from all linked bank accounts"""
    return await bank_feed_service.sync_all_transactions(days_back=days_back)


class AutoMatchRequest(BaseModel):
    contributions: List[dict]
    account_id: Optional[str] = None


@api_router.post("/bank-feed/auto-match")
async def auto_match_payments(request: AutoMatchRequest):
    """
    Automatically match bank transactions to contributions
    
    Request body:
    {
        "contributions": [
            {"member_name": "Thabo Mokoena", "amount": 500.0, "due_date": "2026-04-10"},
            {"member_name": "Sipho Dlamini", "amount": 500.0, "due_date": "2026-04-10"}
        ],
        "account_id": "acc_001"  // Optional - if not provided, matches against all accounts
    }
    """
    # Parse due dates
    for contribution in request.contributions:
        if isinstance(contribution.get('due_date'), str):
            contribution['due_date'] = datetime.fromisoformat(contribution['due_date'].replace('Z', ''))
        elif not contribution.get('due_date'):
            contribution['due_date'] = datetime.utcnow()
    
    return await bank_feed_service.auto_match_contributions(
        request.contributions,
        account_id=request.account_id
    )


@api_router.post("/bank-feed/match-transaction")
async def match_single_transaction(
    transaction_id: str,
    member_name: str,
    expected_amount: float,
    due_date: str
):
    """Match a specific transaction to a contribution"""
    due_dt = datetime.fromisoformat(due_date.replace('Z', ''))
    return await bank_feed_service.match_payment(
        transaction_id,
        member_name,
        expected_amount,
        due_dt
    )

# ==================== SEED DATA ROUTE ====================

@api_router.post("/seed/demo-data")
async def seed_demo_data():
    """DISABLED - Demo data seeding is no longer available."""
    raise HTTPException(
        status_code=403,
        detail="Demo data seeding is disabled in production."
    )
    
    # Block this endpoint in production
    production_mode = os.environ.get('PRODUCTION_MODE', 'false').lower() == 'true'
    if production_mode:
        raise HTTPException(
            status_code=403, 
            detail="This endpoint is disabled in production mode"
        )
    
    # Clear existing data
    await db.users.delete_many({})
    await db.groups.delete_many({})
    await db.members.delete_many({})
    await db.contributions.delete_many({})
    await db.claims.delete_many({})
    await db.alerts.delete_many({})
    await db.trust_scores.delete_many({})
    
    # Create demo users
    member1 = User(
        id="member1",
        full_name="Thabo Mokoena",
        phone_number="0821234567",
        password_hash=hash_password("Pass&Word76"),
        otp_verified=True
    )
    
    member2 = User(
        id="member2",
        full_name="Lerato Nkosi",
        phone_number="0827654321",
        password_hash=hash_password("Pass&Word76"),
        otp_verified=True
    )
    
    treasurer1 = User(
        id="treasurer1",
        full_name="Sipho Dlamini",
        phone_number="0829876543",
        password_hash=hash_password("Pass&Word76"),
        otp_verified=True
    )
    
    await db.users.insert_many([
        person_document(member1), person_document(member2), person_document(treasurer1)
    ])
    
    # Create trust scores
    trust1 = TrustScore(user_id="member1", overall_score=87)
    trust2 = TrustScore(user_id="member2", overall_score=72)
    trust3 = TrustScore(user_id="treasurer1", overall_score=95)
    await db.trust_scores.insert_many([trust1.dict(), trust2.dict(), trust3.dict()])
    
    # Create demo group (bank account numbers encrypted at rest)
    group1 = Group(
        id="group1",
        group_name="Phala tja Pele",
        group_type="savings",
        monthly_contribution=500.0,
        payment_due_date=5,
        bank_name="FNB",
        bank_account_number=encrypt_sensitive_field("62812345678"),  # Encrypted at rest
        bank_account_holder="Sipho Dlamini",
        payment_reference_prefix="SSH",
        start_date=datetime(2024, 1, 1),
        treasurer_user_id="treasurer1",
        description="Monthly savings group for the community"
    )
    
    group2 = Group(
        id="group2",
        group_name="Club89",
        group_type="burial society",
        monthly_contribution=300.0,
        payment_due_date=15,
        bank_name="Standard Bank",
        bank_account_number=encrypt_sensitive_field("123456789"),  # Encrypted at rest
        bank_account_holder="Sipho Dlamini",
        payment_reference_prefix="MBS",
        start_date=datetime(2023, 6, 1),
        treasurer_user_id="treasurer1"
    )
    
    await db.groups.insert_many([group1.dict(), group2.dict()])
    
    # Create memberships
    membership1 = Member(
        id="membership1",
        user_id="member1",
        group_id="group1",
        unique_reference_code="SSH001",
        payout_position=1
    )
    
    membership2 = Member(
        id="membership2",
        user_id="member1",
        group_id="group2",
        unique_reference_code="MBS001",
        payout_position=2
    )
    
    membership3 = Member(
        id="membership3",
        user_id="member2",
        group_id="group1",
        unique_reference_code="SSH002",
        payout_position=2
    )

    admin_membership1 = Member(
        id="admin-membership1",
        user_id="treasurer1",
        group_id="group1",
        unique_reference_code="SSH003",
        role_in_group="admin",
        payout_position=3
    )

    admin_membership2 = Member(
        id="admin-membership2",
        user_id="treasurer1",
        group_id="group2",
        unique_reference_code="MBS002",
        role_in_group="admin",
        payout_position=2
    )
    
    await db.members.insert_many([
        membership1.dict(), membership2.dict(), membership3.dict(),
        admin_membership1.dict(), admin_membership2.dict()
    ])
    
    # Create some contributions
    now = datetime.utcnow()
    
    # Current month - Thabo paid group1, pending group2
    contrib1 = Contribution(
        id="contrib1",
        member_id="membership1",
        group_id="group1",
        month=now.month,
        year=now.year,
        amount_due=500.0,
        amount_paid=500.0,
        payment_date=datetime(now.year, now.month, 3),
        reference_number="SSH001",
        contribution_status="confirmed",
        confirmed_by_treasurer_id="treasurer1"
    )
    
    contrib2 = Contribution(
        id="contrib2",
        member_id="membership2",
        group_id="group2",
        month=now.month,
        year=now.year,
        amount_due=300.0,
        contribution_status="pending"
    )
    
    # Lerato - late on group1
    contrib3 = Contribution(
        id="contrib3",
        member_id="membership3",
        group_id="group1",
        month=now.month,
        year=now.year,
        amount_due=500.0,
        contribution_status="late"
    )
    
    await db.contributions.insert_many([contrib1.dict(), contrib2.dict(), contrib3.dict()])
    
    # Create some claims
    claim1 = Claim(
        id="claim1",
        member_id="membership1",
        group_id="group1",
        claim_amount=5000.0,
        scheduled_claim_date=datetime(now.year, now.month + 1, 20),
        claim_status="upcoming"
    )
    
    await db.claims.insert_one(claim1.dict())
    
    # Create some alerts
    alert1 = Alert(
        user_id="member1",
        group_id="group2",
        alert_type="payment_due",
        alert_message="Your Club89 payment of R300 is due in 3 days."
    )
    
    await db.alerts.insert_one(alert1.dict())
    
    return {
        "message": "Demo data seeded successfully",
        "demo_accounts": [
            {"phone": "0821234567", "password": "Pass&Word76", "name": "Thabo Mokoena"},
            {"phone": "0827654321", "password": "Pass&Word76", "name": "Lerato Nkosi"},
            {"phone": "0829876543", "password": "Pass&Word76", "name": "Sipho Dlamini"}
        ]
    }



# ==================== ADMOB REWARDED REWARDS - SSV ====================
# Rewards are only recorded after Google's signed server-side callback.
# Actual airtime/data fulfilment requires a separately configured provider.
ADMOB_SSV_KEYS_URL = "https://www.gstatic.com/admob/reward/verifier-keys.json"
_admob_keys_cache = {"expires": 0, "keys": {}}


class AdMobRewardIntentRequest(BaseModel):
    reward_kind: Literal["airtime", "data"]


def _admob_reward_units():
    if os.getenv("ADMOB_SSV_ENABLED", "").lower() != "true":
        return {}
    units = {
        "airtime": os.getenv("ADMOB_AIRTIME_REWARDED_AD_UNIT_ID", ""),
        "data": os.getenv("ADMOB_DATA_REWARDED_AD_UNIT_ID", ""),
    }
    if any(
        not value.startswith("ca-app-pub-")
        or "~" in value
        or value.startswith("ca-app-pub-3940256099942544")
        for value in units.values()
    ):
        return {}
    return units


def _load_admob_keys():
    now = time.time()
    if _admob_keys_cache["expires"] > now and _admob_keys_cache["keys"]:
        return _admob_keys_cache["keys"]
    request = urllib.request.Request(
        ADMOB_SSV_KEYS_URL,
        headers={"User-Agent": "Clubvel-AdMob-SSV/1.0"},
    )
    with urllib.request.urlopen(request, timeout=8) as response:
        payload = json.loads(response.read().decode("utf-8"))
    keys = {}
    for item in payload.get("keys", []):
        try:
            key_id = int(item["keyId"])
            pem = item["pem"].encode("utf-8")
            keys[key_id] = serialization.load_pem_public_key(pem)
        except (KeyError, TypeError, ValueError):
            continue
    if not keys:
        raise ValueError("Google AdMob verifier keys unavailable")
    _admob_keys_cache.update(expires=now + 86400, keys=keys)
    return keys


def _verify_admob_ssv(raw_query: str):
    # Google signs the original query bytes before the signature parameter.
    marker = "&signature="
    if raw_query.count(marker) != 1:
        raise ValueError("Missing or duplicate signature")
    parts = raw_query.rsplit("&", 2)
    if (len(parts) != 3
            or not parts[1].startswith("signature=")
            or not parts[2].startswith("key_id=")
            or not parts[1][len("signature="):]
            or not parts[2][len("key_id="):]
            or "&" in parts[2]):
        raise ValueError("Invalid signature parameter order")
    signed_text = parts[0]
    params = parse_qs(raw_query, keep_blank_values=True, strict_parsing=True)
    def one(name):
        values = params.get(name, [])
        if len(values) != 1 or not values[0]:
            raise ValueError(f"Invalid {name}")
        return values[0]

    signature = base64.urlsafe_b64decode(one("signature") + "===")
    key_id = int(one("key_id"))
    key = _load_admob_keys().get(key_id)
    if key is None:
        raise ValueError("Unknown key")
    key.verify(signature, signed_text.encode("utf-8"), ec.ECDSA(hashes.SHA256()))
    return {
        "ad_unit": one("ad_unit"),
        "custom_data": one("custom_data"),
        "reward_amount": int(one("reward_amount")),
        "reward_item": one("reward_item"),
        "timestamp": int(one("timestamp")),
        "transaction_id": one("transaction_id"),
        "key_id": key_id,
    }


@api_router.post("/rewards/admob/intent")
async def create_admob_reward_intent(
    data: AdMobRewardIntentRequest,
    authorization: Optional[str] = Header(None),
):
    user_id = authenticated_user_id(authorization)
    units = _admob_reward_units()
    if data.reward_kind not in units:
        raise HTTPException(status_code=503, detail="Rewarded airtime/data is not configured yet")

    # Configurable anti-abuse limits. Count recorded rewards and recent intent requests.
    now = datetime.now(timezone.utc)
    daily_limit = max(1, min(20, int(os.getenv("REWARD_MAX_DAILY_PER_USER", "3"))))
    hourly_intent_limit = max(1, min(30, int(os.getenv("REWARD_MAX_INTENTS_PER_HOUR", "10"))))
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    recent_hour = now - timedelta(hours=1)

    earned_today = await db.reward_fulfilments.count_documents({
        "user_id": user_id,
        "created_at": {"$gte": day_start},
    })
    if earned_today >= daily_limit:
        raise HTTPException(status_code=429, detail="Daily reward limit reached. Please try again tomorrow.")

    recent_intents = await db.admob_reward_intents.count_documents({
        "user_id": user_id,
        "created_at": {"$gte": recent_hour},
    })
    if recent_intents >= hourly_intent_limit:
        raise HTTPException(status_code=429, detail="Too many reward requests. Please try again later.")

    # Idempotently enforce database-level uniqueness before issuing reward intents.
    await db.admob_reward_intents.create_index("reference", unique=True)
    await db.admob_reward_events.create_index("transaction_id", unique=True)

    now = datetime.now(timezone.utc)
    reference = str(uuid.uuid4())
    await db.admob_reward_intents.insert_one({
        "reference": reference,
        "user_id": user_id,
        "reward_kind": data.reward_kind,
        "ad_unit": units[data.reward_kind],
        "status": "pending",
        "created_at": now,
        "expires_at": now + timedelta(minutes=30),
    })
    return {
        "custom_data": reference,
        "ad_unit_id": units[data.reward_kind],
        "reward_kind": data.reward_kind,
    }


def _reward_fulfilment_mode() -> str:
    # Simulated is the safe default. "live" does not itself enable payouts.
    mode = os.getenv("REWARD_FULFILMENT_MODE", "simulated").strip().lower()
    return mode if mode in {"simulated", "live"} else "simulated"


class RewardProviderAdapter:
    """Provider contract. Implementations must use idempotency keys and verify delivery."""

    name = "unconfigured"

    async def fulfil(self, reward: dict) -> dict:
        raise NotImplementedError


class SimulatedRewardProvider(RewardProviderAdapter):
    """Safe local/staging adapter: records simulation and never sends airtime or data."""

    name = "simulated"

    async def fulfil(self, reward: dict) -> dict:
        return {
            "status": "simulation_only",
            "provider_reference": None,
            "delivered": False,
        }


def _get_reward_provider() -> Optional[RewardProviderAdapter]:
    if _reward_fulfilment_mode() == "simulated":
        return SimulatedRewardProvider()
    # Live mode remains blocked until a real provider adapter is implemented,
    # configured with credentials, and reviewed for idempotent delivery.
    return None


def _reward_retry_time(attempt_count: int, now: Optional[datetime] = None) -> datetime:
    """Exponential retry delay capped at six hours; callers must persist the result."""
    base = now or datetime.now(timezone.utc)
    delay_seconds = min(6 * 60 * 60, 30 * (2 ** min(max(attempt_count, 0), 10)))
    return base + timedelta(seconds=delay_seconds)


@api_router.get("/rewards/admob/ssv")
async def admob_ssv_callback(request: Request):
    raw_query = request.scope.get("query_string", b"").decode("ascii", errors="strict")
    try:
        event = await asyncio.to_thread(_verify_admob_ssv, raw_query)
    except Exception:
        logging.warning("Rejected invalid AdMob SSV callback", exc_info=True)
        raise HTTPException(status_code=400, detail="Invalid AdMob callback")

    if event["reward_amount"] < 1 or event["reward_amount"] > 100:
        raise HTTPException(status_code=400, detail="Invalid reward amount")
    if event["timestamp"] > int(time.time()) + 300:
        raise HTTPException(status_code=400, detail="Invalid callback timestamp")

    intent = await db.admob_reward_intents.find_one({
        "reference": event["custom_data"],
        "ad_unit": event["ad_unit"],
    })
    if not intent or event["reward_item"].lower() != intent["reward_kind"]:
        raise HTTPException(status_code=400, detail="Unknown reward intent")

    existing = await db.admob_reward_events.find_one({
        "transaction_id": event["transaction_id"]
    })
    if existing:
        return {"status": "already_processed"}

    now = datetime.now(timezone.utc)
    earned_at = datetime.fromtimestamp(event["timestamp"] / 1000, timezone.utc)
    if earned_at > now + timedelta(minutes=5):
        raise HTTPException(status_code=400, detail="Invalid callback timestamp")

    result = await db.admob_reward_intents.update_one(
        {
            "_id": intent["_id"],
            "status": "pending",
            "expires_at": {"$gte": earned_at},
            "created_at": {"$lte": earned_at},
        },
        {"$set": {
            "status": "verified_pending_fulfilment",
            "verified_at": now,
            "transaction_id": event["transaction_id"],
            "reward_amount": event["reward_amount"],
            "reward_item": event["reward_item"],
            "admob_timestamp": event["timestamp"],
        }},
    )
    if result.modified_count != 1:
        # A concurrent callback may already have claimed this exact transaction.
        claimed = await db.admob_reward_intents.find_one({
            "_id": intent["_id"],
            "status": "verified_pending_fulfilment",
            "transaction_id": event["transaction_id"],
        })
        if claimed:
            return {"status": "already_processed"}

        await db.admob_reward_events.update_one(
            {"transaction_id": event["transaction_id"]},
            {"$setOnInsert": {
                "transaction_id": event["transaction_id"],
                "custom_data": event["custom_data"],
                "status": "rejected_expired_or_already_claimed",
                "received_at": now,
            }},
            upsert=True,
        )
        return {"status": "intent_not_claimed"}

    await db.admob_reward_events.update_one(
        {"transaction_id": event["transaction_id"]},
        {"$setOnInsert": {
            **event,
            "user_id": intent["user_id"],
            "reward_kind": intent["reward_kind"],
            "status": "verified_pending_fulfilment",
            "received_at": now,
        }},
        upsert=True,
    )

    # This ledger records fulfilment state only; it never claims a real payout
    # unless a separately reviewed provider adapter confirms delivery.
    mode = _reward_fulfilment_mode()
    ledger_status = (
        "simulation_only" if mode == "simulated"
        else "blocked_provider_unconfigured"
    )
    await db.reward_fulfilments.update_one(
        {"transaction_id": event["transaction_id"]},
        {"$setOnInsert": {
            "transaction_id": event["transaction_id"],
            "user_id": intent["user_id"],
            "reward_kind": intent["reward_kind"],
            "reward_amount": event["reward_amount"],
            "reward_item": event["reward_item"],
            "provider": "simulated" if mode == "simulated" else None,
            "mode": mode,
            "status": ledger_status,
            "attempt_count": 0,
            "next_attempt_at": None,
            "created_at": now,
            "updated_at": now,
        }},
        upsert=True,
    )
    return {"status": "verified_pending_fulfilment"}


@api_router.get("/rewards/history")
async def get_reward_history(
    authorization: Optional[str] = Header(None),
):
    user_id = authenticated_user_id(authorization)
    cursor = db.reward_fulfilments.find(
        {"user_id": user_id},
        {
            "_id": 0,
            "transaction_id": 1,
            "reward_kind": 1,
            "reward_amount": 1,
            "reward_item": 1,
            "mode": 1,
            "status": 1,
            "attempt_count": 1,
            "created_at": 1,
            "updated_at": 1,
        },
    ).sort("created_at", -1).limit(50)

    records = []
    async for item in cursor:
        for field in ("created_at", "updated_at"):
            if item.get(field):
                item[field] = item[field].isoformat()
        records.append(item)
    return {"rewards": records}



@api_router.post("/rewards/internal/reconcile")
async def reconcile_reward_fulfilments(
    x_reconciliation_token: Optional[str] = Header(None, alias="X-Reconciliation-Token"),
):
    expected = os.getenv("REWARD_RECONCILIATION_TOKEN", "")
    if not expected:
        raise HTTPException(status_code=503, detail="Reconciliation is not configured")
    if not x_reconciliation_token or not hmac.compare_digest(x_reconciliation_token, expected):
        raise HTTPException(status_code=401, detail="Invalid reconciliation credentials")

    mode = _reward_fulfilment_mode()
    ledger_status = "simulation_only" if mode == "simulated" else "blocked_provider_unconfigured"
    cursor = db.admob_reward_events.find(
        {"status": "verified_pending_fulfilment"}
    ).sort("received_at", 1).limit(100)

    scanned = repaired = missing_intents = 0
    now = datetime.now(timezone.utc)

    async for event in cursor:
        scanned += 1
        transaction_id = event.get("transaction_id")
        custom_data = event.get("custom_data")
        if not transaction_id or not custom_data:
            continue

        intent = await db.admob_reward_intents.find_one({"reference": custom_data})
        if not intent:
            missing_intents += 1
            continue

        result = await db.reward_fulfilments.update_one(
            {"transaction_id": transaction_id},
            {"$setOnInsert": {
                "transaction_id": transaction_id,
                "user_id": intent["user_id"],
                "reward_kind": intent["reward_kind"],
                "reward_amount": event.get("reward_amount", 0),
                "reward_item": event.get("reward_item", intent["reward_kind"]),
                "provider": "simulated" if mode == "simulated" else None,
                "mode": mode,
                "status": ledger_status,
                "attempt_count": 0,
                "next_attempt_at": None,
                "created_at": event.get("received_at", now),
                "updated_at": now,
            }},
            upsert=True,
        )
        if result.upserted_id is not None:
            repaired += 1

    return {
        "status": "reconciliation_complete",
        "scanned": scanned,
        "ledger_rows_repaired": repaired,
        "events_missing_intents": missing_intents,
        "live_payouts_attempted": 0,
    }


# ==================== INCLUDE ROUTER ====================

api_router.include_router(create_advertising_router(db, pwd_context, limiter))
api_router.include_router(create_platform_admin_router(db, pwd_context, limiter))
api_router.include_router(create_ad_delivery_router(db, authenticated_user_id))
app.include_router(api_router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

# ==================== PUBLIC PAGES (HTML) ====================

@app.get("/privacy-policy", response_class=HTMLResponse)
async def privacy_policy():
    """Public privacy policy page for Google Play Store compliance"""
    html_content = """
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Privacy Policy - Clubvel</title>
        <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 800px; margin: 0 auto; padding: 20px; line-height: 1.6; color: #333; }
            h1 { color: #0E2318; }
            h2 { color: #1A4D2E; margin-top: 30px; }
            .updated { color: #666; font-size: 14px; }
        </style>
    </head>
    <body>
        <h1>Clubvel Privacy Policy</h1>
        <p class="updated">Last updated: April 2025</p>
        
        <h2>1. Introduction</h2>
        <p>Clubvel ("we", "our", or "us") is committed to protecting your personal information in compliance with the Protection of Personal Information Act (POPIA) of South Africa. This policy explains how we collect, use, and protect your data.</p>
        
        <h2>2. Information We Collect</h2>
        <p>We collect the following information to provide our stokvel management services:</p>
        <ul>
            <li><strong>Account Information:</strong> Full name, phone number, email address</li>
            <li><strong>Financial Information:</strong> Bank account details (encrypted), payment records, contribution history</li>
            <li><strong>Device Information:</strong> Camera access (for uploading payment proofs)</li>
            <li><strong>Usage Data:</strong> App interaction data to improve our services</li>
        </ul>
        
        <h2>3. How We Use Your Information</h2>
        <ul>
            <li>To manage your stokvel group memberships and contributions</li>
            <li>To process and verify payments</li>
            <li>To send notifications about payment reminders and group activities</li>
            <li>To generate financial reports for your stokvel groups</li>
        </ul>
        
        <h2>4. Data Security</h2>
        <p>We implement industry-standard security measures including:</p>
        <ul>
            <li>Encryption of sensitive data (bank account numbers)</li>
            <li>Secure HTTPS connections</li>
            <li>Password hashing using bcrypt</li>
            <li>Session timeouts for inactive users</li>
        </ul>
        
        <h2>5. Data Sharing</h2>
        <p>We do not sell your personal information. We only share data with:</p>
        <ul>
            <li>Your stokvel group treasurer (contribution and payment data)</li>
            <li>Service providers necessary to operate the app (hosting, notifications)</li>
            <li>Legal authorities when required by South African law</li>
        </ul>
        
        <h2>6. Your Rights (POPIA)</h2>
        <p>Under POPIA, you have the right to:</p>
        <ul>
            <li>Access your personal information</li>
            <li>Correct inaccurate information</li>
            <li>Request deletion of your account and data</li>
            <li>Object to processing of your information</li>
        </ul>
        
        <h2>7. Data Retention</h2>
        <p>We retain your data for as long as your account is active. Financial records may be retained for up to 5 years for legal compliance. Upon account deletion, personal data is anonymized.</p>
        
        <h2>8. Contact Us</h2>
        <p>For privacy inquiries or to exercise your rights, contact us at:</p>
        <p>Email: privacy@clubvel.co.za</p>
        
        <h2>9. Changes to This Policy</h2>
        <p>We may update this policy periodically. Significant changes will be communicated through the app.</p>
    </body>
    </html>
    """
    return HTMLResponse(content=html_content)

@app.get("/delete-account", response_class=HTMLResponse)
async def delete_account_info():
    """Public page explaining how to delete account - required by Google Play"""
    html_content = """
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Delete Your Account - Clubvel</title>
        <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 800px; margin: 0 auto; padding: 20px; line-height: 1.6; color: #333; }
            h1 { color: #0E2318; }
            h2 { color: #1A4D2E; margin-top: 30px; }
            .steps { background: #f5f5f5; padding: 20px; border-radius: 8px; margin: 20px 0; }
            .step { margin-bottom: 15px; }
            .step-number { background: #1A4D2E; color: white; padding: 5px 12px; border-radius: 50%; margin-right: 10px; }
            .warning { background: #fff3cd; border: 1px solid #ffc107; padding: 15px; border-radius: 8px; margin: 20px 0; }
        </style>
    </head>
    <body>
        <h1>Delete Your Clubvel Account</h1>
        <p>We're sorry to see you go. This page explains how to delete your Clubvel account and what happens to your data.</p>
        
        <h2>How to Delete Your Account</h2>
        <div class="steps">
            <div class="step"><span class="step-number">1</span> Open the Clubvel app on your phone</div>
            <div class="step"><span class="step-number">2</span> Go to <strong>Settings</strong> (gear icon in the bottom menu)</div>
            <div class="step"><span class="step-number">3</span> Scroll down and tap <strong>"Delete My Account"</strong></div>
            <div class="step"><span class="step-number">4</span> Read the confirmation message</div>
            <div class="step"><span class="step-number">5</span> Type "DELETE" to confirm</div>
            <div class="step"><span class="step-number">6</span> Tap <strong>"Delete Account"</strong> button</div>
        </div>
        
        <div class="warning">
            <strong>⚠️ Important:</strong> Account deletion is permanent and cannot be undone.
        </div>
        
        <h2>What Gets Deleted</h2>
        <ul>
            <li>Your personal profile information (name, phone number, email)</li>
            <li>Your profile photo</li>
            <li>Your login credentials</li>
            <li>Your notification preferences</li>
        </ul>
        
        <h2>What Gets Retained</h2>
        <p>For legal and financial record-keeping purposes (POPIA compliance), we retain:</p>
        <ul>
            <li>Anonymized contribution records (your name is replaced with "Deleted User")</li>
            <li>Payment history (anonymized)</li>
            <li>Financial transaction records for up to 5 years</li>
        </ul>
        <p>This data cannot be used to identify you after deletion.</p>
        
        <h2>Processing Time</h2>
        <p>Account deletion is processed <strong>immediately</strong> upon confirmation.</p>
        
        <h2>Need Help?</h2>
        <p>If you're unable to delete your account through the app, contact us:</p>
        <p>Email: support@clubvel.co.za</p>
        
        <h2>Alternative: Contact Support</h2>
        <p>You can also request account deletion by emailing us at <strong>support@clubvel.co.za</strong> with the subject line "Account Deletion Request" and your registered phone number.</p>
    </body>
    </html>
    """
    return HTMLResponse(content=html_content)

@app.get("/get-app", response_class=HTMLResponse)
async def get_app_page():
    """Landing page for app download - detects device and shows appropriate option"""
    html_content = """
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Get Clubvel - Stokvel Management App</title>
        <link rel="preconnect" href="https://fonts.googleapis.com">
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
        <style>
            * {
                margin: 0;
                padding: 0;
                box-sizing: border-box;
            }
            
            body {
                font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
                background: linear-gradient(135deg, #1a1a2e 0%, #16213e 50%, #0f3460 100%);
                min-height: 100vh;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 20px;
                color: #ffffff;
            }
            
            .container {
                max-width: 420px;
                width: 100%;
                text-align: center;
            }
            
            .app-icon {
                width: 120px;
                height: 120px;
                background: linear-gradient(135deg, #D4A528 0%, #B8941F 100%);
                border-radius: 28px;
                display: flex;
                align-items: center;
                justify-content: center;
                margin: 0 auto 24px;
                box-shadow: 0 8px 32px rgba(212, 165, 40, 0.3);
            }
            
            .app-icon span {
                font-size: 48px;
                font-weight: 700;
                color: white;
                letter-spacing: -2px;
            }
            
            h1 {
                font-size: 32px;
                font-weight: 700;
                margin-bottom: 8px;
                background: linear-gradient(135deg, #D4A528 0%, #F5D77A 100%);
                -webkit-background-clip: text;
                -webkit-text-fill-color: transparent;
                background-clip: text;
            }
            
            .tagline {
                font-size: 16px;
                color: #a0aec0;
                margin-bottom: 32px;
            }
            
            .features {
                background: rgba(255, 255, 255, 0.05);
                border-radius: 16px;
                padding: 24px;
                margin-bottom: 32px;
                border: 1px solid rgba(255, 255, 255, 0.1);
            }
            
            .feature {
                display: flex;
                align-items: center;
                gap: 12px;
                margin-bottom: 16px;
                text-align: left;
            }
            
            .feature:last-child {
                margin-bottom: 0;
            }
            
            .feature-icon {
                width: 40px;
                height: 40px;
                background: rgba(212, 165, 40, 0.2);
                border-radius: 10px;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 20px;
                flex-shrink: 0;
            }
            
            .feature-text {
                font-size: 14px;
                color: #e2e8f0;
            }
            
            .download-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 12px;
                width: 100%;
                padding: 18px 32px;
                font-size: 18px;
                font-weight: 600;
                color: #1a1a2e;
                background: linear-gradient(135deg, #D4A528 0%, #F5D77A 100%);
                border: none;
                border-radius: 14px;
                cursor: pointer;
                text-decoration: none;
                transition: all 0.3s ease;
                box-shadow: 0 4px 20px rgba(212, 165, 40, 0.4);
            }
            
            .download-btn:hover {
                transform: translateY(-2px);
                box-shadow: 0 6px 28px rgba(212, 165, 40, 0.5);
            }
            
            .download-btn:active {
                transform: translateY(0);
            }
            
            .download-btn svg {
                width: 24px;
                height: 24px;
            }
            
            .platform-note {
                margin-top: 16px;
                font-size: 13px;
                color: #718096;
            }
            
            /* Modal Styles */
            .modal-overlay {
                display: none;
                position: fixed;
                top: 0;
                left: 0;
                width: 100%;
                height: 100%;
                background: rgba(0, 0, 0, 0.8);
                z-index: 1000;
                align-items: center;
                justify-content: center;
                padding: 20px;
            }
            
            .modal-overlay.active {
                display: flex;
            }
            
            .modal {
                background: #1e2a3a;
                border-radius: 20px;
                max-width: 380px;
                width: 100%;
                padding: 32px 24px;
                position: relative;
                border: 1px solid rgba(255, 255, 255, 0.1);
            }
            
            .modal-close {
                position: absolute;
                top: 16px;
                right: 16px;
                width: 32px;
                height: 32px;
                background: rgba(255, 255, 255, 0.1);
                border: none;
                border-radius: 50%;
                color: #a0aec0;
                font-size: 20px;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            
            .modal-close:hover {
                background: rgba(255, 255, 255, 0.2);
                color: #fff;
            }
            
            .modal h2 {
                font-size: 22px;
                margin-bottom: 8px;
                color: #fff;
            }
            
            .modal-subtitle {
                color: #a0aec0;
                font-size: 14px;
                margin-bottom: 24px;
            }
            
            .step {
                display: flex;
                gap: 16px;
                margin-bottom: 20px;
                text-align: left;
            }
            
            .step-number {
                width: 32px;
                height: 32px;
                background: linear-gradient(135deg, #D4A528 0%, #B8941F 100%);
                border-radius: 50%;
                display: flex;
                align-items: center;
                justify-content: center;
                font-weight: 600;
                font-size: 14px;
                color: #1a1a2e;
                flex-shrink: 0;
            }
            
            .step-content h3 {
                font-size: 15px;
                font-weight: 600;
                color: #fff;
                margin-bottom: 4px;
            }
            
            .step-content p {
                font-size: 13px;
                color: #a0aec0;
                line-height: 1.5;
            }
            
            .step-icon {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                background: rgba(255, 255, 255, 0.1);
                padding: 2px 8px;
                border-radius: 4px;
                font-size: 12px;
            }
            
            .modal-footer {
                margin-top: 24px;
                padding-top: 20px;
                border-top: 1px solid rgba(255, 255, 255, 0.1);
                text-align: center;
            }
            
            .modal-footer p {
                font-size: 13px;
                color: #718096;
            }
            
            /* Hide elements based on platform */
            .android-only, .ios-only {
                display: none;
            }
            
            body.is-android .android-only {
                display: block;
            }
            
            body.is-ios .ios-only {
                display: block;
            }
            
            body.is-android .download-btn.android-only,
            body.is-ios .download-btn.ios-only {
                display: inline-flex;
            }
            
            /* Desktop fallback */
            .desktop-message {
                display: none;
                background: rgba(255, 255, 255, 0.05);
                border-radius: 12px;
                padding: 20px;
                margin-top: 24px;
                border: 1px solid rgba(255, 255, 255, 0.1);
            }
            
            body.is-desktop .desktop-message {
                display: block;
            }
            
            body.is-desktop .download-btn {
                display: none;
            }
            
            .qr-placeholder {
                width: 150px;
                height: 150px;
                background: #fff;
                border-radius: 12px;
                margin: 16px auto;
                display: flex;
                align-items: center;
                justify-content: center;
                color: #1a1a2e;
                font-size: 12px;
                padding: 10px;
                text-align: center;
            }
        </style>
    </head>
    <body>
        <div class="container">
            <!-- App Icon -->
            <div class="app-icon">
                <span>CV</span>
            </div>
            
            <h1>Clubvel</h1>
            <p class="tagline">Manage your Stokvel with ease</p>
            
            <!-- Features -->
            <div class="features">
                <div class="feature">
                    <div class="feature-icon">💰</div>
                    <div class="feature-text">Track contributions and payments in real-time</div>
                </div>
                <div class="feature">
                    <div class="feature-icon">📱</div>
                    <div class="feature-text">Upload proof of payment instantly</div>
                </div>
                <div class="feature">
                    <div class="feature-icon">🔔</div>
                    <div class="feature-text">Get reminders for upcoming payments</div>
                </div>
                <div class="feature">
                    <div class="feature-icon">🔒</div>
                    <div class="feature-text">POPIA compliant & secure</div>
                </div>
            </div>
            
            <!-- Android Download Button -->
            <a href="https://github.com/Clubvel/Clubvel/releases/download/v1.0.0/application-30489d82-7342-497c-baff-d5e9ff52d6c3.1.apk" 
               class="download-btn android-only" 
               download="clubvel.apk">
                <svg viewBox="0 0 24 24" fill="currentColor">
                    <path d="M17.523 2.727l1.485-1.486a.707.707 0 10-1-1L16.4 1.848a6.869 6.869 0 00-8.8 0L6 .241a.707.707 0 10-1 1L6.48 2.727A6.869 6.869 0 004 8.182V9h16v-.818a6.869 6.869 0 00-2.477-5.455zM7 6a1 1 0 111-1 1 1 0 01-1 1zm10 0a1 1 0 111-1 1 1 0 01-1 1zM4 10v9a2 2 0 002 2h12a2 2 0 002-2v-9zm7 7H6v-5h5zm7 0h-5v-5h5z"/>
                </svg>
                Download for Android
            </a>
            
            <!-- iOS Install Button -->
            <button class="download-btn ios-only" onclick="openIOSModal()">
                <svg viewBox="0 0 24 24" fill="currentColor">
                    <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z"/>
                </svg>
                Install on iPhone
            </button>
            
            <p class="platform-note android-only">After download, tap the file to install</p>
            <p class="platform-note ios-only">Add Clubvel to your home screen</p>
            
            <!-- Desktop Message -->
            <div class="desktop-message">
                <p style="color: #e2e8f0; margin-bottom: 12px;">📱 Open this page on your phone to download</p>
                <p style="font-size: 12px; color: #718096;">Scan this page's URL or visit:</p>
                <p style="font-size: 14px; color: #D4A528; margin-top: 8px; word-break: break-all;">clubvel-production.up.railway.app/get-app</p>
            </div>
        </div>
        
        <!-- iOS Instructions Modal -->
        <div class="modal-overlay" id="iosModal">
            <div class="modal">
                <button class="modal-close" onclick="closeIOSModal()">×</button>
                
                <h2>Add to Home Screen</h2>
                <p class="modal-subtitle">Follow these steps to install Clubvel on your iPhone</p>
                
                <div class="step">
                    <div class="step-number">1</div>
                    <div class="step-content">
                        <h3>Tap the Share button</h3>
                        <p>Look for the <span class="step-icon">⬆️ Share</span> icon at the bottom of Safari</p>
                    </div>
                </div>
                
                <div class="step">
                    <div class="step-number">2</div>
                    <div class="step-content">
                        <h3>Scroll down and tap</h3>
                        <p>Find and tap <span class="step-icon">➕ Add to Home Screen</span></p>
                    </div>
                </div>
                
                <div class="step">
                    <div class="step-number">3</div>
                    <div class="step-content">
                        <h3>Tap "Add"</h3>
                        <p>Confirm by tapping <span class="step-icon">Add</span> in the top right corner</p>
                    </div>
                </div>
                
                <div class="modal-footer">
                    <p>Clubvel will appear on your home screen like a regular app!</p>
                </div>
            </div>
        </div>
        
        <script>
            // Detect platform
            function detectPlatform() {
                const userAgent = navigator.userAgent || navigator.vendor || window.opera;
                
                // iOS detection
                if (/iPad|iPhone|iPod/.test(userAgent) && !window.MSStream) {
                    document.body.classList.add('is-ios');
                    return 'ios';
                }
                
                // Android detection
                if (/android/i.test(userAgent)) {
                    document.body.classList.add('is-android');
                    return 'android';
                }
                
                // Desktop fallback
                document.body.classList.add('is-desktop');
                return 'desktop';
            }
            
            // Modal functions
            function openIOSModal() {
                document.getElementById('iosModal').classList.add('active');
            }
            
            function closeIOSModal() {
                document.getElementById('iosModal').classList.remove('active');
            }
            
            // Close modal on overlay click
            document.getElementById('iosModal').addEventListener('click', function(e) {
                if (e.target === this) {
                    closeIOSModal();
                }
            });
            
            // Close modal on Escape key
            document.addEventListener('keydown', function(e) {
                if (e.key === 'Escape') {
                    closeIOSModal();
                }
            });
            
            // Initialize
            detectPlatform();
        </script>
    </body>
    </html>
    """
    return HTMLResponse(content=html_content)

@app.get("/", response_class=HTMLResponse)
async def clubvel_website():
    """Serve the current Clubvel landing page from the canonical website file."""
    # Railway deploys this service from the backend directory, so keep the
    # public landing page self-contained in the running backend.
    return HTMLResponse(content="<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>clubvel — stokvels, organised</title>\n<meta name=\"description\" content=\"Clubvel helps South African stokvels organise groups, contributions, payment proofs, claims and member records in one place.\">\n<style>\n:root{--charcoal:#3F4145;--ink:#242629;--orange:#F97316;--white:#fff;--soft:#F7F7F6;--muted:#6B6E73}\n*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;font-family:Inter,Arial,sans-serif;color:var(--ink);background:var(--white)}a{text-decoration:none;color:inherit}\nnav{height:76px;padding:0 6vw;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #ececea;background:#fff;position:sticky;top:0;z-index:10}\n.brand{display:flex;align-items:center;gap:12px;font-size:25px;font-weight:800;color:var(--charcoal)}.leafmark{width:42px;height:42px;position:relative}.leaf{position:absolute;width:23px;height:31px;border-radius:100% 0 100% 0;transform:rotate(-28deg);top:5px}.leaf.a{left:3px;background:var(--charcoal)}.leaf.b{right:3px;background:var(--orange);transform:scaleX(-1) rotate(-28deg)}\n.links{display:flex;gap:28px;align-items:center;font-weight:600}.cta{background:var(--orange);color:#fff;padding:12px 20px;border-radius:10px}\n.hero{min-height:640px;padding:90px 7vw;display:grid;grid-template-columns:1.1fr .9fr;gap:70px;align-items:center;background:linear-gradient(135deg,#fff 0%,#fff 62%,#fff5ed 100%)}.eyebrow{color:var(--orange);font-weight:800;margin-bottom:16px}.hero h1{font-size:clamp(48px,6vw,82px);line-height:.98;margin:0 0 24px;color:var(--charcoal);letter-spacing:-3px}.hero h1 span{color:var(--orange)}.hero p{font-size:20px;line-height:1.65;color:var(--muted);max-width:650px}.actions{display:flex;gap:14px;margin-top:34px;flex-wrap:wrap}.button{padding:15px 23px;border-radius:10px;font-weight:750;border:2px solid var(--charcoal)}.primary{background:var(--orange);border-color:var(--orange);color:#fff}\n.visual{background:var(--charcoal);border-radius:28px;padding:48px;color:#fff;min-height:390px;display:flex;flex-direction:column;justify-content:center}.visual .leafmark{transform:scale(1.8);margin:0 0 35px 15px}.visual h2{font-size:36px;margin:0 0 12px}.visual p{color:#ddd;font-size:17px}.orange-line{width:74px;height:5px;background:var(--orange);border-radius:4px;margin-top:24px}\nsection{padding:90px 7vw}.sectionhead{max-width:700px;margin-bottom:45px}.sectionhead h2{font-size:40px;margin:0 0 12px;color:var(--charcoal)}.sectionhead p{color:var(--muted);font-size:17px;line-height:1.6}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}.card{border:1px solid #e7e7e5;border-radius:16px;padding:28px;background:#fff;border-top:4px solid var(--orange)}.card h3{margin:0 0 10px;font-size:20px}.card p{margin:0;color:var(--muted);line-height:1.6}.how{background:var(--soft)}.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:28px}.num{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;background:var(--orange);color:#fff;font-weight:800;margin-bottom:18px}\n.notice{background:var(--charcoal);color:#fff;border-radius:20px;padding:40px;display:flex;justify-content:space-between;align-items:center;gap:25px}.notice h2{margin:0 0 8px;font-size:30px}.notice p{margin:0;color:#d7d7d7;max-width:700px}\nfooter{padding:40px 7vw;background:#292b2e;color:#d7d7d7;display:flex;justify-content:space-between;gap:30px;flex-wrap:wrap}.footbrand{color:#fff;font-weight:800}\n@media(max-width:800px){.links a:not(.cta){display:none}.hero{grid-template-columns:1fr;padding-top:60px}.visual{min-height:300px}.grid,.steps{grid-template-columns:1fr}.notice{align-items:flex-start;flex-direction:column}.hero h1{letter-spacing:-2px}}\n</style></head>\n<body>\n<nav><a class=\"brand\" href=\"#\"><span class=\"leafmark\"><i class=\"leaf a\"></i><i class=\"leaf b\"></i></span><span>clubvel</span></a><div class=\"links\"><a href=\"#features\">Features</a><a href=\"#how\">How it works</a><a class=\"cta\" href=\"#status\">Get Clubvel</a></div></nav>\n<main>\n<div class=\"hero\"><div><div class=\"eyebrow\">Built for South African stokvels</div><h1>Your group.<br>Your records.<br><span>Together.</span></h1><p>Clubvel gives stokvel members one place to organise groups, keep contribution records, upload payment proofs and see the information recorded for their group.</p><div class=\"actions\"><a class=\"button primary\" href=\"#features\">Explore Clubvel</a><a class=\"button\" href=\"#how\">How it works</a></div></div><div class=\"visual\"><span class=\"leafmark\"><i class=\"leaf a\"></i><i class=\"leaf b\"></i></span><h2>save, plan, grow together</h2><p>One person. One Clubvel account. Different roles in different groups.</p><div class=\"orange-line\"></div></div></div>\n<section id=\"features\"><div class=\"sectionhead\"><h2>What Clubvel helps you manage</h2><p>Clear group records without inventing financial scores, balances or payment states that are not supported by recorded activity.</p></div><div class=\"grid\">\n<div class=\"card\"><h3>Contributions</h3><p>See recorded contribution information for each group and period, including confirmed and outstanding states where the group has recorded them.</p></div>\n<div class=\"card\"><h3>Payment proofs</h3><p>Upload proof against the relevant group contribution so the record stays connected to the payment it belongs to.</p></div>\n<div class=\"card\"><h3>Groups & roles</h3><p>Create a group or accept an invitation. Your role belongs to that group, not to your whole Clubvel account.</p></div>\n<div class=\"card\"><h3>Claims & payouts</h3><p>See claim and payout information only when it has actually been recorded for you and your group.</p></div>\n<div class=\"card\"><h3>Invitations</h3><p>Invited members choose whether to accept. Membership is created only after acceptance.</p></div>\n<div class=\"card\"><h3>Your history</h3><p>Clubvel builds a record from verifiable activity in your groups rather than displaying a made-up Trust Score.</p></div>\n</div></section>\n<section class=\"how\" id=\"how\"><div class=\"sectionhead\"><h2>Simple by design</h2></div><div class=\"steps\"><div><div class=\"num\">1</div><h3>Create your account</h3><p>Register as a person. You do not choose an account-wide admin, treasurer or member role.</p></div><div><div class=\"num\">2</div><h3>Create or join a group</h3><p>Create your own group or accept an invitation to a group you know.</p></div><div><div class=\"num\">3</div><h3>Keep the group record current</h3><p>Record contributions, proofs and group activity so members can see what has actually happened.</p></div></div></section>\n<section id=\"status\"><div class=\"notice\"><div><h2>Clubvel is being prepared for release.</h2><p>We are validating the app before publishing public download links. We will not send you to an old APK or promise an app-store release that is not yet available.</p></div><a class=\"button primary\" href=\"mailto:support@clubvel.co.za\">Contact Clubvel</a></div></section>\n</main>\n<footer><div><span class=\"footbrand\">clubvel</span><br>South Africa</div><div>© 2026 Clubvel. Group records made clearer.</div></footer>\n</body></html>")

# Catch-all route to prevent 404 errors - redirects to main website
@app.get("/{path:path}", response_class=HTMLResponse)
async def catch_all(path: str, request: Request):
    """Catch-all route for any unmatched paths - serves the main website"""
    # Skip API routes - they should return proper 404
    if path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Not found")
    # For all other paths, redirect to main website
    return await clubvel_website()

@app.on_event("shutdown")
async def shutdown_db_client():
    client.close()
