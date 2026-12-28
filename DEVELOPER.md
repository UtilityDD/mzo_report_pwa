# MZO Reports PWA — Developer Guide

Living guide for this repo. **Update this file** whenever you add a portal, change auth/scope, data loading, caching, or deploy paths.

Companion notes (topic-specific): `scripts/README_*.md`, `stock/README_ALLOTMENT.md`.

**Coding agents:** start with [AGENTS.md](AGENTS.md) — the short rules, recipes, and checks. Use this file for detail.

---

## Google sign-in for portal accounts

The production origin is https://mzo-reports.vercel.app. Register this exact JavaScript origin for the Google web client. Keep LOGIN_USE_VM=1, the existing VM bridge settings and a private JWT_SECRET in Vercel. The VM switch is the public web client ID in a private file at MZO_PORTAL_USERS_FILE plus .google-client. The API checks that file for each request. Removing it disables Google sign-in and invalidates Google sessions. GOOGLE_LOGIN_ENABLED=0 also stops it at Vercel. Only use GOOGLE_LOGIN_ENABLED=1 on loopback against a test VM with synthetic users. Never point local sign-in tests at the live VM.

Google Identity Services sends a credential with a one-use five-minute challenge. lib/google_login.js verifies the Google signature, audience, nonce, email and Gmail or Workspace authority. The VM binds the verified subject and email to one account. The registration form submits a name, designation and requested office using a ten-minute VM ticket in an HttpOnly cookie and a matching form ID. It cannot assign privileges. The VM reads office options from config/zones.json. Private pending requests live beside the user file with suffix .google-requests. Include all three files in protected backups. Never bulk-import over links.

In Admin > Users > Google access, independently confirm ownership of the email and choose the matching account. For a new employee, independently choose the approved office to create a Google-only user without extra permissions. Ask for corrections with a note when details are missing, including older email-only requests. The applicant signs in again to see status and resubmit. To recover an account, verify ownership separately and replace the current link using the new pending request. Replacing your own administrator link requires a PIN session. A replacement invalidates the previous Google session on its next protected request. Only an admin can link their own administrator account. Pending and rejected requests have no report session. The next successful Google sign-in uses the existing account and activity history. Revocation takes effect on the next protected request. The admin must set a recovery PIN before revoking a PIN-less link. Existing PINs remain enabled. GOOGLE_ALLOW_PIN_RETIREMENT=1 permits deliberate removal for non-admin accounts after successful Google sign-in. Keep it off until recovery is proven. Never remove the only remaining sign-in method. The pilot below is separate and its approvals have no effect on production.

## Local Google sign-in pilot

Use Node 22 with development dependencies installed. Set MZO_PILOT_CLIENT_ID and MZO_PILOT_EMAIL in the ignored .env.google-pilot file. Run `npm run pilot:google` and open http://localhost:3987 within five minutes of starting a sign-in attempt. Reload to obtain a fresh challenge. The server listens on IPv4 loopback only. Use the localhost hostname registered in Google Cloud.

The pilot verifies a Google ID token against the configured web client and a single-use browser challenge. MZO_PILOT_EMAIL is the pilot reviewer. Optional MZO_PILOT_APPLICANTS is a comma-separated list of additional Google test accounts. Invite them in Google Cloud before testing. Only the configured reviewer can make decisions. Role and permission selections are simulated portal assignments. They do not grant reviewer access.

Sign in as reviewer and choose Sample applicant, then New sample applicant. Submit a request, open Approval pending and choose whether to link the sample or create an account. Review history lets you reopen a sample as the applicant, including after a correction request. A linked sample keeps its activity and has its PIN flag disabled. The pilot has no live PIN or report routes. Sessions expire after 30 minutes or on restart. Requests, decisions and sample profiles persist in the ignored .env.google-pilot-records.json file. Keep that file private and use fictional details. Run `node scripts/test_google_pilot.js` for in-memory regression checks.

## What this app is

Login-gated **PWA** for Malda Zone (WBSEDCL) operational reports. Most screens are standalone HTML pages with inline CSS/JS, not a SPA framework.

- **Local / Vercel:** Express in `server.js` (login/session/admin, tiny `/api/.../meta` JSON, static HTML/JS). Report CSV/JSON bodies are fetched **in the browser** from Google or Supabase Storage (DataHub). Do not add new Vercel dataset proxies.
- **Data:** Google Sheets CSVs (browser → Google via DataHub), uploaded dumps published to Apps Script or Supabase Storage, and Supabase (`mzo_insight` + Power Map tables). Stock dump bytes must not transit Vercel.
- **Client cache:** IndexedDB via `mzo_data_hub.js`; service worker `sw.js`.

```
npm install
npm run dev          # http://localhost:3000
```

**SheetJS and Express.** Keep Express on 4.22.x (`^4.22.3` in `package.json` and in `estimate-generator/`). `xlsx` is the SheetJS Community Edition tarball `vendor/xlsx-0.20.3.tgz` from https://cdn.sheetjs.com (`file:vendor/xlsx-0.20.3.tgz`). `require('xlsx')` stays the same. NSC and stock upload pages load `https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js`. The copy on the public npm registry is still 0.18.5; install the vendored tarball when refreshing dependencies.

Unauthenticated HTML requests redirect to `/login.html` when Express handles them (`npm run dev`). The static middleware lets those pages through to `requireAuth` only while the gate is on. On Vercel, HTML is still a static file, so that redirect does not run in production. `MZO_HTML_AUTH_GATE` defaults off whenever `VERCEL` is set, and `vercel.json` does not send HTML through `server.js`. Set the variable to `1` only after that route exists and login (including any Google sign-in used by an embedded tool) has been tried on a preview. `0` turns the redirect off locally as well. API routes stay on the 401 JSON path either way. Use a real portal user to exercise report pages.

For local UI work without Supabase login, start the server with `MZO_DEV_AUTH_BYPASS=1`. The bypass only accepts loopback requests, creates a non-admin `Local Developer` profile scoped to Malda Region, and is off unless explicitly enabled. It is not a substitute for production authentication; the local app can still read live report sources, and browser-side write actions must not be used.

To expose Pending NSC's optional **Disha synced data folder** source locally, set `MZO_NSC_SYNC_DATA_DIR` to the directory containing `nsc_working.csv` and `nsc_meta.json` before starting the server (for example, `E:\Codes\Disha\data`). The option is hidden when the variable or working CSV is unavailable. It reads only `nsc_working.csv`, filters the rows to Malda Zone, then applies the signed-in user's normal office scope. Leave this variable unset on Vercel.

---

## Layout

| Path | Role |
|------|------|
| `server.js` | Auth cookie, `/api/*`, static hosting |
| `login.html` / `index.html` | Login + home hub |
| `admin_users.html` | Admin panel for portal users, sources, activity, visitors, Power Map, and corrections. Open a section with `?tab=users|sources|activity|visitors|powermap|corrections`. Each user row shows last use within 15 days (`GET /api/admin/logs?days=15`). The user form has **Sheet links** Yes/No for the home-bar table button. Structure editing stays on `admin.html`. |
| `auth.js` | Client session check + logout |
| `mzo_scope.js` | Login office scope (`window.MzoScope`) |
| `mzo_data_hub.js` | Dataset registry + IndexedDB (`window.mzoDataHub`) |
| `sw.js` | PWA cache; bump `CACHE_NAME` on UI/JS changes |
| `puja-newspaper.css` | Durga Puja broadsheet newspaper theme tokens, typography, Kashful badges, and ambient Dhunuchi aura |
| `icons/desktop-bg.webp` | Optimized festive flex banner background for desktop app viewports (`@media (min-width: 768px)`) |
| `lib/` | Shared parsers (NSC, stock, …) |
| `nsc/`, `stock/`, `rem/`, … | Feature folders |
| `data/` | Local JSON/CSV fallbacks |
| `vercel.json` | Static + `/api` → `server.js` |

---

## Auth and office scope

Pages using `auth.js` share `window.mzoSessionReady`. Wait for true before reading the current profile or displaying scoped rows. A successful session check saves the profile before setting the sign-in flag. A 401 or 403 clears both. Temporary HTTP errors and unreadable responses stop loading and offer retry. Offline or rejected network requests can use an existing sign-in flag with a saved profile containing Username. The session watcher in `mzo_errors.js` skips its duplicate check when this promise exists.

**Server:** `requireAuth` in `server.js`. Session cookie `mzo_session` (HMAC, 24h). The login form still posts to Vercel `/api/login`. When `LOGIN_USE_VM=1` and the VM URL/secret are set, Vercel loads portal users from the Oracle VM (`/api/login-vm/users`, same shared-secret bridge as Stock). VM mode is strict: an empty or unreachable VM returns 503 and never falls back to Supabase or a local user file. Admin user create/update/delete and legacy PIN hash upgrades write to the VM only in this mode. Missing settings also fail closed. Confirm existing users with a count-only audit. The copy:login-vm command forces replacement and requires a verified backup and reconciliation. In VM login mode, activity reads and writes use the VM only. User administration rechecks the signed-in administrator against the current VM list. A confirmed missing account fails session refresh. Previously signed sessions can retain their signed profile during a temporary store outage. The VM file is `/opt/mzo/data/portal_users.json` and must stay off git.

`JWT_SECRET` is set on the Smart Lineman Vercel project for the **production** target. Its value was not readable from this workspace, and preview deployments do not get that variable. `server.js` still falls back to the built-in secret when `JWT_SECRET` is missing, and it logs a warning in that case. Do not delete the fallback until preview has the same variable and a login on that preview has been checked. The warning does not print the secret.

Portal login source is controlled by `LOGIN_USE_VM`; `INSIGHT_LIVE` controls other legacy Supabase data paths. Power Map and other reports may still use Supabase. Stock dump + authorized upload use the new project when `STOCK_USE_STORAGE=1` and `INSIGHT_SUPABASE_URL` / `INSIGHT_SUPABASE_KEY` are set. Then DataHub `CACHE_STOCK` uses Storage `csvUrl`; users with **Stock Raw Upload** (or admin) `PUT` the cleaned CSV with a signed URL that **upserts** `stock/snapshot.csv` (bytes do not go through Vercel). The signed path Supabase returns is `/object/upload/sign/...`; prefix it with `/storage/v1` or the browser PUT 404s. If a publish still posts CSV to `/api/stock/publish`, the server also overwrites that Storage object so the dashboard date cannot lag the upload meta. Copy from `scripts/supabase_config.example.json` into gitignored `data/supabase_config.json` only for features that still need Supabase. Never put the service_role key in HTML or git.

Companion: `scripts/README_STOCK_SUPABASE.md`.

**PINs:** stored as `scrypt$` hashes. A still-plain PIN is accepted once at login and then replaced with the hash in the configured user store. Admin-only `GET /api/admin/users` omits `PIN` values and returns `pin_status` per account plus aggregate `pinHealth` counts (`hashed`, `legacy_plaintext`, `blank`, `unrecognized`). Blank and unrecognized entries need admin review/reset; a user’s failed login shows Google sign-in if available or asks them to contact an admin. `GET /api/users-csv` omits `PIN` and any password-like column unless the signed-in role is `admin` (admins still receive the full CSV). Peak Load (`dtr/load.html`, `dtr/load1.0.html`) and simplified NSC (`nsc/nsc_simplified.html`) do not download that CSV. They `POST /api/auth/pin-grant` with the entered PIN and receive that one user's grants (`dtr-autho`, `nsc-autho`, and the other profile fields) with the PIN removed. The route needs the same portal session as other `/api` calls, uses `verifyPin` so a hashed PIN still matches, and returns 429 after 8 failures in 15 minutes. A blank PIN on user update keeps the current one. Remember me stores `mzo_saved_username` only and deletes `mzo_saved_pin`. `/server.js` and `/data/` are not served. Do not put the service role key in HTML.

**Client profile:** `localStorage.mzo_user_profile` (PIN stripped). Scope fields: `role`, `zone_code`, `region_code`, `division_code`, `ccc_code`, plus module flags (`nsc-autho`, `nsc-upload-autho`, `defective-upload-autho`, `stock-upload-autho`, `si-autho`, `sheets-autho`, …). The home bar reads this profile. After an admin changes a flag, the user must sign in again so the stored profile refreshes.

**Sheet links (home-bar table button):** `#uploadListBtn` on `index.html` opens `sheet_links.html` like any other report (`openPage`). Home and back stay on the report viewer (back arrow and title). The page does not add its own home button or a second title. Hidden unless the user is `admin` or `sheets-autho` is `list`, `edit`, `y`, or `all`. The page is a numbered table of Google Sheet links only (not Supabase, JSON, Script, or RSS). Each row opens the spreadsheet and copies that Google link. When the file id is known, the link is `https://docs.google.com/spreadsheets/d/{id}/edit?gid={gid}#gid={gid}`. A published-only sheet stays on its published page. **Updated** is filled when a date is already known: DataHub `mzo_hub_ver_*` (`m:` Last-Modified or an ISO time), `/api/hub/versions`, NSC/Withheld meta, defective upload meta, or stock meta. Disconnection Tracker uses the same date as that page’s header: the latest `PAID/DISCON DATE`, shown as `dd/mm/yyyy`. Docket Calls uses the same day as “Upto docket at”: the latest `doc_crn_dt`, shown as `dd/mm/yyyy`. CMO Grievances uses the same “Report as on” value as that page’s header (`Report Date`). Collection Report uses the end of the header period, the latest payment date. Stock Metadata uses the stock page header date, “Stock of Major Materials (dd/mm/yyyy)”, from the stock report date. CAPEX Details uses the same “Report updated on” date as that page’s header: the latest `Reporting Date`. Pending Master Card uses the same “As on” date: the latest `Report Date`. O&M Advance uses the same “Report updated on” date as that page’s header: the latest `Creation Date`. Bharat Net uses cell **N2** (`UPADTE DATE` / `UPDATE DATE`, `dd.mm.yyyy` in the sheet), shown as `dd/mm/yyyy` — the same label as that page’s header “As on”. Loss Report uses cell **J2** (`Update On`, `dd.mm.yyyy` in Sheet1), shown as `dd/mm/yyyy` — the same label as that page’s header “As on”. Feeder Outage uses the latest `REPORT MONTH` (`YYYYMM`), shown as the last day of that month. JJM Connections shows **As updated by RMs** instead of a date. Every other Updated cell uses `dd/mm/yyyy`. Otherwise the cell stays an em dash. Stock and Power Map are omitted while their source is not a Google Sheet. Vendor Map, PMSGY Data 0, 1, and 2, Loss Targets, Manpower, and Highway Crossings are left off this list. NSC and Withheld use fixed edit URLs when `/api/nsc/meta` is slow. Admin → user form → **Sheet links** = Yes stores `list` (the button only). **Sheets** = Manage stores `edit`, which also shows the button and can manage Important Sheets. `''` shows neither the button nor manage. NSC upload and other report grants do not show the button. Column is existing `mzo_insight.portal_users.sheets_autho` (`scripts/alter_portal_users_sheets_auth.sql`). `canManageImportantSheets` still treats only `edit` / `y` / `all` (and admin) as manage. Network-first: `/sheet_links.html`.

**`window.MzoScope`** (client-only; do not slice large CSVs on Vercel):

- Admin or empty jurisdiction → **unscoped** (all offices).
- Grain: **CCC > division > region**.
- `filterRows(rows)` after parse; `lockFilters()` after filling Region/Division/CCC `<select>`s.
- Banner: “Showing {label} — set by admin”.
- **Do not** add per-page “Office Prefs”. Scope comes from login only.

Canonical names in `mzo_scope.js` `HIERARCHY`:

- Regions: **Malda**, **Raiganj**, **Balurghat**
- Divisions: Malda, Chanchal, Gazole, Raiganj, Islampur, Balurghat, Buniadpur. Treat **Div** / **Div.** / **Division** as the same office; UI shows the name without that suffix.

Office codes match `/66[123]\d{4}/` (e.g. `6611108`, `C36611108`). If a dataset’s office columns are missing from `REGION_KEYS` / `DIV_KEYS` / `CCC_KEYS` / `CODE_KEYS`, extend those lists — do not invent a second matcher.

**Locked dropdowns:** when a filter is locked, show the **office name only** (no leftover “All Regions / All Divisions / All CCCs”). Do not cascade-filter empty lists from a mismatched region value. WRIDD (`wridd.html`) is the reference for this.

---

## DataHub

### Direct Docket exports

The verified production portal with VM login enables direct uploads by default. DOCKET_DIRECT_ENABLED=0 overrides this. Other environments default off. The VM compares the first export against the current compressed snapshot and later exports against the private version. Confirm the exact omitted occupied offices before publication. The private directory retains the legacy CSV and the previous direct version. The mzo-docket-backup timer rotates seven daily archives, including trends. Before the first export, leave scheduled sync running. Once direct data exists, VM ingest skips Docket automatically.

Drop Docket files into the shared Upload Center. The queue checks fresh metadata, validates the file and previews affected offices. Only an explicit publish action sends the replacement. The Docket report has no upload controls.

Deploy vm/docket_vm.js, vm/stock_allotment_vm.js, vm/portal_login_vm.js and vm/nsc_snapshots_vm.js together. The VM also requires ../lib/mzo_docket_upload.js and ../config/zones.json relative to its module directory. Verify the dedicated service can write the private docket-private directory beside the zones directory and the existing trends directory. Include both in private backups. Confirm the bridge origin serves OPTIONS and GET for /api/zones-vm/docket/read. Leave DOCKET_DIRECT_ENABLED unset until those checks pass and LOGIN_USE_VM=1 is configured.

Set DOCKET_DIRECT_ENABLED=1 at the portal to allow admins and users with docket-upload-autho=Y to preview and publish. Use the shared file queue. The first export must cover the zone. Verify file coverage before publication because omitted offices within the replacement scope lose their previous open calls. The VM checks the expected version and retains other offices. Confirm direct read and snapshot counts, then exclude docket from the Sheet timer. DataHub receives a short-lived single-use ticket from /api/docket/meta and reads the scoped CSV from the VM. The legacy source remains in use before the first export. Disabling the switch returns reads to that source, which may be stale. Reconcile versions and restore the timer before rollback. Never use live uploads for QA.


**Do not send report data through Vercel.** Register the **Google published CSV** (or other origin URL) in `DATASETS`. The browser fetches it; IndexedDB holds the body. Login/session/admin and tiny `/api/.../meta` JSON are the only Vercel APIs involved in data loading. Do not add `/api/.../dataset` proxies that GET a sheet and return CSV. `originHeavy` dumps (NSC, Withheld, Stock) still have a dataset URL as a last-resort fallback — homepage Sync uses `skipVercelBody` and prefers origin `csvUrl` from meta so dump bytes do not transit Vercel.

Datasets are registered in `mzo_data_hub.js` `DATASETS`. IndexedDB holds the CSV/JSON body. `localStorage` key `mzo_hub_ver_<CACHE_KEY>` holds the version.

```js
await window.mzoDataHub.waitForDataset('CACHE_NSC_v5');
const csv = await window.mzoDataHub.get('CACHE_NSC_v5');
```

**Versioned load (required):** `get()` / `waitForDataset` revalidate with a cheap check — `GET /api/hub/versions` during home Sync, then `/api/.../meta` when `versionUrl` is set, otherwise HEAD / Range probe (`Content-Length`, ETag). If the stored version matches and IndexedDB already has a body, **do not download the CSV**. If the version cannot be read cheaply: **lazy** dumps keep the cache; **clerk sheets** (Loss, Collection, …) re-download on header Sync or a new calendar day. Loss page uses `waitForDataset(..., { forceCheck: true })` so a same-day sheet paste (e.g. August) replaces the July cache. PM Surya Ghar and Pending Master Card are `lazySync` and pass `forceCheck` on page open so a sheet edit still downloads when Google provides no cheap version; homepage Sync keeps `skipVercelBody` and does not pull those bodies. Pages should `_peek` (or `peekThenRevalidate`) and paint first, then `waitForDataset` in the background. Replacing a raw dump also deletes its parsed companion (`CACHE_NSC_PARSED_v7`, `CACHE_WITHHELD_PARSED_v4`, `CACHE_PENDING_MC_PARSED`, `CACHE_METER_PARSED_v1`).

Version strings are prefixed: `v:` API meta, `e:` ETag, `m:` Last-Modified, `l:` Content-Length, `f:` body fingerprint. Ignore `Content-Length: 0` / `l:0` (Google published CSVs often send that on HEAD) and fall through to a Range probe or a full GET; after download store a fingerprint instead of `l:0`. `refresh(key)` clears the stored version and forces a download (use after an upload).

The body fingerprint is a **full checksum**, not a sample. It is `f:n<chars>|r<rows>|s<sha256>` from `crypto.subtle.digest('SHA-256')` over the whole text (UTF-8). A phone without SubtleCrypto uses a checksum of every character (`|c`). A same-length edit, such as a status cell, changes the checksum. Two `f:` versions match only when that checksum matches. A length probe (`l:`, or `m:` Last-Modified plus length) may still match a stored fingerprint of that size, so an unchanged Content-Length does not download the sheet again. Old sampled fingerprints (`|h`, about every 246th character) are rewritten from the bytes already in IndexedDB. That rewrite does not download and does not count as an update, so existing caches are not forced through a reload loop.

**Office-hours auto sync** (in `mzo_data_hub.js`, every page that loads it): while the tab is visible and online, from **09:00 through 19:59 IST**, poll `GET /api/hub/versions` about every **12 minutes** (jitter keeps it inside 10–15). Then refresh the datasets that page loaded with `waitForDataset` or `get`, including `lazySync` ones such as Pending Master Card. Datasets with a `versionUrl` (NSC, stock, disconnection, and the other meta feeds) skip the download when `/api/hub/versions` or that meta version matches. A loaded sheet with no version API is downloaded and checksummed even if the catalog only has a display date. A bare Content-Length does not count as a match for those. One dataset at a time. A `_peek` (home row dates, the loss chart) only follows a catalog version change and does not full-download a lazy sheet. Hidden, offline, and the home **Sync** button pause the poll (`beginManualSync` / `endManualSync`); there is no parallel storm and no new store. A small **Updated hh:mm** pill (IST, 24-hour) sits at the bottom center. If a loaded dataset body changed, that report reloads once. The home shell does not reload while a report iframe is open, and a text field that already has text is left alone until the next check. The time is kept in `localStorage` key `mzo_autosync_at`.

**Sync Data** (home header refresh) is a version check, not a wipe and not a blind re-download:

- Daily/auto (first visit of the day): `forceCheck` on every non-`lazySync` dataset, including NSC / stock / withheld. Download only if the cheap version differs.
- Manual Sync: version-check `lazySync` dumps (meter, CAPEX, disconnection, defective, PMSGY, safety) without downloading the body unless the version changed.
- Home checks count updated, verified current, saved copy and unavailable separately. Large reports left for page open are deferred. A failed refresh keeps the previous copy and the last successful timestamp. `mzo_sync_pending` requests another check on return. The warning on Sync reopens details and retries only affected keys from the same day's completed run.
- Open a report from IndexedDB immediately if a body exists; do not wait on home Sync.
- Do not skip a dataset because `syncStatus === 'done'` when `forceCheck` is set.

| Flag | Meaning |
|------|---------|
| `originHeavy` | Prefer origin `csvUrl` from `/api/.../meta` (NSC, Withheld, Stock). Included in Sync for version checks. Dump bodies are never downloaded through Vercel. Stock `csvUrl` is Google until `STOCK_USE_STORAGE` is on, then Supabase Storage. |
| `lazySync` | Skip daily homepage sync. Manual Sync cheap-checks only (no multi-MB GET). Version-check on page open. A page `forceCheck` still downloads when that check cannot see a version (PM Surya Ghar, Pending Master Card). |
| `versionUrl` / `versionField` | JSON meta for version (Withheld uses `withheldVersion`) |

Do **not** `fetch()` or `Papa.parse(url, { download: true })` a Google Sheet from a page if a DataHub key exists. Register the URL in `DATASETS`, then `waitForDataset` + `get`. On the home hub, set `data-dataset="CACHE_…"`.

Hub keys in use: `CACHE_NSC_v5`, `CACHE_WITHHELD_v4`, `CACHE_STOCK`, `CACHE_POWER_MAP`, `CACHE_SOLAR`, `CACHE_JJM`, `CACHE_WRIDD`, `CACHE_BHARATNET`, `CACHE_METER_*`, `CACHE_DEFECTIVE`, `CACHE_DEFECTIVE_DETAILS`, plus collection/loss/weekly/docket/REM/capex/etc. in `DATASETS`. `window.MZO_DATASETS` is that same list. Admin → Sources classifies each report as Sheet, Supabase, JSON, Script, or RSS. Sheet rows have a small open control and a copy control for the spreadsheet link only. Stock’s label follows `/api/stock/meta` `source` (Supabase Storage vs Google Sheet).

Bump the **cache key** (`CACHE_FOO_v2`) if the stored row shape changes. Large dumps stay out of git (see `.gitignore` / `.vercelignore`).

---

## Service worker

`CACHE_NAME` in `sw.js` is currently `mzo-reports-cache-v320` (`version.json` **2.70.5**). Read `sw.js` and `version.json` for the live values; this line can go stale. **Increment both together** whenever HTML/CSS/JS that users already cached must update. `scripts/check_cache_version.js` fails a pull request when `sw.js` or `version.json` changes and those two cache strings differ, or when one value changes without the other. Do not bump only one of them. Precache URLs live in `PRECACHE_ASSETS`. `scripts/check_precache.js` fails if any path is missing from the repo or would not be served by a `@vercel/static` build in `vercel.json` (root `./` is `index.html`). Root `desktop-bg.webp`, `grid-action-light.webp`, and `grid-twilight-dark.webp` are not in the static builds (the copies under `icons/` are) and were 404s that failed `cache.addAll`. Install still caches each shell file on its own and activates if one URL is missing.

`version.json` `message` is the note in the update prompt. The prompt says **New version available** with a **Reload** button. It shows only in the top window, so a report inside the home frame does not open a second notice. `mzo_app_update.js` fetches that file network-first. **Reload** stores the version and loads the new shell. `force_update: true` keeps the prompt up until Reload (no timed or silent reload). `force_update: false` also offers **Later** for the rest of that tab session. Do not add an install-app modal. The prompt is separate from dump `REPORT_AS_ON`. Do not intercept `*.supabase.co` in `sw.js` (same as Google Sheet CSVs). Network-first already includes `/index.html`, `/sheet_links.html`, `/sheet_open.html`, `/admin_users.html`, `/stock/upload.html`, `/mzo_data_hub.js`, `/mzo_present.js`, `/offline.html`, and `/version.json`. A network-first page is saved on a successful load (query string ignored). Offline navigation uses that saved page. `offline.html` is only for a page that was never saved. It says the user is offline and lists DataHub copies already in IndexedDB (`MZODashboardData`, store `datasets`), with the saved version from `mzo_hub_ver_*` and a link when that report page is in the Cache Storage. `/api/` stays a JSON 503 and is not cached.

`node scripts/smoke_pages.js` starts `server.js` with a fake `JWT_SECRET`, `MZO_TEST=1`, and `MZO_HTML_AUTH_GATE=0` (HTML is not redirected, same as Vercel). It checks `login.html`, `index.html`, `nsc.html`, `pending_mc.html`, `loss.html`, `disconnection.html`, `advance.html`, and `offline.html` return 200 and that their inline and local scripts parse. Unauthenticated `GET /api/executive/briefing` stays 401. No live Supabase keys.

**Presentation zoom:** the service worker inserts `/mzo_present.js` into HTML responses (right after `<head>`). `index.html` already includes that script, so the worker must not insert a second copy. Skip login, offline, `/power_map/`, `/sld/`, and `/accident/map.html`. Cache the original HTML, and inject only on the response sent to the page. If the page already has a full-window scroller (the home hub `.page`, nearly the whole viewport and not a side panel or dialog), zoom the content inside it so `html` does not grow a second scrollbar. Other reports, including NSC, zoom the page itself. A report open in the home iframe zooms inside that frame only.

Add new/changed report URLs to `isNetworkFirstPath()` so an online load still refreshes the page (`/version.json`, `/mzo_app_update.js`). Offline keeps the last saved copy. After activate, the SW posts `MZO_APP_UPDATED`. NSC still paints from IndexedDB first, then `waitForDataset`; if the dump version changed it **reloads** (do not only `console.log`). PM Surya Ghar and Pending Master Card do the same when the sheet body changes.

---

## Git remotes and production

Two GitHub remotes, **one** production URL. Keep both GitHub copies on the same `main` commit. Do not deploy to the old Dipankar project.

| Remote | URL | Role |
|--------|-----|------|
| `origin` | https://github.com/UtilityDD/mzo_report_pwa.git | Mirror / backup |
| `smartlineman` | https://github.com/smartlinemanapp/mzo-reports.git | Source for Vercel (Git connected) |

On a new machine:

```
git remote add origin https://github.com/UtilityDD/mzo_report_pwa.git
git remote add smartlineman https://github.com/smartlinemanapp/mzo-reports.git
```

**Production (users and PWA):** https://mzo-reports.vercel.app  
Vercel project: [smart-linemans-projects/mzo-reports](https://vercel.com/smart-linemans-projects/mzo-reports). Unique hostnames such as `mzo-reports-xxxx.vercel.app` are the same deployment — do not share them and do not delete that deployment.

**Retired:** https://mzo-report-pwa.vercel.app (Dipankar / `mzo-report-pwa`). Do **not** auto-redirect that host and do **not** allow login there. `mzo_origin_redirect.js` (login, home, and via `auth.js` on report pages) freezes the page with the new URL, a **Copy** button, and steps to open https://mzo-reports.vercel.app/login.html in Chrome/Safari and tap **Install app**. The new origin uses a **gold MZO icon** (`icons/icon-*-v2.png` + `manifest.json`); the retired host keeps the navy icon (`manifest-legacy.json`, chosen by `mzo_pwa_icons.js`) so both can sit on a home screen. The freeze is a no-op on the new origin. Do not add a `vercel.json` catch-all redirect. After changing the freeze, deploy **once** to the old project (`npx vercel --prod --yes --scope dipankar-das-projects-1592747b`) if it is not Git-connected. Then leave that project idle.

---

## Deploy

There is no webpack/vite build. Local run is `npm run dev`. Production is **only** https://mzo-reports.vercel.app

Pull requests run `.github/workflows/pr-checks.yml`: `node --check` plus a small lint (`scripts/pr_js_check.js`) on `server.js`, `lib/`, and `api/`, then `npm test` (`scripts/test_phase1_security.js`). The scheduled data-refresh workflows are unchanged.

1. Leave one-off `scripts/analyze_*` / `scripts/patch_*` and dataset dumps untracked. Do not commit `.env`, `consumer/*.csv`, or root CSVs such as `bharatnet.csv`.
2. Bump `CACHE_NAME` in `sw.js` and `version` + `cache` + `message` in `version.json` together when users must receive HTML/JS changes. The pull-request check fails if those two cache strings diverge.
3. Commit product files, then push **both** remotes so GitHub stays in sync:
   ```
   git push origin main
   git push smartlineman main
   ```
4. Vercel builds from the **smartlineman** GitHub repo. After the `smartlineman` push, confirm the change on https://mzo-reports.vercel.app (login-gated pages need a real portal user). A unique `mzo-reports-….vercel.app` URL is not the public link.
5. Manual CLI only if the Git deploy did not run, and only while logged into the **Smart Lineman** Vercel team: `npx vercel --prod --yes --scope smart-linemans-projects`. `npx vercel --prod --yes` without that scope can hit the wrong account or return Not authorized. Env vars (`JWT_SECRET`, `SUPABASE_URL`, `SUPABASE_KEY`, `INSIGHT_SUPABASE_URL`, `INSIGHT_SUPABASE_KEY` / `SUPABASE_SERVICE_ROLE_KEY`, `STOCK_USE_STORAGE`, sheet `/exec` URLs) live on the Smart Lineman project; the retired Dipankar project had none (code fallbacks in `server.js`). Stock Storage is already on (`STOCK_USE_STORAGE` plus the insight URL and service key). Do not set `INSIGHT_LIVE` until `npm run copy:insight` has copied `portal_users` and login should move to the new project.

**Response headers:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN`, and `Content-Security-Policy: frame-ancestors 'self'` (same-origin iframes such as the home report frame stay allowed). `vercel.json` adds those headers on every path and continues routing; `server.js` sets them again for the Express process. Do not add `script-src` or `connect-src` until each page is checked: login and reports load Google Fonts, Font Awesome and Chart.js from public CDNs, Google Sheets and Supabase from the browser, and map tiles. A full CSP is intentionally not set.

---

---

## UI Themes & Durga Puja Broadsheet Theme

The portal supports a 3-state theme toggle: **Puja** (default: `body.puja-theme`) ⇄ **Dark** (`body.dark-theme`) ⇄ **Light** (`body.light-theme`).

- **Puja Broadsheet Theme (`puja-newspaper.css`):**
  - Vintage newsprint background texture, authentic Bengali cultural paper-cut collage art for Maa Durga (`.puja-devi-cutting`) and Kashful plumes (`.puja-kashful-cutting`) on desktop & mobile mastheads and report category card badges (`.card-kashful-accent`).
  - Subtle, non-cluttered ambient Dhunuchi smoke aura animation (`pujaSmokeAura`).
  - Card expansion stability: expanded report sub-options retain authentic broadsheet card background and borders without dark navy clipping.
- **Desktop Festive Frame Background:**
  - High-performance WebP background (`icons/desktop-bg.webp`, ~45.7 KB) enabled on desktop viewports via `@media (min-width: 768px)` with `background-size: cover; background-attachment: fixed;`.
  - Mobile viewports retain the clean broadsheet paper grain to avoid portrait distortion.
- **Search Dropdown Suppression:**
  - Universal `[hidden]` and `.search-results-dropdown[hidden]`, `:empty` rules enforce `display: none !important; border: none !important;` so no empty bordered capsule appears below the search input when idle.

---

## Errors

Short screens, one or two actions, no explanation. Titles: **Page not found**, **Session expired**, **No access**, **Something went wrong**, **Offline**.

| Case | What the user sees |
|------|--------------------|
| Unknown page or asset | `404.html` (Express `sendFile`, and on Vercel a filesystem miss serves it with status 404). This is not a redirect. |
| `/api` 400 / 401 / 403 / 404 / 429 / 500 | JSON `{ status, message, code }`. Unknown `/api` paths are 404. A known `/api` path without a session stays 401. The error middleware never sends a stack. |
| 401 or an expired `mzo_session` | `mzo_errors.js` shows **Session expired** and **Login** goes to `/login.html?next=<path>`. `next` is a same-origin path only. Login opens that path. The background `GET /api/hub/versions` poll does not cover the report. |
| 403 / no role | `MzoErrors.showNoAccess()` or `403.html`. **Home** only. Call it when a role check fails. |
| 5xx, timeout, or a failed fetch | Inline card, **Retry**. Cached DataHub rows stay on the page, with the saved date when there is one. GET fetches time out (25s unless the caller sets its own). |
| Sheet CSV is HTML, empty, or the request fails | DataHub does not store it and does not replace a good IndexedDB copy. The same card offers **Retry**. |
| Navigation while offline | Existing `offline.html` when that URL was never saved. |
| Uncaught error or rejection | Dismissible bar, **Reload**. Rate-limited. `console.error` only. |
| Service worker install fails | The current page stays up. Install does not reload in a loop. |
| HTML route throws | Express serves `500.html` (**Retry**, **Home**). A Vercel function crash before a response is still the platform error; the static page covers errors this process catches. |

`mzo_errors.js` is the first script in each page `<head>`. The service worker inserts it when a saved page does not have it yet. `404.html`, `500.html`, `403.html`, and `mzo_errors.js` are in `PRECACHE_ASSETS` and `isNetworkFirstPath`. This shipped as `mzo-reports-cache-v317` / **2.70.2**.

## Adding a report page

1. Create `feature.html` (or `feature/index.html`). Register it on the home hub in `index.html` with `data-dataset="CACHE_…"` when it uses DataHub.
2. Include `mzo_data_hub.js` and `mzo_scope.js?v=N` (bump `N` when `mzo_scope.js` changes).
3. Add the **Google** (or other origin) URL to `DATASETS` in `mzo_data_hub.js`. Load with `waitForDataset` then `get` — never a raw sheet `fetch` if a hub key exists, and never an `/api/.../dataset` body proxy.
4. After load: `raw = MzoScope.filterRows(raw)` then populate filters; if selects are locked, fill from scoped unique values / `getScope()`, then `lockFilters()`.
5. Add the path to `sw.js` `isNetworkFirstPath` and bump `CACHE_NAME`.
6. If the folder is new, add it to `vercel.json` `builds`.
7. **Mobile:** do not stick a stacked filter block. Keep a **single ~42–48px** sticky bar; put search/filters behind a toggle overlay (`meter_utilization.html` is the pattern). Date strips should stay one scrolling row, not a column of cards.
8. Verify on a **phone width** (and ~900px tablet). Login-gated pages cannot be checked with anonymous `curl` of the HTML.

---

## UI conventions

- **Report theme (overhaul, from v2.71):** report pages load `/mzo_theme.js` + `/mzo_ui.css?v=2` and follow the home Dark/Light toggle (localStorage `theme`, dark default; Bootstrap 5.3 colour mode is set too). Done: Pending NSC, Disconnection, Losses, Pending MC. Each page maps its own colour variables to `--mzo-*` tokens under `html[data-mzo-theme]`. A **brief strip** (`MzoStanding.renderBrief`) under the header shows the office's rank and "Needs action" buttons that apply the page's own filters: NSC = applications over 1 year / 6 months / 1 month + Top 10 most delayed (the Top 10 no longer opens by itself); Disconnection = no action with dues over ₹5k / ₹3k; Losses = CCCs above their AT&C target (latest month, from the target sheet). Losses also fills the division list for region logins (it stayed "All" before) and titles itself with the login's office.
- **Opt-in switch:** any other page joins the theme with `<html data-mzo-ui>` (`mzo_errors.js` loads `mzo_theme.js`, which links `mzo_ui.css` last in `<head>`). `mzo_ui.css` maps Bootstrap 5.3 (`data-bs-theme`), neutral Tailwind classes and the scope banner; each page adds one fix-up block mapping its own colours to `--mzo-*` tokens. Self-opening popups (Withheld "Attention", Defective "Best Practice") now show at most once a day.
- **Defective Meter scope:** the summary and details files also contain other zones' offices (34xxxxx). The page keeps 66xxxxx offices, then `MzoScope.filterRows`, and locks its own region/division/CCC selects to the login (its select ids are page-specific).

- Prefer existing page look (Outfit/Inter, cards, KPI grids). Do not introduce a new CSS framework on one page.
- Sticky chrome must stay thin on mobile; overlays must not grow the sticky box (`position: absolute` / `fixed`, not in-flow). Pending NSC (`nsc.html`) keeps the 42px header and opens search and filters from the sliders button on a phone. Desktop still shows that filter block in the page. Meter Utilization (`meter_utilization.html`) uses that same bar, the same compact colored KPI cards, a single scrolling date row, and the same tight table padding. REM OSD > ₹5000 (`remosd5000.html`) and REM Defaulters (`rem/defaulters.html`) use the Disconnection Tracker chrome: navy header, light page, left-accent KPI cards, and a phone filter overlay.
- Clicking a status KPI (e.g. Disconnection Tracker Fully paid / Disconnected) must filter **charts and table only**. Other KPI totals stay on the broader filter set (office, class, search, breadcrumb) and must not shrink each other. Each status card shows the count with its percent of the total on the same line (`5,182 · 26%`), and the amount on the line below (paid for fully and partly paid, outstanding for disconnected and no action). **Follow-ups** is consumers with a follow-up in the last 7 days, shown the same way (`1 · <0.1%`). It opens the Follow-ups tab and does not filter the other KPIs. The Follow-ups tab is a table in the same style as the consumer table. A row shows the consumer only and opens a follow-up modal with that consumer’s notes, latest first. Each note shows the author and the date in small secondary text. Only an admin (`mzo_user_profile.role` is `admin`) sees the delete control on Disconnection Tracker and Pending NSC follow-ups. The Pending NSC Follow-ups board uses the Consumer tab's **Class** and **Delay** columns (phones show Appl. No., Class, Name with the latest note, Delay) and always opens sorted by Delay, longest first (`nscResetFollowupSort` runs each time the tab opens); the follow-up count sits in the note's small print.
- `home-button.js` injects a floating Home control — do not duplicate a second home bar in the header. The home hub’s back arrow floats at the bottom-left of a report, over the page. The report frame fills the screen; the shell does not reserve a solid band under it. On load, the frame adds about 88px of padding at the bottom of the page so the last line can scroll clear of the button.
- **Presentation zoom** (`mzo_present.js`): desktop only (width ≥ 900px), fixed bottom-right. Steps are 100 / 125 / 150 / 175, stored in `localStorage` key `mzo_present_zoom`. `+` / `-` step the size and `0` resets, when focus is not in a field. Do not add a second zoom control on report pages. Zoom stays inside the page’s existing scroller so the window does not gain a second vertical scrollbar. Power Map, SLD, and the accident map keep their own pan/zoom. Phones stay at 100% and the control stays hidden.
- When a dashboard mixes **counts-only** KPIs and **named-row** KPIs, split them into two labeled bands (Count vs Names). Use one card style. Count-only rows must not open a names modal. Defective Meter is the reference.
- Home hub (`index.html`): top action bar (`.action-btn-container`) features **Puja Report** (`btn-puja`) styled in a rich celebratory ruby burgundy theme with an animated Diya Cropped SVG icon (`icons/diya-cropped.svg`), alongside **Docket Calls** (`btn-docket`). The Executive Summary button (`btn-summary`, `summary.html`) is hidden at the top (commented out in `index.html`) and can be restored anytime by uncommenting `.btn-summary`.
- **Puja Reports Hub (`puja.html`)**: Opens on clicking the top **Puja Report** button. Features a minimal header (app provides floating back button) and an ultra-compact report selector row grid for *Format-I* (2025 / 2026), *Format-II* (2025 / 2026), and *Hourly Load* (2025 / 2026). Defaults to *Format-I 2026* on open, loading the sheet directly in an embedded viewer toolbar.
- Each report row on the home hub is one full-width row (icon, name, a quiet update date when Sheet links has one, chevron) inside its group. The date uses the same sources as Sheet links (`mzo_hub_ver_*`, `/api/hub/versions`, NSC / defective / stock meta, and a cached report date when that page’s header date is the one shown). The home row shows that date as **dd/mm** with no year. Today is light green; every other date stays the normal muted color. `#todayChanges` lists those same today-dated rows (label and date) above the report groups. It reads the dates already painted from DataHub versions and meta. It stays hidden when none of those dates are today. There is no extra store. JJM shows **by RMs**. Rows with no known date stay blank. Do not put several reports on one row. **Often used** (`#favoritesCard`, class `always-open`) sits above New Service Connection and stays expanded on mobile. It lists the signed-in user’s own pages from `GET /api/me/visits` (page visits in the last 15 days, most opened first, up to 8). There is no star and no pin list. Do not collapse `always-open` groups in `initCollapsibleCards`. Health Check-up is not on the home hub (`health_checkup.html` was a 404). Division advance opens `advance_division.html` (see Division advance below). Substation Trends does not link to a missing item-stats page. There is no admin icon in the home bar. Admins open **Administration** on the home hub: Users, Sources, Activity, Visitors, Power Map, and Corrections (`admin_users.html?tab=`) plus Structure (`admin.html`). The header **Sheet links** button (`#uploadListBtn`, table icon) is the only sheet-list entry. Do not put a sheet icon on each report tile. Authorization is Admin → **Sheet links**, not NSC upload or other report grants. See **Sheet links** under Auth.

---

## Upload Center

The portal admin role includes all enabled uploads, sync and stock actions
without per-user grants. Keep service switches and zone validation in place.
When Docket is disabled, changing an account permission cannot activate it.

`upload.html` (home bar cloud button, shown to admins and users with an NSC, Stock, Defective, Pending MC, or CAPEX upload flag) takes CSV / Excel files or a connected folder (desktop Chrome / Edge, via `showDirectoryPicker`; other desktop browsers pick a folder each time). `lib/mzo_upload_detect.js` finds the header row, identifies the report, and checks that the report's uploader can read the file (same sheet choice and header on row 1 by default; Defective is converted to CSV from its header row). CMO Grievances is admin-only and accepts its original workbook with the CMO header row anywhere in the first 25 rows. Docket, Pending MC, CAPEX and Unbilled publish in the queue. For other reports, `mzo_upload_handoff.js` stores the file in IndexedDB and opens the uploader with `?handoff=1`; the uploader fills its own input and the user taps its own Upload / Publish button. Handoffs expire after 30 minutes. Steps to add a report are in [AGENTS.md](AGENTS.md) §4c. Tests: `node scripts/test_upload_detect.js` (part of `npm test`).

**Advance to Vendor (CAPEX):** `capex_all.html` (and the CAPEX KPI on `summary.html` and home standing) reads DataHub `CACHE_CAPEX`, whose VM dataset slug is `capex`. Users with admin role or `capex-upload-autho` upload the raw Oracle CAPEX `.xlsx` in the Upload Center. `lib/mzo_capex_upload.js` reads the single pipe-delimited column, skips page headers and separators, drops whole repeated report runs (the current file repeats the first 41,759-row run once), keeps exact duplicate rows inside one unique run, strips leading zeros on Network, Vendor, Material Code and Issued Document, and outputs the 13 columns the pages read. `POST /api/capex/publish-vm` adds a `Zone` column and replaces that zone's `capex` dataset on the VM (`/api/capex/meta` reports access and the VM version/date). The old Google Sheet URL was removed from DataHub, `summary.html`, `lib/mzo_metadata_sync.gs` and the old `capex_all.yml` workflow. Vendor Map (`CACHE_VENDORS` → VM `vendors`) and Cost Center Map (`CACHE_COSTCENTER` → VM `costcenter`, converted from CSV to the array shape pages read) are fixed lookups on the VM; seed or refresh them with `node scripts/seed_capex_maps_vm.js` (reads `data/vendors_snapshot.csv` and `costcenter.json`). Daily CAPEX trend snapshots in `vm/nsc_snapshots_vm.js` map `Cost Centre` through that JSON (`Cost Cen_Code`, `Unit Name`, `Division Name`). The writer looks for `costcenter.json` beside the module root, then `/opt/mzo/data/snapshots/costcenter.json`, then `data/costcenter.json`. Deploy the updated `vm/portal_login_vm.js` with the other VM modules so the new `capex_upload_autho` field persists when `LOGIN_USE_VM=1`. Tests: `node scripts/test_capex_upload.js` (part of `npm test`).

**CMO Grievances raw replacement:** `cmo_upload.html` validates the workbook columns and row count in-browser, then posts validated rows to `POST /api/cmo/upload`; access is limited to portal admins and the legacy `dm1` admin identity. The source workbook may include `S.No`; the uploader discards it and writes the 12 register fields to `Sheet1!A2:L`. Row 1 is the header; columns M:O contain formulas and must remain untouched. Column P is the manual report date: it is preserved when the optional upload date is blank, or set to that date for imported rows when supplied. `Sheet4` is also untouched. Configure `CMO_UPLOAD_SCRIPT_URL` and a randomly generated 32+ character `CMO_UPLOAD_SHARED_SECRET` on the server. Bind `lib/cmo_grievance_upload.gs` to the destination spreadsheet, set the same secret in Apps Script Script Properties, and deploy it as a web app executing as the owner with access set to **Anyone** (the server authenticates every write with the secret; it is never sent to the browser). It locks concurrent uploads and attempts to restore the previous raw values if a write fails. Do not use the generic whole-tab mirror writer for this workbook. QA must use synthetic rows only and stop before sending a POST to the live sheet. Tests: `scripts/test_upload_detect.js` and `scripts/test_cmo_grievance_upload.js` (included in `npm test`).

---

## APIs (server.js)

Typical prefixes: `/api/login`, `/api/session-check`, `/api/logout`, `/api/admin/*`, `/api/nsc/*`, `/api/stock/*`, `/api/withheld/*`, `/api/power-map/*`, `/api/defective/meta`, `/api/hub/versions`. Unauthenticated `/api` returns **401 JSON**, not a login HTML redirect. `GET /api/executive/briefing` uses that same session check. The briefing page and the home badge send `credentials: 'same-origin'`, so a signed-in user still receives the JSON. Do **not** add new `/api/.../dataset` routes that pull a Google sheet through Vercel — put the published CSV URL in `DATASETS` instead (see Bharat Net). `GET /api/hub/versions` returns tiny `{ versions, csvUrls }` for NSC, Withheld, Stock, Defective, and Power Map. `GET /api/power-map/meta` is the Power Map version (Supabase `updated_at`).

Uploads (NSC, stock, defective meter) process the file **in the browser**, then `MzoSheetMirror.publishTab` posts urlencoded chunks to Apps Script (`ContentService` JSON). Bulk bytes do not go through Vercel. Defective Meter uses the same helper as NSC (`lib/sheet_mirror_client.js`). After Apps Script code changes, deploy a **new version** of the **existing** web app (keep the same `/exec` URL). Do not return HtmlService from `doPost` (that is the `ppConfig` web-page error). Google’s `/macros/echo` URL sometimes 404s with that same HTML; the client retries each POST (8 attempts) and, if the tab still fails, restarts from `begin` (3 tries). NSC upload shows those retries in an orange note — leave the page open. If the sheet write still fails, the page offers sheet links plus processed CSVs and **Activate** after a manual File → Import. Withheld publishes 14 columns in ~600-row chunks; NSC Working stays 43 columns. Split by `SCN_STATUS` only: Working/Accepted stay on NSC even if a withheld date or reason is still on the row. Count each `APPL_NO` once (last row wins) so a repeated consumer in one division is not counted twice. If the file has **zero** Withheld-status rows, skip the Withheld `begin` (do not clear Sheet1) and keep the previous Withheld meta. Do not intercept `script.google.com` in `sw.js`. NSC script to paste is `lib/sheet_mirror_publish.gs` (not the defective-meter file).

**Who can upload NSC:** `GET /api/nsc/meta` → `canUpload`. True if `role` is `admin` (case-insensitive), or portal flag `nsc-upload-autho` / `nsc_upload_autho` is Y/yes/1/true/upload, or username `dm1`. Admins always can, even if the flag is blank. The Date / Excel / Upload controls stay disabled until that JSON returns true.

**NSC upload UI** (`nsc/upload.html`): Date, Excel, Upload only. Do not add pipeline essays, Apps Script paste notes, or a how-to box. Last live counts may sit on one muted line. Fail UI (sheet link + CSV) appears only after a write error.

---

## Bharat Net

Page: `bharatnet.html` (home hub New Service Connection, `data-dataset="CACHE_BHARATNET"`). DataHub URL is the published Google CSV (`pub?gid=0&single=true&output=csv`). The browser fetches it; do not proxy through Vercel or commit a fallback CSV. After load: `MzoScope.filterRows`. Rows have `CCC NAME` / `CCC CODE` only — map Region / Division from `MzoScope`. **Connected** = `METER NUMBER` is non-empty. Cell **N2** is the sheet update date (`dd.mm.yyyy`). Show it quietly as **As on dd/mm/yyyy** next to the page title (keep it visible on the compact mobile bar). Home `.row-when` and Sheet links **Updated** use that same N2 value, not the Google Last-Modified stamp.

## ICDS Connections

Page: `icds.html` (home hub New Service Connection, `data-dataset="CACHE_ICDS_APLUS"`). Two published tabs: **A+** (`CACHE_ICDS_APLUS`, gid `1839469967`) and **A** (`CACHE_ICDS_A`, gid `193110110`). The page loads both keys with `waitForDataset` / `get` (refresh reloads both), tags each row `A+` or `A`, and joins them. There is no `CACHE_ICDS` key. Do not proxy through Vercel. After load: `MzoScope.filterRows`. Region is determined from column `DISTRICT` with standard mapped replacements (`DINAJPUR DAKSHIN` → Dakshin Dinajpur, `MALDAH` → Malda, `Uttar Dinajpur` → Uttar Dinajpur). A filled `CCC CODE` maps Division and CCC through `MzoScope`. Follow-up saves go to `/api/icds/updates` and `/api/icds/update`. Home `.row-when` uses the A+ sheet M2. Sheet links **Updated** uses M2 on both tabs.

## PM Surya Ghar

Loan Applicants opens with an office/CCC summary, drills into banks using **Loan Processing Bank Name**, then lists consumers. This is the exception to the bank-data note below: only the bank name is shown for grouping; branch, account/IFSC, and transaction numbers remain hidden. The same hierarchy and filtered rows are used for Excel export.

Page: `pmsgy.html` (home hub **Important**, `data-dataset="CACHE_PMSGY_MALDA"`). Three published tabs, one region each: Malda `CACHE_PMSGY_MALDA` (gid `1969412059`), Uttar Dinajpur `CACHE_PMSGY_UD` (gid `711223367`, shown as Raiganj), Dakshin Dinajpur `CACHE_PMSGY_DD` (gid `40136871`, shown as Balurghat). The empty MAIN tab is not loaded. Row 2 is the column glossary and is skipped. The page keeps application, category, office, stage, vendor, consumer number, and mobile. Mobile is shown in Consumer wise and in the Loan applicants, Loan processing, and Disbursement tabs, subject to the same login office scope. Email, bank details, and bank transaction numbers stay off the page. **Residential-Self** and **Resident Welfare Association** are the category split. KPI cards stay on the office, vendor, category, and search filters. Vendor is a filled Vendor Name. Agreement is an Agreement Upload Date, which on the live sheets matches Vendor - Customer Agreement Uploaded = Yes. Installed follows Installation Done: Installation Status is “Installation Completed and Accepted by Consumer”. Connected is a filled Net Metering Date. Detailed Analysis is one table at a time, in pills: Region, Division, CCC, Vendor, Stage, Loan applicants, Loan processing, Disbursement, and Consumer wise. Loan Applicants shows loan availed/application details; Loan Processing shows application and current status; Disbursement shows subsidy-release and tranche status. These detail tables include the available mobile field but omit bank names, account/IFSC details, and transaction numbers. The Region, Division, CCC, and Vendor tables, including the Total row, use the official WBSEDCL order: the name column (CCC also shows Division), App. Received (every application row), Vendor Selected (Vendor Name filled), Agreement Done, Installation Done, Inspection Approved (`Inspection Status` = Approved), Pending Inspection, Subsidy Redeemed (`Subsidy Redeemed` = Yes), Subsidy Disbursed (`Subsidy Stage Status` = Subsidy Released), and RWA. Pending Inspection is an accepted installation that is not yet approved, so Installation Done = Inspection Approved + Pending Inspection. On the published sheets that is `Inspection Status` = Pending plus accepted rows whose Inspection Status is still blank while Current Stage is Inspection and Sub Status is Pending. A returned-by-discom row can say Inspection Status = Pending and is not counted, because it is not Installation Done. A Pending Inspection count above zero is highlighted. Every Inspection Approved row on the live sheets has a Net Metering Date (a few Net Metering Dates are not Approved). Subsidy Redeemed matches Initial Subsidy Redeem Date, and Subsidy Disbursed matches Subsidy Release Date. The name column stays sticky and the summary table scrolls sideways on a narrow screen. Each tab has one compact Excel button (SheetJS `xlsx.full.min.js` 0.18.5, the same CDN as the advance pages). It downloads the current filtered table as `.xlsx`, with the same headers as that tab, the Total row last, and the rows in the on-screen sort. The consumer file lists every filtered application, not only the first 150 shown on screen, in that same sort, and the consumer cell includes the application number. Every column header sorts its table. Numbers, counts, and dates start high-to-low; names start A-to-Z; the next click reverses. Blank, null, and “-” cells stay at the bottom. Each pill keeps its sort across filter and tab repaints. Until a header is clicked, Region, Division, CCC, and Vendor stay on App. Received (high to low, then name), Stage stays on Total, and Consumer wise stays not-yet-connected then application number. The filename is `PM-Surya-Ghar-<tab>-<dd-mm-yyyy>.xlsx`, using the page’s As on date. A row opens the next pill already filtered, the same way as Pending NSC. On a phone the consumer table shows name, consumer ID, and mobile; new loan and disbursement tables keep the mobile visible beside the application. A row opens the detail sheet. A blank vendor is shown as No vendor. `lazySync` so the home Sync does not download these sheets. Google’s published CSV sends no ETag, Last-Modified, or Content-Length (`Content-Length: 0` on HEAD, and a Range request is ignored and returns the whole file), so a cheap version check never sees an edit and IndexedDB would stay stale on refresh. The page peeks IndexedDB and paints first, then calls `waitForDataset(key, { forceCheck: true })` for the three tabs. That downloads the CSVs in the browser and compares a full-body checksum. If a sheet changed, the page reloads once, the same way Pending NSC reloads when its dump version changes. A second load of the same sheet does not reload again. Offline keeps the last IndexedDB copy. Homepage Sync still passes `skipVercelBody` and does not download these bodies. Home `.row-when` reads `mzo_pmsgy_as_on` (latest Last Action Date) after the page has been opened.

## Feeder Outage

Page: `feeder_outage.html` (home hub Substation / Network, `data-dataset="CACHE_FEEDER_OUTAGE"`). DataHub URL is the published Google CSV (`pub?gid=0&single=true&output=csv`). The browser fetches it; do not proxy through Vercel. After load: `MzoScope.filterRows`. `CIRCLE NAME` is the region (MALDA → Malda, UTTAR DINAJPUR → Raiganj, DAKSHIN DINAJPUR → Balurghat) and `DIVISION NAME` is the division; the page writes `REGION_NORM` and `DIVISION_NORM` before `filterRows`. There is no CCC column. Duration is minutes of outages over 5 minutes in `REPORT MONTH` (`YYYYMM`). Average daily is that month’s minutes divided by the days in the month. Monthly range is the lowest to highest month’s average hours per feeder (one month shows that month, plus the feeder spread). Yearly average is the mean of the monthly averages in the latest calendar year on the sheet, not a forced 12-month figure. A feeder is a concern when that month averages at least 1 hour a day, or has 30 or more outages, or (once an earlier month exists) is at least 50% and 2 hours above its own previous month. The page calls `waitForDataset('CACHE_FEEDER_OUTAGE', { forceCheck: true })` so a same-day replace of the published CSV is downloaded again (Google’s published file has no ETag, and a normal page open would otherwise keep that day’s IndexedDB copy). The browser fetch uses `cache: 'no-store'` for Google sheet hosts. Home `.row-when` and Sheet links **Updated** use the latest `REPORT MONTH`, shown as the last day of that month (`dd/mm/yyyy`). The month chips sit under the office filters. Chart and Data table are the two views of one cut: All, Region, Division, SS, or Feeder. The chart is average outage hours per feeder on a month–year axis. The table lists that same cut, high to low. SS and Feeder lines on the chart are the 12 highest; the table lists every row. The page uses the Disconnection Tracker chrome.

## Loss

Page: `loss.html` (home hub `data-dataset="CACHE_LOSS"`). DataHub URL is the published Google CSV for Sheet1 (`pub?output=csv`). The browser fetches it; do not proxy through Vercel. After load: `MzoScope.filterRows`. Cell **J2** (`Update On`, `dd.mm.yyyy`) is the sheet update date. Show it quietly as **As on dd/mm/yyyy** next to the page title. Home `.row-when` and Sheet links **Updated** use that same J2 value, not the Google Last-Modified stamp. Loss Targets (`CACHE_LOSS_TARGET`) is a different tab and stays off Sheet links.

## Disconnection tracker

Page: `disconnection.html` (DataHub `CACHE_DISCONNECTION`). Uses `originHeavy: true` with `versionUrl: /api/disconnection/meta`. Snapshot CSV is mirrored to Supabase Storage (`reports/disconnection/snapshot.csv`) via `npm run sync:disconnection` (`scripts/sync_disconnection_to_supabase.js`) or via the in-app **"Sync Sheet"** button (`#cloudSyncBtn` → `POST /api/disconnection/sync`). On Vercel the function disk is read-only, so a failed write of `data/disconnection_meta.json` is ignored after the Storage upload. `reports/disconnection/meta.json` is still uploaded, and that is what `/api/disconnection/meta` reads. Authorized users (Admin, username `dm1`, or users with `disconnection-sync-autho` = `Y` set via Admin → User Management) see the gold "Sync Sheet" button in the header; unauthorized users only see the normal local refresh button. **Export CSV** (`#exportCsvBtn` on the table tab) downloads the consumers that match the current office, class, search, status, and OSD filters. The button is `type="button"` and calls `exportCSV`. The page pre-primes KPI cards from meta (`primeKpisFromMeta`) in <50ms while IndexedDB / Storage downloads in the background. If Supabase is unavailable, it cleanly falls back to the published Google CSV.

On a phone the sticky bar keeps the title and a quiet DOM and IND/COM date line. Search and office filters, including CCC, open from the sliders button. **OSD > 3k** and **OSD > 5k** count consumers whose outstanding is above ₹3,000 and ₹5,000. Clicking one filters the charts and table only; the other KPI totals stay on the office, class, and search set. Follow-ups live in the consumer modal and on the **Follow-ups** tab, newest first, matched on the trimmed consumer number (`CON_ID` / `c.id`). Each note stores the signed-in user's **Name** (`mzo_user_profile.Name`, or Username if Name is blank) and the save time. Replacing the consumer dump does not clear them. The Follow-ups board also shows each consumer's OSD, paid amount (with payment date) and disconnection date. Some sheet exports mangle the `PAID DATE` column into a number, so enrichment uses it only when it is a real date and otherwise takes `PAID/DISCON DATE` (the payment date when paid). Testing note: follow-up notes in the browser are mirrored to the live Apps Script sheet by `postFollowupJob`, even on a local server, so never seed fake notes in `mzo_discon_followups` for QA.

**Daily Official Report paid basis.** The tab has a `Full payment | 50% or more` switch (`.off-rep-seg`, saved in localStorage `mzo_discon_offrep_paid_mode`, default full). `classifyForReport(c)` in the official-report script puts every consumer in one bucket, payment first and independent of `status`: paid share of Base OSD at or above the threshold (100% or 50%) is **Payment Realized**; otherwise a consumer with `DISCONNECTION DATE` (or status Disconnected) is **Disconnected, payment not realized**; the rest, including never-disconnected part payers, is **Yet to be disconnected**. `PAID/DISCON DATE` is the payment date when a payment exists, so it is never used to test "disconnected". The Yet amount is the Base OSD of pending consumers (not target minus cash received); realized amount is cash received capped at Base OSD. A note under the toolbar lists part payers below the threshold. The Excel export follows the chosen basis (printed in the Realized header) and Yet amounts are values, not formulas. The switch changes this tab and its Excel only; the Tracker KPI cards keep the raw `Partially Paid` status.

**Header info button (`#osdRangeInfoBtn`).** Opens the shared `#disconVmAuxModal` with the class-wise Base OSD range (consumers, min, median, max, total, share) of the loaded rows, narrowed only by the region, division and CCC selects. Header buttons take their colour from `--header-text` so they stay visible in light and dark themes.

Save paints the new note at the top of the open list and clears the box in the same click, into `localStorage` (`mzo_discon_followups`). The sheet write (`mzo_discon_followup_outbox`) starts only after that paint. A slow or failed write retries in the background. A row with no consumer number cannot save a follow-up. Pending NSC uses the same order: the note appears and the box clears before `mzo_nsc_followup_outbox` is sent.

Shared copy is a **Followups** tab via `lib/disconnection_followup.gs` (append and soft-delete, not a republish of the consumer dump). Soft-delete is an admin action on the page. `GET /api/disconnection/meta` returns `sheetScriptUrl` from `DISCONNECTION_FOLLOWUP_SCRIPT_URL` (the Followups web app; env overrides the default `/exec` URL), plus `version`, `stats`, and `csvUrl`. The open page pulls the comment list about every 15 seconds, when the tab becomes visible, and when a consumer modal opens. That pull refreshes the follow-up list only. It does not reload the disconnection CSV. Do not proxy the comment sheet through Vercel.

Pending NSC (`nsc.html`) uses the same follow-up rule on the trimmed application number (`APPL_NO`), in its own store `mzo_nsc_followups` and outbox `mzo_nsc_followup_outbox`. Paste `lib/nsc_mirror_and_followup.gs` over the existing nsc_working Apps Script and deploy a new version of that same web app. `lib/nsc_followup.gs` is the follow-up portion only; do not paste it over the dump script. `GET /api/nsc/followup-meta` returns `sheetScriptUrl` from `NSC_FOLLOWUP_SCRIPT_URL` (the same nsc_working `/exec` URL; env overrides the default). A new NSC upload keeps a note when the same application number is still in the file. The Consumer application list shows the CCC name (`SUPP_OFF`). Summary, consumer, follow-up, and top-delayed table headers sort on click. Until a header is clicked, each table keeps its existing order: count for office summaries, delay-range order for the delay tabs, collection date on the consumer list (delay on a phone), newest note on follow-ups, and delay on the top-delayed list. The Follow-ups pill lists those applications in the current filters as a table in the same style as the application list. A row opens the note list, latest first, with the author and date in small text. The delete control is shown only when the signed-in role is admin.

## Defective Meter

Page: `consumer/defective_meter.html` (DataHub `CACHE_DEFECTIVE` & `CACHE_DEFECTIVE_DETAILS`). Uses `originHeavy: true` with `versionUrl: /api/defective/meta`. Summary and details CSVs are mirrored to Supabase Storage (`reports/defective/summary.csv` and `reports/defective/details.csv`) via `npm run sync:defective` (`scripts/sync_defective_to_supabase.js`) or via the in-app **"Sync Sheet"** button (`#defectiveCloudSyncBtn` → `POST /api/defective/sync`). Authorized users (Admin, username `dm1`, or users with `defective-upload-autho` = `Y` set via Admin → User Management) see the green "Sync Sheet" button in the header. The page pre-primes KPI cards from meta (`primeKpisFromMeta`) in <30ms while IndexedDB / Storage downloads in the background. If Supabase is unavailable, it cleanly falls back to the published Google CSVs.

**Who can upload / sync:** `GET /api/defective/meta` → `canUpload` and `canSync`. True if `role` is `admin` (case-insensitive), or portal flag `defective-upload-autho` / `defective_upload_autho` is Y/yes/1/true/upload, or username `dm1`. Admins always can, even if the flag is blank. The page also shows upload from `/api/session-check` / `mzo_user_profile` so a stale cookie without `role` does not hide the button.

**Admin UI:** User Administration → **Def. meter upload** Yes/No. Persist column `mzo_insight.portal_users.defective_upload_autho` (`scripts/alter_portal_users_defective_upload_auth.sql` if the table already exists, then `NOTIFY pgrst, 'reload schema'`). Mapped in `portalUserToClient` / `clientUserToPortal`.

**Upload UI:** file picker + Publish only. Do **not** add setup copy (summary vs details, “processed in this browser”, Open sheet, Apps Script URL). Pipeline: `lib/defective_meter_pipeline.js` → `lib/defective_meter_publish.gs`. Network-first: `/consumer/defective_meter.html`, `/lib/defective_meter_pipeline.js`, `/lib/sheet_mirror_client.js`, `/mzo_data_hub.js`, and `/admin_users.html`.

**KPI UI (two data kinds):** Summary tab is counts for every meter; details tab stores names only for priority groups (`DETAILS_FLAG` / `isPriorityMetric()`). Split the dashboard into two bands with one card style (no mixed Bootstrap tints): **All meters / Count** — Total, Agri, >5 yrs, Load 0.5–1, Load <0.5 — tables only, no consumer modal. **Priority / Names** — >10 yrs, 3-Ph, Industrial, Smart, Load >6 / 3–6 / 1–3 — By CCC or By Load drills to the consumer list. Count-only CCC rows must not open the names modal.

Upload the **consumer dump** (one row per meter), not a summary. The parser accepts comma / tab / pipe / semicolon and maps aliases (`CCC CODE` → `CCC_CODE`, `CONS_ID` → `CON_ID`, …). If office columns do not map, every row collapses into one blank-office total — the pipeline rejects that instead of publishing it. Agri = BASE_CLASS `A` (not Rural `R`). Industrial = `I`. Smart = meter no `IJ`/`IL`/`IT` or type SMART — not `ELECTRONIC`. The last dump stored Rural/Urban as class and `ELECTRIONIC` as meter no, so those KPIs were zero; re-upload after this parser.

Portal user SQL/import notes: `scripts/README_PORTAL_USERS.md`.

## Pending Master Card

Page: `pending_mc.html` (DataHub `CACHE_PENDING_MC` and parsed companion `CACHE_PENDING_MC_PARSED`). `lazySync`, same as PM Surya Ghar, so homepage Sync does not download the sheet. The dataset URL is the published Google CSV (`pub?gid=0&single=true&output=csv`). Do not set `versionUrl` / `csvUrlField` to `/api/pending-mc/meta`: that `csvUrl` is the Supabase Storage snapshot (`reports/pending_mc/snapshot.csv`) and stays stale until `npm run sync:pending-mc`. Google sends no ETag, Last-Modified, or Content-Length (`Content-Length: 0` on HEAD, and a Range request returns the whole file), so a cheap version check never sees an edit. The page peeks IndexedDB and paints first (parsed rows when `mzo_hub_ver_CACHE_PENDING_MC_PARSED` matches the raw version, otherwise the raw CSV), then calls `waitForDataset('CACHE_PENDING_MC', { forceCheck: true, contentCheck: true })`. A Content-Length or Last-Modified probe is not treated as proof the published CSV is unchanged: `forceCheck` on a dataset with no `versionUrl` always downloads the body and stores the checksum. The office-hours poll does the same for a page that has loaded the sheet. That downloads the CSV in the browser and compares a full-body checksum. The header reads **Pending Master Card**, with Pending, Within 30 days, Over 90 days, and Industrial. The office tables add those same three counts beside Pending. A row still opens the names in that office from the current filter. If the sheet changed, DataHub writes `CACHE_PENDING_MC`, clears `CACHE_PENDING_MC_PARSED`, and the page reloads once (`sessionStorage` key `mzo_pmc_reload_ver`) so Report Date, tables, KPIs, and modals show the live rows. A second load of the same sheet does not reload again. Offline keeps the last IndexedDB copy. Homepage `/api/hub/versions` advertises that published CSV URL and does not publish the snapshot version, so Sync cannot replace IndexedDB with the snapshot. `GET /api/pending-mc/meta` and `POST /api/pending-mc/sync` stay for the executive briefing and `scripts/sync_pending_mc_to_supabase.js`. The page no longer shows Sync Sheet. The sheet has about 2,153 records with delay breakdowns (≤30d, ≥90d, Industrial) and regional totals.

## Pending Load Extension

Page: `pending_load_extension.html` (DataHub `CACHE_LOAD_EXT`). Uses `originHeavy: true` with `versionUrl: /api/load-extension/meta`. Snapshot CSV is mirrored to Supabase Storage (`reports/load_extension/snapshot.csv`) via `npm run sync:load-ext` (`scripts/sync_load_ext_to_supabase.js`) or via the in-app **"Sync Sheet"** button (`#loadExtCloudSyncBtn` → `POST /api/load-extension/sync`). Authorized users (Admin, username `dm1`, or users with `load-ext-sync-autho` = `Y` set via Admin → User Management) see the green "Sync Sheet" button in the header next to the updated date. Pre-computed KPIs include industrial, commercial, 3-phase, high-load, and ageing (>6m, >1y) distributions across all 7 divisions. If Supabase is unavailable, it cleanly falls back to the published Google CSV.

## Central Metadata Sync & Report Dates

`lib/mzo_metadata_sync.gs` provides a standalone Apps Script template to aggregate report update dates from source Google Sheets (cells `N2`, `M2`, `J2`, or column dates) on a 15-minute background trigger.
- Deploy the script as a Web App (Anyone access) and set `METADATA_SCRIPT_URL` in environment variables.
- `GET /api/hub/versions` in `server.js` automatically merges the returned metadata payload, allowing homepage report cards (`.row-when`) and `sheet_links.html` (`Updated`) to render report update dates in `< 50ms` without probing individual Google Sheets on demand.

## Homepage Executive Loss Trend Chart

Desktop chart card (`#homepageLossChart` on `index.html`, rendered on screens > 768px):
- **Instant Paint (< 5ms):** Reads synchronous `localStorage` (`mzo_home_loss_cache_v1`) or in-memory RAM (`window._homepageLossData`) on page load and login. The chart and comparison chips (`#homepageLossDiff`) paint immediately without showing the loader spinner.
- **Fast IndexedDB Fallback:** If `localStorage` is empty, reads `window.mzoDataHub._peek('CACHE_LOSS')` directly from local IndexedDB (~20ms, zero network requests), parses rows, and saves the compact dataset to `localStorage`.
- **Silent Background Revalidation:** Uses `requestIdleCallback` to check if `CACHE_LOSS` in IndexedDB changed, refreshing the chart and `localStorage` silently in the background without blocking the UI.
- **Theme Switching:** Re-renders using `window._homepageLossData` in 1ms without re-fetching or re-parsing CSV.

---

## Division advance

Page: `advance_division.html?div=malda` (also `chanchal`, `gazole`, `islampur`, `raiganj`, `balurghat`, `buniadpur`). One report replaces the seven division advance pages and the `advance_divsion.html` picker. Those eight URLs redirect here and keep any other query parameters. With no `div`, the page is the division list.

Malda, Chanchal, Gazole, Islampur, Raiganj, and Balurghat keep the shared sheet shape: ageing slider, collapsible Unit / Vendor / Material / Details cards, and the same net-balance totals. The slider leaves out a row whose ageing is not a number (Chanchal’s repeated header). Buniadpur keeps its own sheet: cost-centre names, the vendor-code tab, age checkboxes, sortable tabs, and pagination. With no age box ticked, every Buniadpur row is included.

**Net balance by report date** is a date and net-balance table, shown only when the filtered rows have two or more `Reporting Date` values. One report date hides that section. Each figure is the sum of `Net Balance Value` on that date. The page does not add notes about how the figures are calculated.

**Export:** one Excel file (`Advance_<Division>_<date>.xlsx`) with Unit, Vendor, Material, and Details for the current filter. Each table’s Excel icon still downloads that table.

**Scope:** do not run `MzoScope.filterRows` on this page. The old pages did not. Buniadpur cost centres match office codes, so scope would hide rows from a login that is limited to an office.

**Data:** the browser reads each published Google CSV directly, the same URLs as the old pages. These sheets are not DataHub keys. Do not add a Vercel dataset proxy. `mzo_data_hub.js` is intentionally unchanged here.

`advance_division.html` and `advance_division.js` are in `PRECACHE_ASSETS`. Those two, plus `/adv_malda.html`, `/adv_chanchal.html`, `/adv_gazole.html`, `/adv_islampur.html`, `/adv_raiganj.html`, `/adv_balurghat.html`, `/adv_buniadpur.html`, and `/advance_divsion.html`, are network-first.

## Billing Progress

Page: `billing/unbilled.html` (DataHub `CACHE_UNBILLED` → VM dataset `unbilled`). Authorized users upload SAP Summary Order/Bill Status `WP*.TXT` files from the report page or Upload Center. The browser parses them with `lib/mzo_unbilled_mru.js` and posts MRU rows to `POST /api/unbilled/publish-mru-vm`. The VM writes `/opt/mzo/data/zones/<zone>/unbilled.csv.gz` and `unbilled_trends.json`.

Keep one row per canonical 7-digit CCC + MRU. `canonCcc` maps a 2-letter Portion (`CG`) to the office code (`6611101`). Publish replaces every stored row for an incoming CCC, including legacy Portion keys, then drops duplicate MRUs. The same uniqueness runs in the parser, Vercel publish route, VM upsert, `rowsToCsv`, and the report page before KPI totals. A stored snapshot that already has duplicate MRU rows is rewritten on the next VM meta/trends read or publish. Do not ingest the older Google Sheet CCC summary into this MRU file (`mzo-zones-sync` excludes `unbilled`). Tests: `node scripts/test_unbilled_mru.js`.

## Unbilled Consumers

Page: `billing/unbilled_detail.html` (DataHub `CACHE_UNBILLED_DETAIL_SUMMARY` → VM dataset `unbilled_detail_summary`). Summary rows carry `REPORT_DATE` (`dd.mm.yyyy`). Region, Division, CCC, and MRU tables show a **Data Date** column in the same `dd.mm.yyyy` / `dd.mm–dd.mm.yyyy` range form as Billing Progress. A date older than the latest date in the loaded summary is highlighted. Class-wise hides the date column. Excel and PDF export include Data Date. The header pill uses the same date summary across loaded rows.

## Unbilled Mismatch

Page: `billing/unbilled_mismatch.html` (home hub Billing). Loads DataHub `CACHE_UNBILLED` and `CACHE_UNBILLED_DETAIL_SUMMARY` with `waitForDataset` / `get`, then `MzoScope.filterRows`. Progress unbilled is the same `UNBILLED_TOTAL` sum as Billing Progress after `dedupeMruRows`. Detail unbilled is the same `UNBILLED` sum as Unbilled Consumers. Variance is Detail − Progress. `%` is blank when Progress unbilled is 0 and Detail is not. Header pills show each dataset’s report date and highlight a date gap. Zone / Region / Division / CCC tables show **Progress Date** and **Detail Date** (`dd.mm.yyyy`, or a range when rolled-up dates differ). Date cells highlight when a date is stale or the two dates differ. Unbilled columns are labeled **Progress** and **Detail**. CSV export includes both date columns. A CCC is a missing update when it is absent from one dataset, its date is older than that dataset’s latest date, or the two CCC dates differ. Missing MPR/QPR means that dataset has the CCC but zero rows of that cycle. High variance is `|Var %| ≥ 5`. Zone / Region / Division / CCC tabs roll those flags and dates up. Filter chips: All, Missing Update, Missing MPR/QPR, High Variance, Matched. Comparison math lives in `lib/mzo_unbilled_mismatch.js`. Tests: `node scripts/test_unbilled_mismatch.js`. Network-first: `/billing/unbilled_mismatch.html`, `/lib/mzo_unbilled_mismatch.js`.

## Keep this guide current

When a change affects how the next developer (or agent) should work, update **this file in the same PR/change**:

- New portal, dataset key, API, or auth field
- DataHub versioning / `waitForDataset` behaviour
- Scope matching / filter-lock behaviour
- SW cache or `vercel.json` paths
- Git remotes, production URL, or Vercel team/project
- A new UI pattern that other pages should copy (or stop using)

Companion: `scripts/README_PORTAL_USERS.md` (Supabase `portal_users` columns and ALTER scripts) and `scripts/README_STOCK_SUPABASE.md` (new insight project cutover). Do not let topic READMEs contradict this guide; link them from here instead of duplicating.
