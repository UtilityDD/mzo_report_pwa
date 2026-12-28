# VM_MIGRATION_PLAN.md — Option B: Unified Oracle VM Backend & Multi-Zone Scale Plan

> **Status on 2026-12-18**. Phases 2 and 3 have deployment and import history below. The public manifest currently contains 15 datasets. Both GitHub main branches match b4f7730 and production reports v426. The read-only VM audit counted 158 accounts. SSH worked through the configured system proxy. The dedicated login service, Caddy, PocketBase and zone timer were active. Resource use was 557 of 945 MiB RAM and 28% disk. The phase 4 observation period remains open.
> **Read alongside:** [AGENTS.md](AGENTS.md) and [DEVELOPER.md](DEVELOPER.md).
> **For agents on any PC:** Check off tasks here as each phase ships, commit updates to `main`, and push to both `origin` and `smartlineman`.

---

## 1. Locked-In Architecture Decisions (Option B)

1. **Hosting Split (100% Free Tier Forever):**
   - **Vercel Hobby (Free):** Serves **only the lightweight static PWA shell** (HTML/JS/CSS/icons) at `https://mzo-reports.vercel.app` (`< 2 GB / 100 GB` monthly limit). Zero URL disruption for daily active users.
   - **Oracle VM (`130.210.43.11`, existing 1 GB `VM.Standard.E2.1.Micro`):** Serves **100% of data snapshots, PocketBase transactional DB, uploads, auth, and consumer-wise follow-ups** via Caddy (`< 1%` of 10 TB/month Always Free egress).
   - **Origin-independent design:** Keep URLs configurable so switching the static shell to Oracle VM + Cloudflare Free + custom domain (Option A) later is a 10-minute DNS change.
2. **Existing 1 GB Micro VM Constraint & Service Isolation:**
   - Do **not** assume a second VM or Ampere A1 VM (other OCI VMs are used for separate purposes).
   - **Important isolation rule (verified 2026-12-16):** `mzo-reports.service` (`:3000`, `130.210.43.11.sslip.io`) is auto-deployed from a **separate repo (`Karma-path/Disha`)** via `mzo-deploy.timer`. Do **not** merge into `:3000` or touch `Karma-path/Disha`.
   - **`stock-allotment-vm.service` (`:3817`, `stock-vm.130.210.43.11.sslip.io`)** is the dedicated, isolated, lightweight (~45 MB RSS, zero-Express pure Node) Option B VM backend for `mzo-reports.vercel.app`. Grow all Option B VM endpoints (`/api/stock-vm/*`, `/api/login-vm/*`, `/api/followups/*`, `/api/upload-vm/*`) inside this single `:3817` process, and serve `/data-zones/*` `.csv.gz` snapshots directly through Caddy.
3. **Retrofitable Multi-Zone Structure (Zone 2+ added later):**
   - Maintain a clean, config-driven hierarchy (`config/zones.json`) and per-zone storage (`/opt/mzo/data/zones/<zone_id>/`) right now with `malda` as the first zone.
   - Zone 2 (same Zone → Region → Division → CCC hierarchy) will be added later purely via config + data + users, with zero code rewrite.
4. **Mixed Upload Granularity (Scoped Merge Engine):**
   - Incoming uploads/feeds may be: (a) combined multi-zone, (b) single-zone, (c) division-wise, or (d) CCC-wise.
   - VM ingestion must stream-parse rows, map each row via `config/zones.json` office codes/names, auto-detect scope, and replace **only** the matching Zone / Division(s) / CCC(s) while preserving all other offices untouched.
5. **Consumer-Wise Follow-Up Actions Included:**
   - Unify Pending NSC follow-ups (`nsc.html`), DD Visit follow-ups (`dd/dd_visit.html`), Upcoming DD visit notes (`dd/upcomingDD.html`), and future report follow-ups into one authenticated, zone-scoped PocketBase collection (`consumer_followups`) + shared `/api/followups` API (replacing slow/open Google Apps Script endpoints).
6. **Zero Downtime:**
   - Daily users rely on `https://mzo-reports.vercel.app` every workday. Every phase must dual-run, verify live before cutover, and keep an instant rollback path.

---

## 2. Baseline Audit Snapshot (2026-12-16)

- **Oracle VM (`130.210.43.11`):** AMD EPYC 2 vCPU, **945 MiB RAM** (`542 MiB` used, **`543 MiB` swap used**, `403 MiB` avail), **30 GB disk** (`13 GB` used / `18 GB` free).
  - RAM: `pocketbase` 109 MB, `node server.js` 54 MB, `node stock_allotment_vm.js` 48 MB, `caddy` 34 MB, `karma-path-admin` 24 MB, `mzo-stats` 16 MB, OCI agent ~92 MB.
  - Disk (`/opt/mzo` ~2.3 GB): `backup/` 1.1 GB (`pb_data.pre-deploy` 595 MB, `supabase-migration-*` 228 MB, `weekly/` 232 MB), `pocketbase/` 687 MB, `data/snapshots/` 346 MB (duplicate `.csv` + `.rows.json`).
- **Codebase:** 105 HTML files (44 on `data-mzo-ui`, 30 using `mzo_scope.js`, 56 referencing Google Sheets directly, 19 hardcoding `"Malda Zone"`), 40 root JS files, 45 DataHub datasets, `server.js` 6,093 lines / 63 routes (279 Supabase refs, 28 VM refs, 9 Apps Script refs).

---

## 3. Phased Execution Checklist

### Phase 0 — VM Relief, Safety & Security Hygiene (Zero User Impact)
- [x] Verify current weekly PocketBase backup integrity on `130.210.43.11` (`disha-backup-20261212-2139.tar.gz`, 232 MB, `gzip -t` OK; `portal_users.json` has 158 users).
- [x] Archive/remove one-time stale backups (`/opt/mzo/backup/pb_data.pre-deploy` 595 MB, `/opt/mzo/backup/supabase-migration-20261214T023557Z` 228 MB) — `/opt/mzo/backup` reduced from `1.1 GB` → `236 MB` (`17.54 GB` free).
- [ ] Complete `LOGIN_USE_VM=1` cutover on Vercel + close AGENTS.md §9#8 (block anon reads of `pin` on old Supabase fallback project and remove `SUPABASE_FALLBACK_ANON_KEY` from `server.js`). *(Requires owner Vercel/Supabase dashboard action.)*
- [x] Add lightweight VM health check (`mzo-health.py` + `mzo-health.timer` every 5 min, zero resident RAM, writes `/opt/mzo/state/health.json`).

### Google identity pilot

- [x] Configure the Google web client in Testing and add a separate loopback identity check with one approved tester. See DEVELOPER.md for local setup.
- [x] The pilot user confirmed a real Google sign-in in Chrome on 2026-12-18. The server verified the account without creating a portal session.
- [ ] Remove local origins after the pilot ends.
- [x] Local pilot only. Added registration, admin review, correction and rejection with isolated sample account linking, office assignments, permissions and a simulated PIN flag.
- [x] Confirmed a distinct invited Google applicant and reviewer in the private local pilot records. The new sample account matches the approved office, role, rights and subject. Linked-account history retention passed with synthetic data only.
- [x] Verified existing account history and permissions against the protected pre-release backup after a live approved administrator sign-in on 2026-12-18. The invited sample-link check was superseded by this live comparison.
- [x] Deployed the login module to the dedicated VM service after verifying a private backup on 2026-12-18. All 158 account records were byte-identical after deployment. Google links require admin review and PIN removal is independently disabled by default.
- [x] Implemented production account linking, report sessions, link revocation and separately gated per-account PIN retirement. Synthetic VM approval and revocation tests passed.
- [x] Confirmed one approved administrator sign-in and one pending request. Added registration, correction, new account creation and replacement with synthetic VM coverage.
- [ ] Confirm live scoped access with a restricted office account and verify recovery on an installed mobile PWA. Keep PIN retirement disabled until recovery and retained history are verified.

### Phase 1 — Retrofitable Multi-Zone Config & Single Node Process
- [x] Create `config/zones.json` containing Malda Zone hierarchy (`malda` → regions → divisions → CCCs + office codes) and expose via `/config/zones.json` + `/api/config/zones`.
- [x] Refactor `mzo_scope.js` to load hierarchy from `config/zones.json` (with Malda fallback) and expose `getZoneId()`, `getZoneLabel()`, `listZones()`, `zoneOfCode()`, `loadZones()`, `setActiveZone()`.
- [x] Replace hardcoded runtime `"Malda Zone"` labels across `index.html`, `executive_briefing.html`, `meter_utilization.html`, `stock/allotment*.js`, `historical_nsc.html`, `power_map/map.html`, and `theft_assessment.html` using `MzoScope.getZoneLabel()` (CSV row keys in `loss.html` preserved until Phase 2 per-zone CSVs).
- [ ] Modularize `server.js` into `server/routes/*` (`auth`, `admin`, `stock`, `uploads`, `hub`, `news`, `followups`).
- [x] Export `handleApi` in `vm/stock_allotment_vm.js` and mount optional in-process bridge in `server.js` (`MZO_ENABLE_VM_BRIDGE=1`).
- [x] Verified VM service isolation: `mzo-reports.service` (`:3000`) belongs to `Karma-path/Disha` — keep `stock-allotment-vm.service` (`:3817`, `stock-vm.130.210.43.11.sslip.io`) as the single dedicated Option B VM backend for `mzo-reports.vercel.app` (no second Node process added).
- [ ] Migrate remaining Supabase tables (`portal_users`, `activity_logs`, `mzo_power_substations`, `mzo_power_corrections`, `important_unbilled_months`) fully to PocketBase.

### Phase 2 — Unified Per-Zone Gzipped Snapshots & Scoped Merge Engine

- [x] Local Docket upload integration and isolated Google office checks. Direct mode defaults off outside the production VM-login portal.
- [x] 2026-12-18 Docket VM modules installed and live preflight verified. Private rollback archive and daily backup restored in isolation with 104 calls, 32 offices and no unmapped codes. VM login count remained 158. The first full replacement still requires an authoritative export.
- [ ] Verify VM module layout, protected backups, installed PWA recovery and restricted live read access. Confirm Docket replacement coverage and reconcile timer exclusions before completing cutover.
- [x] Build streaming Scoped Merge Engine (`vm/zone_snapshot_engine.js`, tested by `scripts/test_zone_snapshot_engine.js`) mounted in `vm/stock_allotment_vm.js` (`/api/zones-vm/ingest`, `/api/zones-vm/preview`, `/api/zones-vm/manifest`) to map rows via `config/zones.json`, auto-detect scope (multi-zone / zone / division / CCC), and write atomic `/opt/mzo/data/zones/<zone_id>/<dataset>.csv.gz` + `manifest.json` without `.rows.json` duplication.
- [x] Deploy updated `vm/` (`zone_snapshot_engine.js`, `followups_vm.js`, `live_sheets_vm.js`, `activity_logs_vm.js`, `stock_allotment_vm.js`) + `/etc/caddy/sites.d/stock-allotment-vm.caddy` (`/api/zones-vm/*`, `/api/followups-vm/*`, `/api/live-sheets-vm/*`, `/api/logs-vm/*`, `/data-zones/*` static `.csv.gz` with `ETag`, `Cache-Control`, CORS) on Oracle VM `130.210.43.11` and seed 12/12 datasets (including `cmo`) into `/opt/mzo/data/zones/malda/*.csv.gz`. *(Retire old uncompressed `.rows.json` snapshots in Phase 4 after 14-day dual-run.)*
- [x] Wire upload endpoints (`/api/unbilled/publish`, `/api/stock/publish`, `/api/pending-mc/publish-vm`, `/api/cmo/upload`) to `/api/zones-vm/ingest` + deploy 15-min `mzo-zones-sync.timer` on `130.210.43.11` (`--exclude pending_mc,cmo,unbilled` so direct VM uploads are never overwritten).
- [x] Update `mzo_data_hub.js` to check VM Caddy `/data-zones/<zone_id>/manifest.json` + `.csv.gz` first with automatic Google Sheets/Supabase fallback during 14-day dual-run.
- [x] Move direct Google Sheet fetches in active report pages (`dd/dd_visit.html`, `solar.html`) onto DataHub so they use VM `.csv.gz` and work offline.

### Phase 3 — Unified Consumer Follow-Ups & Frontend Consolidation
- [x] Create unified `consumer_followups` collection auto-bootstrap in PocketBase (`vm/followups_vm.js`, mounted in `:3817` under `/api/followups-vm/*`, tested by `scripts/test_followups_vm.js`) + authenticated, zone-scoped `/api/followups` routes in `server.js` + `scripts/migrate_followups_to_vm.js` bulk importer.
- [x] Wire non-blocking dual-write to `/api/followups` in `nsc.html` and `dd/dd_visit.html` (Apps Script preserved during dual-run).
- [x] Export existing follow-ups from Pending NSC (268), Disconnection (21), and DD Visit (0) into `consumer_followups` in Oracle VM PocketBase; verified exact counts; switched `nsc.html`, `disconnection.html`, and `dd/dd_visit.html` reads & writes to `/api/followups` primary (Apps Script kept as silent fallback/mirror during 14-day dual-run).
- [ ] Archive legacy/duplicate HTML files (`1.0`, `1.1`, unused backups) out of active navigation/precache.
- [ ] Standardize active report pages on `data-mzo-ui`, `mzo_scope.js`, `mzo_data_hub.js`, and shared table/CSV download helper.
- [x] Upgrade `upload.html` to show detected Zone/Division/CCC scope preview before publishing.

### Phase 4 — Final Verification & Retirement of Legacy Services
- [ ] Verify 14 days of clean daily operation on Option B (Vercel static shell + Oracle VM backend/data).
- [ ] Confirm resource usage: VM RAM `< 60%`, VM disk `< 50%`, Vercel transfer `< 5 GB/mo`.
- [ ] Retire remaining Google Apps Scripts and Supabase fallback connections.

### Phase 5 — Future Zone 2+ Onboarding (Config-Only)
- [ ] Add Zone 2 hierarchy & office codes to `config/zones.json`.
- [ ] Upload/sync Zone 2 datasets (combined, zone-wise, division-wise, or CCC-wise) via the scoped merge engine.
- [ ] Create Zone 2 users in Admin panel with `zone_id` set; verify strict cross-zone isolation.

---

## 4. Multi-PC Setup & Private Secret Files Checklist

When switching to another PC, **never commit secrets to git**. Instead:

1. **Clone/pull code from GitHub and configure both remotes:**
   ```powershell
   git clone https://github.com/UtilityDD/mzo_report_pwa.git
   cd mzo_report_pwa
   git remote add smartlineman https://github.com/smartlinemanapp/mzo-reports.git
   npm install
   ```
2. **Copy these private git-ignored files manually** (USB / encrypted transfer — **never** via git):
   - `data/stock_vm.env` → copy to `<repo>\data\stock_vm.env`
   - `data/supabase_config.json` → copy to `<repo>\data\supabase_config.json`
   - `%USERPROFILE%\.ssh\roumak-vms` and `roumak-vms.pub` → copy to `%USERPROFILE%\.ssh\` (SSH key for `opc@130.210.43.11`)
   - *(Optional)* `%USERPROFILE%\.ssh\id_rsa` and `id_rsa.pub` if using SSH for GitHub (otherwise HTTPS + Git Credential Manager works out of the box).
3. **Never copy or create `data/users.json`** (plain-text PINs; keep deleted).
4. **Always pull before starting work on any PC:**
   ```powershell
   git pull origin main
   ```
   And push to **both** remotes when done:
   ```powershell
   git push origin main
   git push smartlineman main
   ```

---

## 5. Resume verification before any further cutover

1. Confirm current commits and version, then inspect stock-allotment-vm on port 3817, Caddy, mzo-zones-sync.timer, exclusions for all direct uploads and resource history. Leave port 3000 untouched.
2. Check freshness and counts by dataset and office. Verify follow-up parity by module and zone. Do not reseed, recopy users or rerun imports as routine checks.
3. Restore a fresh private backup in isolation and verify the recovery administrator. Record the production login flag separately from local settings. Do not expose credentials or personal details.
4. Keep dual operation until Phase 4 passes. Preserve each previous working source for rollback and reconcile any writes before switching reads.
