# Clubvel handoff notes (for any AI or developer continuing this work)

Owner is NOT technical: give short, copy-paste commands, one step at a time, explain in plain words.
Environment: Ubuntu on WSL. Never paste passwords/tokens/secrets into chat.

## Setup
- Repo: ~/clubvel-apk-4be1b61, GitHub Clubvel/Clubvel-app
- Ads work is on branch feature/ads-spotlight (branched from feature/ads-phase1). Not yet merged.
- Possible design branch: feature/admin-restyle (check with: git branch --show-current)
- Stack: Expo/React Native frontend (frontend/), FastAPI + MongoDB backend (backend/), hosted on Railway.
- STAGING ONLY: Railway project modest-nature, environment staging, service Clubvel,
  https://clubvel-staging.up.railway.app, database clubvel_staging.
- PRODUCTION MUST NOT BE TOUCHED. Production DB is "clubvel" on the SAME Atlas cluster, so always
  check DB_NAME=clubvel_staging before any script. Never use the eas.json "production" profile.
- Python venv: backend/.venv. Use python3 (no "python").

## Done (all committed and pushed)
- Backend: campaigns have slot (banner|spotlight), cta_label, cta_url (https only), is_sample.
  GET /api/advertising/spotlight?placement=... ; banners exclude spotlight campaigns.
- Seed script backend/scripts/seed_ads_demo.py (staging-only, --confirm, --reset). Seeded 4 fictional
  advertisers + 15 sample campaigns across member_home, member_claims, member_payments,
  member_alerts (also targets member_community), member_club.
- Frontend: ClubvelSpotlight.tsx rewired to the endpoint, services/adTracking.ts, AdBanner shows CTA + Sample tag.
- Investor report: GET /api/advertising/platform-admin/campaign-reports?include_sample=true
  (by_slot, by_placement, budget_allocated, optional &illustrative_cpm=; no real spend exists).
- ADVERTISER_JWT_SECRET and PLATFORM_ADMIN_JWT_SECRET set on Railway staging.
- Platform admin already exists in staging: ken.nchabeleng@outlook.com (login: POST
  /api/advertising/platform-admin/login with email+password).
- Staging backend was deployed with "railway up --service Clubvel --environment staging --detach"
  (uploads local code; a later auto-deploy could replace it).
- Staging APK built locally and works.

## Build recipe (EAS cloud quota used until Jan 1 2027, so build locally)
/tmp is a 2GB tmpfs, so use the big disk:
  mkdir -p ~/eas-work/tmp ~/eas-work/build; cd ~/clubvel-apk-4be1b61/frontend
  export ANDROID_HOME=$HOME/Android/Sdk ANDROID_SDK_ROOT=$HOME/Android/Sdk
  export TMPDIR=$HOME/eas-work/tmp EAS_LOCAL_BUILD_WORKINGDIR=$HOME/eas-work/build
  EAS_BUILD_DISABLE_EXPO_DOCTOR_STEP=1 eas build --platform android --profile preview --local
Takes 20-40+ min. APK lands in frontend/build-*.apk. Copy to Windows Downloads via /mnt/c/Users/<name>/Downloads.
Builds are slow, so batch UI changes and do ONE build.

## Open tasks (in order)
1. Member panels: make Payments (app/(member)/proofs.tsx), Claims, Alerts match Home, in this order:
   Avatar block, then the + and x block, then Ad Banner, then Clubvel Spotlight.
   Keep Alerts' ad placement as member_community. Change layout only, not behaviour.
   Prefer reusing Home's top section as a shared component. Do Payments first, owner checks, then others.
2. Restyle admin screens (treasurer screens in app/(treasurer)/ AND app/platform-admin/) to look and
   feel like the member screens. Pilot one screen, then small commits per group. Platform admin last.
3. New combined build, install, test sample ads on phone (use several accounts; frequency cap is
   3 impressions per account per campaign per 24h), then check the investor report.
4. Owner should change the platform-admin password (it was exposed in an earlier chat).
5. Merge feature/ads-spotlight into feature/ads-phase1 via pull request (not main/production until after demo).

## Working rules that avoided problems
- Edit files with scripts that abort if the anchor text doesn't match exactly once; check git diff.
- Commit only specific paths. Never "git add ." (stray untracked files: a file named ",",
  frontend/android/Task, *.club-photo-backup-*, prompt .md/.txt files).
- Login to the app uses phone_number, not email. Don't print raw login responses (they can echo passwords).
- Replace <placeholders> in commands; angle brackets break bash.
- Run commands from the repo root unless stated.

## DESIGN DECISIONS v10 (agreed with owner, Nordic style)
- Sage background, mustard clubs block, flat dark olive tab bar, Space Grotesk-style sans, two-tone greeting.
- Fixed top block (does NOT scroll): round avatar 124px (block height unchanged), greeting or panel title, date left and panel label right.
- Everything below scrolls: edge-to-edge clubs/payments block, then inset rounded Ad Banner and Clubvel Spotlight cards.
- Ads use each advertiser's brand_color and accent_color plus a logo tile (assets/ads/*.png, letter-tile fallback). DEMO ONLY: remove assets/ads before any public release.
- Panel order on Home, Payments, Claims, Alerts: avatar block, clubs/payments block, Ad Banner, Spotlight.
- Titles: Home greeting + "Your clubs"; Payments "Proof of payments" + "Your payments"; Claims "Claims" + "Your claims"; Alerts "Alerts" + "Your alerts".
- Club sheets (My clubs, Create, Join): cream bottom sheets, drag handle, small close button, pill buttons, "1 member" wording.
- Advertisers: Old Mutual, Sanlam, Absa, Nedbank, Standard Bank, TymeBank, Clarity by Investec. Seed script to be updated. Alerts ads also target member_community.
- Branch for this work: feature/member-restyle.
