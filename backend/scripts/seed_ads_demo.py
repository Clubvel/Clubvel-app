"""Seed fictional, Sample-tagged advertisers and campaigns into STAGING only.

Usage (from backend/, with staging MONGO_URL and DB_NAME exported):
  python3 scripts/seed_ads_demo.py --confirm            # upsert (idempotent)
  python3 scripts/seed_ads_demo.py --confirm --reset    # delete is_sample docs only
  python3 scripts/seed_ads_demo.py --confirm --reset --reset-events
Writes no impressions or clicks.
"""
import argparse
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import certifi
from dotenv import load_dotenv
from pymongo import MongoClient

load_dotenv(Path(__file__).resolve().parents[1] / ".env")
STAGING_DB = "clubvel_staging"

ADVERTISERS = [
    ("sample-adv-ubuntu-bank", "Ubuntu Trust Bank", "bank", "SAMPLE-0001"),
    ("sample-adv-lerato-mutual", "Lerato Mutual Assurance", "insurer", "SAMPLE-0002"),
    ("sample-adv-kgosi-funeral", "Kgosi Funeral & Life", "insurer", "SAMPLE-0003"),
    ("sample-adv-sizwe-wealth", "Sizwe Wealth Partners", "other_fsi", "SAMPLE-0004"),
]

# The app's alerts screen uses member_community, so alerts content targets both.
PLACEMENTS = {"member_alerts": ["member_alerts", "member_community"]}

COPY = {
    "member_home": [
        ("spotlight", 2, "Funeral cover for the whole family", "Simple cover options built around stokvels and burial societies.", "Get a quote"),
        ("spotlight", 0, "Everyday banking, made simple", "Open a transactional account in minutes. Terms apply.", "Learn more"),
        ("banner", 1, "Protect what matters most", "Talk to Lerato Mutual about life cover.", "Find out more"),
    ],
    "member_claims": [
        ("spotlight", 1, "Claims paid with care", "See how Lerato Mutual supports families when it counts.", "How it works"),
        ("spotlight", 2, "Ready when your family needs us", "Dedicated claims support, 24 hours a day.", "Contact us"),
        ("banner", 2, "Need cover as well?", "Kgosi Funeral & Life: ask about family plans.", "Learn more"),
    ],
    "member_payments": [
        ("spotlight", 0, "Save as a group, bank as a team", "Group savings accounts for clubs and societies. Terms apply.", "See options"),
        ("spotlight", 3, "Grow your club's savings", "Sizwe Wealth Partners: talk to an adviser about long-term plans.", "Book a call"),
        ("banner", 0, "Pay and receive with ease", "Ubuntu Trust Bank business accounts for clubs.", "Open account"),
    ],
    "member_alerts": [
        ("spotlight", 3, "Stay ahead of what matters", "Free monthly money tips from Sizwe Wealth Partners.", "Subscribe"),
        ("spotlight", 1, "Review your cover today", "A quick check-up can keep your family protected.", "Start review"),
        ("banner", 3, "Plan for the long term", "Speak to a Sizwe adviser.", "Learn more"),
    ],
    "member_club": [
        ("spotlight", 2, "Cover your club members", "Group funeral plans designed for clubs and burial societies.", "Request a quote"),
        ("spotlight", 0, "A better home for club funds", "Ubuntu Trust Bank offers club-friendly accounts. Terms apply.", "Learn more"),
        ("banner", 1, "Looking after your club", "Lerato Mutual group cover options.", "Find out more"),
    ],
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--confirm", action="store_true")
    ap.add_argument("--reset", action="store_true")
    ap.add_argument("--reset-events", action="store_true")
    args = ap.parse_args()

    mongo_url = os.environ.get("MONGO_URL", "").strip()
    db_name = os.environ.get("DB_NAME", "").strip()
    safe_url = re.sub(r"(://)[^@]*@", r"\1***@", mongo_url)
    print(f"target: {safe_url}  db={db_name}")
    if db_name != STAGING_DB or f"/{STAGING_DB}" not in mongo_url:
        sys.exit(f"REFUSED: DB_NAME and MONGO_URL must both target {STAGING_DB}.")
    if not args.confirm:
        sys.exit("Dry stop: re-run with --confirm to write.")

    db = MongoClient(mongo_url, tlsCAFile=certifi.where())[db_name]

    if args.reset:
        ids = [c["id"] for c in db.advertising_campaigns.find({"is_sample": True}, {"id": 1})]
        a = db.advertising_campaigns.delete_many({"is_sample": True}).deleted_count
        b = db.advertisers.delete_many({"is_sample": True}).deleted_count
        print(f"deleted {a} sample campaigns, {b} sample advertisers")
        if args.reset_events and ids:
            e = db.advertising_events.delete_many({"campaign_id": {"$in": ids}}).deleted_count
            f = db.advertising_member_frequency.delete_many({"campaign_id": {"$in": ids}}).deleted_count
            print(f"deleted {e} events, {f} frequency records")
        return

    now = datetime.now(timezone.utc)
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    start, end = midnight - timedelta(days=1), midnight + timedelta(days=90)

    names = {}
    for i, (aid, name, atype, reg) in enumerate(ADVERTISERS):
        names[i] = (aid, name)
        doc = {
            "id": aid, "organization_name": name, "advertiser_type": atype,
            "legal_name": f"{name} (Pty) Ltd [SAMPLE]",
            "registration_number": reg, "registration_number_normalized": reg.upper(),
            "contact_name": "Sample Contact", "email": f"{aid}@example.com",
            "phone": "0110000000", "website": "https://example.com", "country": "ZA",
            "status": "approved", "updated_at": now,
            "reviewed_at": now, "reviewed_by": "seed-script", "review_reason": "Sample data",
            "is_sample": True,
        }
        db.advertisers.update_one({"id": aid}, {"$set": doc, "$setOnInsert": {"created_at": now}}, upsert=True)

    n = 0
    for panel, rows in COPY.items():
        for idx, (slot, adv, headline, body, cta) in enumerate(rows, start=1):
            cid = f"sample-camp-{panel}-{slot}-{idx}"
            aid, aname = names[adv]
            doc = {
                "id": cid, "advertiser_id": aid, "advertiser_name": aname,
                "name": f"Sample {slot} - {panel} #{idx}",
                "objective": "Investor demo sample campaign",
                "headline": headline, "body": body,
                "creative_type": "text", "creative_url": None,
                "placements": PLACEMENTS.get(panel, [panel]),
                "start_date": start, "end_date": end,
                "budget": 25000.0, "currency": "ZAR", "country": "ZA",
                "status": "approved", "updated_at": now, "created_by": "seed-script",
                "reviewed_at": now, "reviewed_by": "seed-script", "review_reason": "Sample data",
                "slot": slot, "cta_label": cta, "cta_url": "https://example.com/sample-offer",
                "is_sample": True,
                "created_at": now - timedelta(seconds=n),
            }
            db.advertising_campaigns.update_one({"id": cid}, {"$set": doc}, upsert=True)
            n += 1
    print(f"upserted {len(ADVERTISERS)} advertisers, {n} campaigns (all is_sample=True)")


if __name__ == "__main__":
    main()
