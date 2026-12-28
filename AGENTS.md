# AGENTS.md — MZO Reports, guide for coding agents

Short, rule-based guide for AI agents working in this repo. Read this first.
For full architecture and history, read [DEVELOPER.md](DEVELOPER.md). If the two
disagree, **DEVELOPER.md wins for detail; this file wins for process.**

---

## Production Google access

On pages using auth.js, await window.mzoSessionReady before loading office data. Stop if it resolves false. A temporary service error offers retry and preserves the saved profile.

Login uses login.html, server.js, lib/google_login.js and vm/portal_login_vm.js. Review links in Admin > Users after verifying the account owner. Treat requested offices as unverified. Select the approved office independently for a new account. Check account ownership before replacing a link. Preserve existing PIN access by default. Never copy or promote pilot records into production. Test with node scripts/test_login_vm.js against its isolated fixture VM. See DEVELOPER.md for the VM switch and rollback.

## 1. What this is

Login-gated PWA for Malda Zone (WBSEDCL) operational reports.

- Plain HTML + vanilla JS pages. No framework, no bundler.
- `server.js` (Express): login, session, admin APIs, small `/api/.../meta` JSON. The login form stays on Vercel. With `LOGIN_USE_VM=1`, the Oracle VM is the strict portal-user source; missing credentials or an empty or unreachable VM returns an error and does not fall back to Supabase or a local user file. Admin user changes and PIN upgrades write to the VM only in this mode.
- Report data is **never** proxied through Vercel. The browser fetches published
  Google Sheet CSVs or Supabase Storage files and caches them in IndexedDB.
- Production: **https://mzo-reports.vercel.app** (only).

## 2. Hard rules (do not break)

1. **Data loads through DataHub.** Register a dataset in `DATASETS` in
   `mzo_data_hub.js`, then `waitForDataset(key)` + `get(key)`. Never `fetch()` a
   sheet directly from a page when a hub key exists.
2. **No dataset proxies.** Do not add `/api/.../dataset` routes that download a
   sheet and return CSV. Only tiny `/api/.../meta` JSON is allowed.
3. **Office scope comes only from login.** Use `window.MzoScope` (`mzo_scope.js`).
   Never add a per-page "Office Prefs" control. After loading rows, call
   `MzoScope.filterRows(rows)`; if selects are locked, call `lockFilters()`.
4. **Bump both cache strings together** when users must receive new HTML/JS:
   `CACHE_NAME` in `sw.js` **and** `cache` in `version.json`. The PR check
   (`scripts/check_cache_version.js`) fails if they diverge.
5. **New or changed report URLs** must be added to `isNetworkFirstPath()` in
   `sw.js`, so an online load always gets the newest page.
6. **New folders** need a static build entry in `vercel.json`.
7. **No second zoom or home control.** Presentation zoom is `mzo_present.js`
   (desktop only). The floating home button is `home-button.js`.
8. **Do not add a CSS framework to one page.** Reuse the existing card, KPI and
   header patterns (see §6).
9. **Secrets stay out of git.** No `.env`, no Supabase service keys in the
   browser, no dataset dumps (`data/*.json` large files, root CSVs). Check
   `.gitignore` and `.vercelignore` before adding any file.
10. **Verify before you say it works.** Run the checks in §7 and look at the
    page at phone width.

## 3. Repo map (what to touch)

| Need | File(s) |
|------|---------|
| Local Google approval pilot | `npm run pilot:google` and `node scripts/test_google_pilot.js` (see DEVELOPER.md). Keep pilot sessions, approvals and sample accounts isolated from live users. |
| Login / session | `login.html`, `auth.js`, `server.js` |
| Home hub (report list, Sync) | `index.html` |
| Report data cache | `mzo_data_hub.js` (`DATASETS`) |
| Office scope | `mzo_scope.js` |
| Offline + PWA cache | `sw.js`, `manifest.json`, `offline.html`, `version.json` |
| Update prompt | `mzo_app_update.js` |
| Error screens | `mzo_errors.js` |
| Admin: users, sources, activity, Power Map, corrections | `admin_users.html` (`?tab=users|sources|activity|visitors|powermap|corrections`) |
| Admin: structure editing | `admin.html` |
| Upload Center (detect + hand off) | `upload.html`, `lib/mzo_upload_detect.js`, `mzo_upload_handoff.js` |
| NSC upload | `nsc/upload.html` |
| Stock upload | `stock/upload.html` |
| CMO Grievance admin upload | `cmo_upload.html`, `lib/mzo_cmo_upload.js`, `lib/cmo_grievance_upload.gs` |
| Defective Meter upload | `consumer/defective_meter.html` (upload card) |
| Shared tokens (CSS) | `puja-newspaper.css`, `tailwind_dist.css` (inline `<style>` on most pages) |

## 4. Recipes

### 4a. Add a report page

1. Create `feature.html` (or `feature/index.html`). Copy the header, KPI and
   filter pattern from `meter_utilization.html` or `pending_mc.html`.
2. Include `<meta name="viewport" content="width=device-width, initial-scale=1">`.
3. Include `mzo_data_hub.js` and `mzo_scope.js?v=N` (bump `N` if `mzo_scope.js` changed).
4. Register the source URL in `DATASETS` (`mzo_data_hub.js`). Use a `CACHE_*_vN` key.
5. Load: `await mzoDataHub.waitForDataset(KEY)` → `get(KEY)` → `MzoScope.filterRows`.
6. Add a tile on `index.html` with `data-dataset="KEY"`.
7. Add the path to `isNetworkFirstPath()` in `sw.js`; bump both cache strings.
8. New folder → add to `vercel.json` `builds`.
9. Check at 390px width and ~900px. See §6.

### 4b. Change an existing page or shared JS/CSS

1. Edit the file. If users must get it, bump `sw.js` `CACHE_NAME` **and**
   `version.json` `cache` (same value), and set `version` + `message` in `version.json`.
2. Run §7 checks.

### 4c. Add or change an upload

Docket Calls uses the shared Upload Center drop area, file queue, date and inline publication. Keep the Docket report read-only. Production with VM login enables direct uploads. DOCKET_DIRECT_ENABLED=0 disables them. A publication replaces all open calls within the approved scope. Require confirmation for omitted occupied offices and use the isolated fixture VM in scripts/test_login_vm.js for write checks.

Uploads are the most fragile area. How it works now:

- **Upload Center** (`upload.html`, home bar cloud button): the user adds CSV / Excel
  files or connects a folder (desktop Chrome / Edge). `lib/mzo_upload_detect.js`
  identifies the report from its header row and checks the uploader can read it.
  Docket, Pending MC, CAPEX and Unbilled publish in the queue. Other uploaders use handoff.
- **Handoff**: `mzo_upload_handoff.js` stores the file in IndexedDB and opens the
  report's own uploader with `?handoff=1`. That page fills its file input; the user
  taps its own Upload / Publish button. Publish code lives only in the uploader.
- **Uploaders**: `nsc/upload.html`, `stock/upload.html`, and the upload card in
  `consumer/defective_meter.html`. CMO Grievances is admin-only (also allows the
  legacy `dm1` admin identity) at `cmo_upload.html`.
  Permission is the server's `canUpload` from each
  report's `/api/.../meta` (flags `nsc-upload-autho`, `stock-upload-autho`,
  `defective-upload-autho`, `capex-upload-autho`).
- **Advance to Vendor (CAPEX)**: raw Oracle export uploads in the Upload Center
  (`lib/mzo_capex_upload.js`, `POST /api/capex/publish-vm`). DataHub `CACHE_CAPEX`
  is the VM dataset `capex`. Vendor Map and Cost Center Map are fixed VM datasets
  `vendors` and `costcenter`; refresh them with `scripts/seed_capex_maps_vm.js`.
  Do not restore the old Google Sheet URL. Deploy `vm/portal_login_vm.js` so the
  new permission field persists with `LOGIN_USE_VM=1`.
- Other sources are still refreshed by Node scripts (`npm run sync:*`) or Apps Script
  (`lib/*.gs`).

Add a report to the Upload Center:

1. Add an entry to `SOURCES` in `lib/mzo_upload_detect.js`: header groups that only
   this report has, `page`, `metaUrl`, and `pickSheet()` copied from the uploader's
   own sheet choice (or `csvFromHeaderRow: true` if the uploader takes CSV).
   Use `allowHeaderRow: true` only when that uploader validates and parses the
   original workbook itself.
2. In the uploader page, include `/mzo_upload_handoff.js` and, after permission is
   known, call `MzoUploadHandoff.take(key)` + `fillInput(...)` (copy `nsc/upload.html`).
3. Add a fixture and cases to `scripts/test_upload_detect.js`; make sure the new
   headers do not also fully match another report.
4. Add the uploader's server flag to `canUploadAnyReport()` in `index.html`.

Testing uploads locally: the local server reads and writes the **live** data
sources. Never press Upload / Publish in QA. Test up to the filled uploader page,
and log POST/PUT requests to prove nothing was sent.

Rules for any upload change:

- Validate the file in the browser before posting (type, size, required headers).
- Show a clear result: rows read, rows accepted, rows rejected, and the new
  dataset version. Never a bare "Done".
- After success, call `mzoDataHub.refresh(KEY)` so pages pick up the new version.
- Billing Progress (`unbilled.csv.gz`) keeps one MRU row per canonical CCC. Duplicate rows in a file, a repeated CCC in one batch, or a 2-letter Portion key must not be written or counted twice. Tests: `node scripts/test_unbilled_mru.js`.
- Unbilled Mismatch (`billing/unbilled_mismatch.html`) compares Billing Progress and Unbilled Detail through DataHub. Keep Progress totals on `UNBILLED_TOTAL` after `dedupeMruRows`, Detail totals on `UNBILLED`, and office scope on `MzoScope.filterRows`. Show Progress Date and Detail Date on every tab, including rolled-up Zone / Region / Division rows. Tests: `node scripts/test_unbilled_mismatch.js`.
- Never store uploaded dumps in git or in `data/`.
- Formula-bearing raw sheets need a dedicated writer. For CMO, use
  `lib/cmo_grievance_upload.gs` and replace only `Sheet1!A2:L`; ignore the source
  `S.No`, preserve row 1 and formula columns M:O, and leave every other tab
  untouched. Column P is preserved unless an optional Report Date is entered on
  the uploader; then set P only for imported rows. Never use
  `lib/sheet_mirror_publish.gs` for this sheet.
  Keep the Apps Script URL and shared secret in server environment variables.

### 4d. Add an admin setting or tab

- Admins inherit all enabled uploads, sync and stock actions. Check the verified
  role on the server. Keep individual grants separate for standard users.

- Admin user flags live on the portal user row. After an admin changes a flag,
  the user must sign in again (profile is cached in localStorage).
- Keep admin actions in `admin_users.html` tabs. Do not create a new admin page
  unless a whole new domain needs one.

## 5. Offline rules

- `sw.js` precaches only a short list of shell pages (`PRECACHE_ASSETS`). Any
  other page is cached on its first visit.
- Report **data** is not cached by the service worker. It lives in IndexedDB via
  DataHub. A page works offline only if its dataset was synced at least once.
- A page that calls Google Sheets directly (not via DataHub) has **no offline
  copy**. Do not add new direct fetches.
- `navigator.onLine === false` → show the saved data and a clear offline notice.
  Do not show a blank page or a spinner that never ends.

## 6. Mobile and UI consistency

- Every page needs a viewport meta tag. Do not disable user zoom.
- Sticky header on mobile: one compact row (about 42–48px). Filters open in an
  overlay, not a stacked block.
- Touch targets at least 44×44px for primary actions.
- Tables: wrap in a horizontally scrollable container, sticky header row,
  numeric columns right-aligned with tabular figures.
- Status KPI cards: count and percent on one line, amount below.
- Clicking a status KPI filters charts and table only, not other KPI totals.
- Count-only KPIs and named-row KPIs are separate bands. Count-only cards never
  open a names modal (Defective Meter is the reference).
- Font: Inter or Outfit, matching the existing pages. Do not add new fonts.
- Dark theme is the default look. Light-theme and Puja theme are opt-in.
- Desktop shell (`index.html`, width >= 1100px): `body.mzo-desk` adds a sidebar
  (`#deskNav`, built from the home report cards) and opens reports in place
  beside it, with a shared top bar ("Home › Group › Report"). All its CSS sits in
  `<style id="mzoDeskStyle">` and is scoped to `body.mzo-desk`; phones and tablets
  never get it. A new home tile appears in the sidebar automatically. Sidebar groups open as a hover/click flyout, not inline.
  The desktop home hides the group tiles and shows "How you stand"
  (`mzo_standing.js`, tested by `scripts/test_standing.js`): five figures for the
  login's office, ranked among peers, from saved DataHub data only. Counting
  rules there must match each report page; rows from other zones' offices are
  left out. On phones and tablets the same cards show as a swipe row under the
  loss chart; only desktop downloads datasets that are not saved yet.
- **Desktop loss card** (`index.html`): header, then `.loss-chart-body`, a two-column grid (chart 3/4, AT&C and T&D comparison table 1/4, equal height). A container query on the card (max 820px) stacks the table under the chart. Phones hide the card. The table is built by `renderHomepageLossDiffs()`.
- **One theme for report pages** (UI overhaul, batch 1: `nsc.html`,
  `disconnection.html`, `loss.html`, `pending_mc.html`; then most report pages).
  A page opts in with `<html data-mzo-ui>`: `mzo_errors.js` (first script on
  every page) then loads `/mzo_theme.js`, which links `/mzo_ui.css` after the
  page CSS. Pages without the attribute are untouched. `mzo_ui.css` already
  themes Bootstrap 5.3, neutral Tailwind classes and the scope banner; the page
  adds one fix-up block for its own colours. The script reads localStorage `theme` (dark default) and sets
  `<html data-mzo-theme>` and Bootstrap's `data-bs-theme`; it follows a toggle
  made on home while the report is open. Map the page's own colour variables to
  `--mzo-*` tokens under `html[data-mzo-theme]` instead of writing new colours.
  Colour means one thing: ok = fine, warn = watch, bad = act now, brand = click.
  Font is Inter only.
- **Brief strip** under a report header: `MzoStanding.renderBrief(host, {rank,
  actions, links})`. Rank comes from `MzoStanding.rankFor(...)` on the page's
  rows *before* `MzoScope.filterRows`. Actions are the few things to do next
  (count or value) and must apply the page's own filters when clicked, never
  change KPI totals. A popup that opens by itself shows at most once a day
  (localStorage `mzo_<page>_notice_day`); never on every load.
- Before shipping a migrated page: old vs new KPI and table text must hash the
  same in both themes, and text must pass WCAG AA contrast.

## 7. Checks before you report "done"

Run from the repo root (install first with `npm install`):

```
npm run check:js                        # syntax, conflict markers, eval
node scripts/check_precache.js          # precache paths exist
node scripts/check_cache_version.js     # sw.js and version.json agree
node scripts/smoke_pages.js             # key pages return 200 and parse
npm test                                # security + parse + hub tests
```

The disconnection metadata test simulates permission errors on all platforms.
Run `node scripts/test_google_pilot.js` when changing the isolated Google pilot.

Then open the page in a browser:

- Start the server with `MZO_DEV_AUTH_BYPASS=1 npm run dev`
  (local only, loopback requests, non-admin "Local Developer").
- Check console errors and failed requests.
- Check phone width (390px) and desktop (1280px).

Note: a fresh browser profile hides the page until `auth.js` confirms the
session, then shows it. The dev bypass user has no upload rights, so the Upload
Center shows "Not allowed" for every report unless you test with a real user.

## 8. Git and deploy

Two GitHub remotes, one `main` commit:

| Remote | URL | Role |
|--------|-----|------|
| `origin` | https://github.com/UtilityDD/mzo_report_pwa.git | Mirror / backup |
| `smartlineman` | https://github.com/smartlinemanapp/mzo-reports.git | Source for Vercel |

Add the second remote on a new machine:

```
git remote add smartlineman https://github.com/smartlinemanapp/mzo-reports.git
```

Ship a change:

1. Commit on `main` (or a branch that is merged to `main`).
2. `git push origin main` and `git push smartlineman main`.
3. Vercel builds from `smartlineman`. Confirm on https://mzo-reports.vercel.app.

Do not deploy to `mzo-report-pwa.vercel.app` (retired). Do not use the Vercel CLI
without the Smart Lineman team scope. Do not commit `.env` or dataset dumps.

### 8b. Multi-PC workflow & VM migration plan

The owner works across multiple PCs and is executing a zero-downtime migration
to **Option B** (Vercel free static PWA shell + Oracle VM `130.210.43.11` for
100% of data snapshots, PocketBase transactional DB, uploads, auth, and
consumer-wise follow-ups) with a retrofitable multi-zone structure.

- Read [VM_MIGRATION_PLAN.md](VM_MIGRATION_PLAN.md) before starting any
  migration, backend, multi-zone, or VM task, and update its checklist as each
  phase completes.
- Never hardcode `"Malda Zone"` or Malda-only office codes in new code; keep
  all new features zone-aware and retrofitable for Zone 2+.
- On any PC, pull `origin main` first; private local files (`data/stock_vm.env`,
  `data/supabase_config.json`, and `%USERPROFILE%\.ssh\roumak-vms`) are
  transferred privately out-of-band and must never be committed.

## 9. Known issues (as of this version)

These are real and not yet fixed. Check before assuming a page is correct.

1. **Home Sync.** Keep cached fallback separate from verified current data. Retry only failed checks from the completed run. Deferred lazy downloads stay on demand.
2. **`/data/*` is blocked on the local server.** `server.js` returns 404 for
   `/data/`, but `mzo_data_hub.js` and three pages fetch
   `/data/costcenter.json`. Vercel may still serve it. Not yet verified on
   production.
3. **Forced update prompt blocks the screen.** With `force_update: true` in
   `version.json` the full-screen prompt is used on purpose. Optional updates
   (`false`) show a slim bottom banner.
4. **Low contrast** on pages not yet moved to `mzo_theme.js`. Fixed on the
   batch 1 pages (Disconnection was the worst).
5. **Weekly report header** shows "Invalid Date to Invalid Date".
6. **No favicon.** `/favicon.ico` is 404; pages without an icon link log it in
   the console. Harmless.
7. **Always read `sw.js` and `version.json`** for the live cache and version
   values; docs can lag.
   With LOGIN_USE_VM=1 verify the VM account count and access before release.
   Never use copy:login-vm as a health check. It forces a replacement of users.
   Reconcile accounts and verify a restore before any authorized migration.
8. **SECURITY (open, deferred by owner 2026-12-12): readable plain-text PINs.**
   The old Supabase project used as the built-in fallback in `server.js`
   (`SUPABASE_FALLBACK_URL` / `SUPABASE_FALLBACK_ANON_KEY`) still has
   `mzo_insight.portal_users` with most PINs in plain text, readable with that
   public key, which is committed to git. Planned fix, each step with its own plan
   and QA pass: (a) block anon reads of `pin` there with RLS, or clear the old PINs if
   that project no longer serves login; (b) remove the fallback key from `server.js`
   and rotate it; (c) ask users to change PINs that may match the old copy. Never
   print PIN values or usernames when checking this; counts only.
   Also: an older working copy of this project (shared as a zip on 2026-12-12)
   contains `data/users.json` with every user's PIN in plain text. `/data` is
   git-ignored, so it is not in GitHub, but copies of that folder must be kept
   private or have `data/users.json` removed. The server only reads that file when
   Supabase is unreachable; do not create it.
9. **Local login source is configuration-dependent.** With LOGIN_USE_VM=1,
   missing VM settings also fail closed. When disabled, it uses Supabase configuration/fallbacks.
   The local config file is git-ignored; never commit it.

## 10. Writing style for changes

- Keep changes small and in the file that owns the behaviour.
- Put a one-line comment only where the reason is not obvious.
- When you change behaviour others copy (a pattern, an API, a rule), update
  DEVELOPER.md and this file in the same change.
- Report what you ran and what passed or failed. Say plainly what you could not
  verify (for example, production behaviour or a page you did not open).
