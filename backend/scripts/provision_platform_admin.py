"""One-time private bootstrap for the first Clubvel platform administrator.

Run locally with the intended MongoDB environment variables configured.
There is deliberately no public API endpoint for initial administrator creation.
"""

import asyncio
import getpass
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

import certifi
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from passlib.context import CryptContext
from pymongo.errors import DuplicateKeyError


BACKEND_DIR = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND_DIR / ".env")

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


def required_environment(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Required environment variable {name} is not configured.")
    return value


def validate_email(value: str) -> str:
    value = value.strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
        raise ValueError("Enter a valid email address.")
    return value


async def provision() -> None:
    mongo_url = required_environment("MONGO_URL")
    database_name = os.environ.get("DB_NAME", "clubvel").strip() or "clubvel"

    # Require the separate administrator signing secret before provisioning.
    admin_secret = required_environment("PLATFORM_ADMIN_JWT_SECRET")
    if len(admin_secret) < 32:
        raise RuntimeError(
            "PLATFORM_ADMIN_JWT_SECRET must contain at least 32 characters."
        )

    client_options = {
        "serverSelectionTimeoutMS": 30000,
        "connectTimeoutMS": 30000,
    }

    if "mongodb+srv" in mongo_url or "mongodb.net" in mongo_url:
        client_options.update({
            "tls": True,
            "tlsCAFile": certifi.where(),
        })

    # Derive a safe display target without exposing connection credentials.
    from urllib.parse import urlsplit

    parsed_mongo_url = urlsplit(mongo_url)
    mongo_endpoint = parsed_mongo_url.netloc.rsplit("@", 1)[-1]
    if not mongo_endpoint:
        raise RuntimeError("MONGO_URL does not contain a valid database endpoint.")

    expected_confirmation = f"{database_name}@{mongo_endpoint}"

    print("\n========== DATABASE TARGET CONFIRMATION ==========")
    print(f"Database: {database_name}")
    print(f"MongoDB endpoint: {mongo_endpoint}")
    print("No database credentials will be displayed.")
    print()
    confirmation = input(
        f"To confirm this exact target, type {expected_confirmation}: "
    ).strip()

    if confirmation != expected_confirmation:
        raise RuntimeError(
            "Database target confirmation did not match. Provisioning cancelled."
        )

    client = AsyncIOMotorClient(mongo_url, **client_options)

    try:
        await client.admin.command("ping")
        db = client[database_name]
        admins = db.platform_admins

        # Unique indexes protect administrator identity and the bootstrap slot.
        await admins.create_index("id", unique=True)
        await admins.create_index("email", unique=True)
        await admins.create_index(
            "bootstrap_key",
            unique=True,
            partialFilterExpression={"bootstrap_key": {"$exists": True}},
        )

        if await admins.count_documents({}) != 0:
            raise RuntimeError(
                "Platform administrators already exist. "
                "Initial provisioning is restricted to an empty collection."
            )

        print(f"\nConnected to database: {database_name}")
        print("Creating the first platform administrator.")

        name = input("Administrator full name: ").strip()
        if len(name) < 2 or len(name) > 120:
            raise ValueError("Name must contain between 2 and 120 characters.")

        email = validate_email(input("Administrator email: "))

        password = getpass.getpass("Administrator password: ")
        confirmation = getpass.getpass("Confirm password: ")

        if password != confirmation:
            raise ValueError("Passwords do not match.")
        if len(password) < 12:
            raise ValueError("Password must contain at least 12 characters.")
        if len(password.encode("utf-8")) > 72:
            raise ValueError("Password must not exceed 72 UTF-8 bytes.")

        now = datetime.now(timezone.utc)
        admin = {
            "id": str(uuid.uuid4()),
            "name": name,
            "email": email,
            "password_hash": pwd_context.hash(password),
            "status": "active",
            "role": "platform_admin",
            "bootstrap_key": "clubvel-initial-platform-admin",
            "created_at": now,
            "updated_at": now,
        }

        try:
            await admins.insert_one(admin)
        except DuplicateKeyError:
            raise RuntimeError(
                "Administrator creation was blocked by a uniqueness safeguard. "
                "Check the platform_admins collection before retrying."
            )

        print("\nFirst platform administrator created successfully.")
        print(f"Administrator ID: {admin['id']}")
        print(f"Administrator email: {admin['email']}")
        print("The password was stored as a bcrypt hash, not plaintext.")

    finally:
        client.close()


if __name__ == "__main__":
    asyncio.run(provision())
