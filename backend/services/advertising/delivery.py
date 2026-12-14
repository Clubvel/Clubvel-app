"""Authenticated advertising delivery and event tracking for Clubvel."""

import asyncio
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Optional

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, Field
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError


ALLOWED_PLACEMENTS = {
    "member_home",
    "member_claims",
    "member_payments",
    "member_alerts",
    "member_community",
    "member_club",
    "treasurer_dashboard",
    "treasurer_contributions",
    "treasurer_reports",
    "treasurer_members",
    "treasurer_claims",
}


def _as_date(value) -> Optional[date]:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            return None
    return None


def create_ad_delivery_router(db, authenticated_user_id: Callable) -> APIRouter:
    router = APIRouter(tags=["Advertising Delivery"])

    indexes_ready = False
    indexes_lock = asyncio.Lock()

    async def ensure_event_indexes():
        nonlocal indexes_ready

        if indexes_ready:
            return

        async with indexes_lock:
            if indexes_ready:
                return

            await db.advertising_events.create_index(
                "event_id",
                unique=True,
            )
            await db.advertising_events.create_index(
                [
                    ("placement", 1),
                    ("event_type", 1),
                    ("campaign_id", 1),
                ],
                name="advertising_placement_event_campaign",
            )
            await db.advertising_member_frequency.create_index(
                [
                    ("user_id", 1),
                    ("campaign_id", 1),
                ],
                unique=True,
                name="advertising_member_campaign_frequency",
            )
            indexes_ready = True

    async def reserve_member_impression(
        user_id: str,
        campaign_id: str,
        event_id: str,
        now: datetime,
    ):
        collection = db.advertising_member_frequency
        key = {
            "user_id": user_id,
            "campaign_id": campaign_id,
        }

        try:
            await collection.update_one(
                key,
                {
                    "$setOnInsert": {
                        "impressions": [],
                        "created_at": now,
                    }
                },
                upsert=True,
            )
        except DuplicateKeyError:
            pass

        cutoff = now - timedelta(hours=24)

        return await collection.find_one_and_update(
            key,
            [
                {
                    "$set": {
                        "impressions": {
                            "$filter": {
                                "input": {"$ifNull": ["$impressions", []]},
                                "as": "entry",
                                "cond": {
                                    "$gt": ["$$entry.created_at", cutoff]
                                },
                            }
                        }
                    }
                },
                {
                    "$set": {
                        "_already_reserved": {
                            "$in": [
                                event_id,
                                {
                                    "$map": {
                                        "input": "$impressions",
                                        "as": "entry",
                                        "in": "$$entry.event_id",
                                    }
                                },
                            ]
                        }
                    }
                },
                {
                    "$set": {
                        "_reservation_granted": {
                            "$or": [
                                "$_already_reserved",
                                {
                                    "$lt": [
                                        {"$size": "$impressions"},
                                        3,
                                    ]
                                },
                            ]
                        }
                    }
                },
                {
                    "$set": {
                        "impressions": {
                            "$cond": [
                                {
                                    "$and": [
                                        "$_reservation_granted",
                                        {"$not": ["$_already_reserved"]},
                                    ]
                                },
                                {
                                    "$concatArrays": [
                                        "$impressions",
                                        [{
                                            "event_id": event_id,
                                            "created_at": now,
                                        }],
                                    ]
                                },
                                "$impressions",
                            ]
                        },
                        "updated_at": now,
                    }
                },
            ],
            return_document=ReturnDocument.AFTER,
        )

    @router.get("/advertising/delivery")
    async def deliver_ad(
        placement: str = Query(..., min_length=3, max_length=64),
        authorization: Optional[str] = Header(default=None),
    ):
        user_id = authenticated_user_id(authorization)
        if placement not in ALLOWED_PLACEMENTS:
            raise HTTPException(status_code=422, detail="Invalid advertising placement.")

        today = datetime.now(timezone.utc).date()
        cursor = db.advertising_campaigns.find({
            "status": "approved",
            "country": "ZA",
            "placements": placement,
            "slot": {"$ne": "spotlight"},
        }).sort("created_at", -1).limit(100)

        eligible = []

        async for campaign in cursor:
            if campaign.get("creative_type") not in {"image", "text"}:
                continue

            start = _as_date(campaign.get("start_date"))
            end = _as_date(campaign.get("end_date"))
            if not start or not end or not (start <= today <= end):
                continue

            advertiser = await db.advertisers.find_one({
                "id": campaign.get("advertiser_id"),
                "status": "approved",
            })
            if not advertiser:
                continue

            campaign["_delivery_advertiser_name"] = advertiser.get(
                "organization_name",
                campaign.get("advertiser_name", ""),
            )
            eligible.append(campaign)

        if not eligible:
            return {"ad": None}

        # Exclude campaigns for which this authenticated member has already
        # used all three impression reservations in the rolling 24-hour window.
        cutoff = datetime.now(timezone.utc) - timedelta(hours=24)
        campaign_ids = [campaign["id"] for campaign in eligible]

        frequency_cursor = db.advertising_member_frequency.aggregate([
            {
                "$match": {
                    "user_id": user_id,
                    "campaign_id": {"$in": campaign_ids},
                }
            },
            {
                "$project": {
                    "campaign_id": 1,
                    "active_impressions": {
                        "$filter": {
                            "input": {"$ifNull": ["$impressions", []]},
                            "as": "entry",
                            "cond": {
                                "$gt": ["$$entry.created_at", cutoff]
                            },
                        }
                    },
                }
            },
            {
                "$match": {
                    "$expr": {
                        "$gte": [
                            {"$size": "$active_impressions"},
                            3,
                        ]
                    }
                }
            },
            {"$project": {"campaign_id": 1}},
        ])

        exhausted_campaign_ids = set()
        async for item in frequency_cursor:
            exhausted_campaign_ids.add(item["campaign_id"])

        eligible = [
            campaign for campaign in eligible
            if campaign["id"] not in exhausted_campaign_ids
        ]

        if not eligible:
            return {"ad": None}

        # Count impressions separately for this placement. The least-served
        # eligible campaign gets the next opportunity to be displayed.
        impression_counts = {}
        event_cursor = db.advertising_events.aggregate([
            {
                "$match": {
                    "event_type": "impression",
                    "placement": placement,
                }
            },
            {
                "$group": {
                    "_id": "$campaign_id",
                    "impressions": {"$sum": 1},
                }
            },
        ])

        async for item in event_cursor:
            impression_counts[item["_id"]] = item["impressions"]

        selected = min(
            eligible,
            key=lambda campaign: (
                impression_counts.get(campaign["id"], 0),
                str(campaign.get("created_at") or ""),
                campaign["id"],
            ),
        )

        return {
            "ad": {
                "id": selected["id"],
                "headline": selected.get("headline", ""),
                "body": selected.get("body", ""),
                "creative_type": selected.get("creative_type", "text"),
                "creative_url": selected.get("creative_url"),
                "advertiser_name": selected["_delivery_advertiser_name"],
                "placement": placement,
                "cta_label": selected.get("cta_label"),
                "cta_url": selected.get("cta_url"),
                "is_sample": bool(selected.get("is_sample", False)),
                "brand_color": selected.get("brand_color"),
                "accent_color": selected.get("accent_color"),
            }
        }

    @router.get("/advertising/spotlight")
    async def get_spotlight(
        placement: str = Query(..., min_length=3, max_length=64),
        limit: int = Query(3, ge=1, le=10),
        authorization: Optional[str] = Header(default=None),
    ):
        authenticated_user_id(authorization)
        if placement not in ALLOWED_PLACEMENTS:
            raise HTTPException(status_code=422, detail="Invalid advertising placement.")

        today = datetime.now(timezone.utc).date()
        cursor = db.advertising_campaigns.find({
            "status": "approved",
            "country": "ZA",
            "slot": "spotlight",
            "placements": placement,
        }).sort("created_at", -1).limit(50)

        items = []
        async for campaign in cursor:
            if campaign.get("creative_type") not in {"image", "text", "video"}:
                continue
            start = _as_date(campaign.get("start_date"))
            end = _as_date(campaign.get("end_date"))
            if not start or not end or not (start <= today <= end):
                continue
            advertiser = await db.advertisers.find_one({
                "id": campaign.get("advertiser_id"),
                "status": "approved",
            })
            if not advertiser:
                continue
            items.append({
                "id": campaign["id"],
                "headline": campaign.get("headline", ""),
                "body": campaign.get("body", ""),
                "creative_type": campaign.get("creative_type", "text"),
                "creative_url": campaign.get("creative_url"),
                "advertiser_name": advertiser.get(
                    "organization_name", campaign.get("advertiser_name", "")
                ),
                "logo_url": advertiser.get("logo_url"),
                "placement": placement,
                "slot": "spotlight",
                "cta_label": campaign.get("cta_label"),
                "cta_url": campaign.get("cta_url"),
                "is_sample": bool(campaign.get("is_sample", False)),
                "brand_color": campaign.get("brand_color"),
                "accent_color": campaign.get("accent_color"),
            })
            if len(items) >= limit:
                break
        return {"items": items}

    class AdEvent(BaseModel):
        campaign_id: str = Field(min_length=1, max_length=64)
        event_id: str = Field(min_length=8, max_length=100)
        event_type: str = Field(pattern="^(impression|click)$")
        placement: str = Field(min_length=3, max_length=64)

    @router.post("/advertising/events")
    async def record_ad_event(
        data: AdEvent,
        authorization: Optional[str] = Header(default=None),
    ):
        user_id = authenticated_user_id(authorization)
        if data.placement not in ALLOWED_PLACEMENTS:
            raise HTTPException(status_code=422, detail="Invalid advertising placement.")

        campaign = await db.advertising_campaigns.find_one({
            "id": data.campaign_id,
            "status": "approved",
            "country": "ZA",
            "placements": data.placement,
        })
        if not campaign:
            raise HTTPException(status_code=404, detail="Campaign is no longer available.")

        if campaign.get("creative_type") not in {"image", "text", "video"}:
            raise HTTPException(status_code=404, detail="Campaign creative type is not supported.")

        today = datetime.now(timezone.utc).date()
        start = _as_date(campaign.get("start_date"))
        end = _as_date(campaign.get("end_date"))
        if not start or not end or not (start <= today <= end):
            raise HTTPException(status_code=404, detail="Campaign is not currently active.")

        advertiser = await db.advertisers.find_one({
            "id": campaign.get("advertiser_id"),
            "status": "approved",
        })
        if not advertiser:
            raise HTTPException(status_code=404, detail="Advertiser is not currently approved.")

        await ensure_event_indexes()

        existing_event = await db.advertising_events.find_one(
            {"event_id": data.event_id},
            {
                "_id": 0,
                "user_id": 1,
                "campaign_id": 1,
                "event_type": 1,
                "placement": 1,
            },
        )
        if existing_event:
            same_event = (
                existing_event.get("user_id") == user_id
                and existing_event.get("campaign_id") == data.campaign_id
                and existing_event.get("event_type") == data.event_type
                and existing_event.get("placement") == data.placement
            )
            if same_event:
                return {"recorded": True, "duplicate": True}

            raise HTTPException(
                status_code=409,
                detail="Event ID is already associated with a different event.",
            )

        now = datetime.now(timezone.utc)

        if data.event_type == "impression":
            reservation = await reserve_member_impression(
                user_id=user_id,
                campaign_id=data.campaign_id,
                event_id=data.event_id,
                now=now,
            )
            if not reservation or reservation.get("_reservation_granted") is not True:
                raise HTTPException(
                    status_code=429,
                    detail="The impression limit for this campaign has been reached.",
                )

        event = {
            "event_id": data.event_id,
            "campaign_id": data.campaign_id,
            "event_type": data.event_type,
            "placement": data.placement,
            "user_id": user_id,
            "created_at": now,
        }

        try:
            await db.advertising_events.insert_one(event)
            return {"recorded": True, "duplicate": False}

        except DuplicateKeyError:
            # Another request may have inserted this same event concurrently.
            persisted = await db.advertising_events.find_one(
                {"event_id": data.event_id},
                {
                    "_id": 0,
                    "user_id": 1,
                    "campaign_id": 1,
                    "event_type": 1,
                    "placement": 1,
                },
            )

            same_event = bool(
                persisted
                and persisted.get("user_id") == user_id
                and persisted.get("campaign_id") == data.campaign_id
                and persisted.get("event_type") == data.event_type
                and persisted.get("placement") == data.placement
            )

            if same_event:
                return {"recorded": True, "duplicate": True}

            if data.event_type == "impression":
                await db.advertising_member_frequency.update_one(
                    {
                        "user_id": user_id,
                        "campaign_id": data.campaign_id,
                    },
                    {
                        "$pull": {
                            "impressions": {"event_id": data.event_id}
                        }
                    },
                )

            raise HTTPException(
                status_code=409,
                detail="Event ID is already associated with a different event.",
            )

        except Exception:
            # A database/network error can be ambiguous: MongoDB may have
            # saved the event even though the client did not receive an ACK.
            # Check before releasing the reservation.
            persisted = await db.advertising_events.find_one(
                {"event_id": data.event_id},
                {
                    "_id": 0,
                    "user_id": 1,
                    "campaign_id": 1,
                    "event_type": 1,
                    "placement": 1,
                },
            )

            same_event = bool(
                persisted
                and persisted.get("user_id") == user_id
                and persisted.get("campaign_id") == data.campaign_id
                and persisted.get("event_type") == data.event_type
                and persisted.get("placement") == data.placement
            )

            if same_event:
                return {"recorded": True, "duplicate": True}

            if data.event_type == "impression":
                await db.advertising_member_frequency.update_one(
                    {
                        "user_id": user_id,
                        "campaign_id": data.campaign_id,
                    },
                    {
                        "$pull": {
                            "impressions": {"event_id": data.event_id}
                        }
                    },
                )

            if persisted:
                raise HTTPException(
                    status_code=409,
                    detail="Event ID is already associated with a different event.",
                )

            raise

    return router
