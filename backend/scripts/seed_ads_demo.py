"""Seed Sample-tagged demo advertisers/campaigns into STAGING only.
  python3 scripts/seed_ads_demo.py --confirm --reset --reset-events
  python3 scripts/seed_ads_demo.py --confirm
Writes no impressions or clicks. Brands are illustrative mock-ups, not affiliated.
"""
import argparse, os, re, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
import certifi
from dotenv import load_dotenv
from pymongo import MongoClient

load_dotenv(Path(__file__).resolve().parents[1] / ".env")
STAGING_DB = "clubvel_staging"

ADVERTISERS = [
    ("sample-adv-old-mutual", "Old Mutual", "insurer", "SAMPLE-0001", "#00281F", "#8DC63F"),
    ("sample-adv-sanlam", "Sanlam", "insurer", "SAMPLE-0002", "#0B4F9C", "#00A3E0"),
    ("sample-adv-absa", "Absa", "bank", "SAMPLE-0003", "#AF144B", "#FFFFFF"),
    ("sample-adv-nedbank", "Nedbank", "bank", "SAMPLE-0004", "#006341", "#7AB800"),
    ("sample-adv-standard-bank", "Standard Bank", "bank", "SAMPLE-0005", "#0033A1", "#00A3E0"),
    ("sample-adv-tymebank", "TymeBank", "bank", "SAMPLE-0006", "#111111", "#F5B400"),
]
OM, SAN, ABS, NED, SB, TYME = range(6)
PLACEMENTS = {"member_alerts": ["member_alerts", "member_community"]}
COPY = {
    "member_home": [
        ("spotlight", OM, "Protect what matters most", "Explore cover options for you and your family.", "Learn more"),
        ("spotlight", SB, "Banking built around you", "Explore everyday accounts for you and your club.", "Learn more"),
        ("banner", TYME, "Simple everyday banking", "Explore a simple way to bank.", "Find out more"),
    ],
    "member_claims": [
        ("spotlight", OM, "Be ready when it counts", "Learn how cover can support your family.", "How it works"),
        ("spotlight", SAN, "Plan ahead for your family", "Explore ways to plan for the future.", "See options"),
        ("banner", ABS, "Banking that moves with you", "Explore everyday accounts.", "Learn more"),
    ],
    "member_payments": [
        ("spotlight", NED, "Money made simple", "Explore accounts for everyday payments.", "See options"),
        ("spotlight", TYME, "Save and pay with ease", "Explore simple saving and payment tools.", "Learn more"),
        ("banner", SB, "Pay and save with ease", "Explore accounts for clubs and societies.", "Find out more"),
    ],
    "member_alerts": [
        ("spotlight", ABS, "Stay scam-aware", "Simple tips for keeping your money safe.", "Read tips"),
        ("spotlight", SAN, "Review your cover", "A quick check-up can keep your family protected.", "Start review"),
        ("banner", NED, "Bank safely, every day", "Tips for safer everyday banking.", "Learn more"),
    ],
    "member_club": [
        ("spotlight", OM, "Cover for your club", "Group cover options for clubs and societies.", "Request info"),
        ("spotlight", SB, "A home for club funds", "Explore business accounts for your club.", "Learn more"),
        ("banner", SAN, "Looking after your club", "Explore options for clubs and societies.", "Find out more"),
    ],
}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--confirm", action="store_true")
    ap.add_argument("--reset", action="store_true")
    ap.add_argument("--reset-events", action="store_true")
    args = ap.parse_args()
    url = os.environ.get("MONGO_URL", "").strip()
    name = os.environ.get("DB_NAME", "").strip()
    print("target:", re.sub(r"(://)[^@]*@", r"\1***@", url), "db=" + name)
    if name != STAGING_DB or f"/{STAGING_DB}" not in url:
        sys.exit(f"REFUSED: must target {STAGING_DB}.")
    if not args.confirm:
        sys.exit("Dry stop: re-run with --confirm.")
    db = MongoClient(url, tlsCAFile=certifi.where())[name]
    if args.reset:
        ids = [c["id"] for c in db.advertising_campaigns.find({"is_sample": True}, {"id": 1})]
        a = db.advertising_campaigns.delete_many({"is_sample": True}).deleted_count
        b = db.advertisers.delete_many({"is_sample": True}).deleted_count
        print(f"deleted {a} sample campaigns, {b} sample advertisers")
        if args.reset_events and ids:
            db.advertising_events.delete_many({"campaign_id": {"$in": ids}})
            db.advertising_member_frequency.delete_many({"campaign_id": {"$in": ids}})
        return
    now = datetime.now(timezone.utc)
    mid = now.replace(hour=0, minute=0, second=0, microsecond=0)
    start, end = mid - timedelta(days=1), mid + timedelta(days=90)
    adv = {}
    for i, (aid, nm, typ, reg, bg, ac) in enumerate(ADVERTISERS):
        adv[i] = (aid, nm, bg, ac)
        doc = {"id": aid, "organization_name": nm, "advertiser_type": typ,
               "legal_name": f"{nm} [SAMPLE MOCK-UP]", "registration_number": reg,
               "registration_number_normalized": reg.upper(), "contact_name": "Sample Contact",
               "email": f"{aid}@example.com", "phone": "0110000000", "website": "https://example.com",
               "country": "ZA", "status": "approved", "updated_at": now, "reviewed_at": now,
               "reviewed_by": "seed-script", "review_reason": "Sample data", "is_sample": True}
        db.advertisers.update_one({"id": aid}, {"$set": doc, "$setOnInsert": {"created_at": now}}, upsert=True)
    n = 0
    for panel, rows in COPY.items():
        for idx, (slot, i, head, body, cta) in enumerate(rows, start=1):
            cid = f"sample-camp-{panel}-{slot}-{idx}"
            aid, nm, bg, ac = adv[i]
            doc = {"id": cid, "advertiser_id": aid, "advertiser_name": nm,
                   "name": f"Sample {slot} - {panel} #{idx}", "objective": "Investor demo sample campaign",
                   "headline": head, "body": body, "creative_type": "text", "creative_url": None,
                   "placements": PLACEMENTS.get(panel, [panel]), "start_date": start, "end_date": end,
                   "budget": 25000.0, "currency": "ZAR", "country": "ZA", "status": "approved",
                   "updated_at": now, "created_by": "seed-script", "reviewed_at": now,
                   "reviewed_by": "seed-script", "review_reason": "Sample data", "slot": slot,
                   "cta_label": cta, "cta_url": "https://example.com/sample-offer",
                   "brand_color": bg, "accent_color": ac, "is_sample": True,
                   "created_at": now - timedelta(seconds=n)}
            db.advertising_campaigns.update_one({"id": cid}, {"$set": doc}, upsert=True)
            n += 1
    print(f"upserted {len(ADVERTISERS)} advertisers, {n} campaigns")

if __name__ == "__main__":
    main()
