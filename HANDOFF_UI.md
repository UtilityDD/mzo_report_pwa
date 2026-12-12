# Handoff: UI/UX overhaul (updated through v2.71.11, 2026-12-12)

For the next agent continuing the report-page UI overhaul. Read `AGENTS.md` first
(sections 2, 6, 7), then this file. Nothing here overrides AGENTS.md.

## 1. Goal (from the owner)

"Cleaner UI, meaningful and actionable; improve themes; overhaul the UI."
Decisions already made by the owner — do not re-ask:

- Dark is the default theme; Light is opt-in (home toggle). Puja theme stays hidden.
- One shared theme for all report pages, not per-page redesigns.
- A "Needs action" brief strip on key reports (done on 3 pages, more later with the owner).
- Home shows "At a glance" for the login's office: Pending NSC > 30 days, Pending Master
  Card > 3 months, Defective meters > 10 years, CMO grievances (region/zone logins only),
  Docket calls pending. Each with rank among peer offices.
- Self-opening popups: at most once a day, never on every load.

## 2. How the shared theme works

| Piece | Role |
|---|---|
| `<html data-mzo-ui>` | A page opts in with this attribute. Nothing else is needed to load the theme. |
| `mzo_errors.js` | First script on every page. If the attribute is present it loads `/mzo_theme.js`. |
| `mzo_theme.js` | Reads localStorage `theme` (dark default), sets `<html data-mzo-theme>` + Bootstrap `data-bs-theme`, links `/mzo_ui.css` last in `<head>`, sets Chart.js defaults, follows a theme toggle made on home (`storage` event). API: `window.MzoTheme.get/isDark/token/onChange/applyChartDefaults`. |
| `mzo_ui.css` | `--mzo-*` tokens (light in `:root`, dark under `html[data-mzo-theme="dark"]`), bridges for Bootstrap 5.3, neutral Tailwind classes, the scope banner, and the brief strip (`.mzo-brief`, `.mzo-act`). |
| Page fix-up block | One `<style>` block per page, at the end of its main style, mapping the page's own colours to tokens, scoped with `html[data-mzo-theme]`. Without the attribute the block does nothing. |
| `mzo_standing.js` | Home "At a glance" counters + `renderBrief()` / `rankFor()` for report pages. Tested by `scripts/test_standing.js`. |

Tokens: `--mzo-bg, --mzo-surface, --mzo-surface-2, --mzo-line, --mzo-text, --mzo-text-2,
--mzo-brand, --mzo-brand-solid, --mzo-on-brand, --mzo-brand-soft, --mzo-ok|warn|bad|info
(+ -soft), --mzo-overlay, --mzo-chart-grid, --mzo-font`.
Colour means one thing: ok = fine, warn = watch, bad = act now, brand = clickable.

## 3. Status of pages

**Live on the theme (QA passed):** nsc, disconnection, loss, pending_mc (load theme
directly), withheld, consumer/defective_meter, bharatnet, jjm, pmsgy, solar, wridd,
manpower (PIN screen only checked: dashboard behind the PIN still needs a look in dark),
media_news, important_sheets, prt-oil/index.

**Switched on and browser-smoke checked (2026-12-12, v327):** meter_utilization,
pending_load_extension, capex_all, advance_onm, advance_division, collection,
remosd5000, rem/defaulters, theft_assessment, consumer/consumer, nsc/kpi,
historical_nsc, icds, dd/dd_visit, dd/upcomingDD, docket, docket/kpi, cmo,
executive_briefing, performance_index, weekly, dtr/index, dtr/load, feeder_outage,
smart_meter/dashboard, stock/index, si-works/si, safety_inspection, accident/accident,
power_map/map, power_map/nh_sh_crossings, Upkeeping/index.
All 32 returned HTTP 200 at desktop and phone widths in light and dark, and no
new whole-page horizontal overflow was found. Formal contrast and old-vs-new
number/screenshot QA still needs the dedicated browser comparison pass.

**Shared UX improvements (2026-12-12, v328):** offline/online status banners,
sticky first table columns, stronger keyboard focus, 44px shared control sizing,
and reduced-motion support. Optional app-update prompts now receive focus and
announce as live notices.

**Home summary data loading (2026-12-12, v329–v330):** uncached Pending Master
Card, Defective Meter and Docket Calls summary datasets load in the background
on all screen sizes. Other uncached datasets remain desktop-only. An online
event retries failed or skipped summary loads.

**Docket Calls usability (2026-12-12, v330):** office filters are a compact
Region → Division → CCC flow using only locations present in the signed-in
scope; the page shows active docket/consumer totals, selectable region
summaries, keyboard-operable problem cards and docket rows, and phone-friendly
detail sheets. Docket data also loads in the mobile home-summary background
sync.

**Desktop home shell (2026-12-12, v331):** the Home top bar now matches the
report-view bar; the left navigation footer shows the signed-in user and office,
with persistent theme and sign-out controls. Removed GridMind from the sidebar.

**Desktop search and home cards (v332):** Search in the left navigation opens an
accessible overlay over Home or an open report, with keyboard, backdrop and close
button dismissal. Selecting a result clears the query and returns focus. On
smaller screens, the search bar returns to its original home-page position.
Home summary cards use shorter text labels and meaningful status colors. Zone
comparisons use trophy and warning icons instead of “Best” and “Worst” labels;
the card's accessible name and icon tooltips preserve those meanings.

**Capex data loading (v333):** the published CAPEX sheet, vendor map, and small
cost-center lookup now load through DataHub. CAPEX participates in the initial
app sync, and the lookup is served from `/costcenter.json` rather than the
blocked/untracked `/data/costcenter.json` path.

**Homepage loss trend (v334):** the desktop AT&C and T&D chart now plots the
full available month range for the selected office instead of limiting it to
the latest 13 months. Axis labels skip as needed, and value labels focus on
current/comparison points to keep the longer timeline readable.

**Homepage KPI loading (v335):** the five “At a glance” source caches are read
in parallel without waiting for active network revalidation. Missing datasets
preload concurrently, and the cards refresh as each source becomes available.

**ICDS work-status views (v336):** ICDS now has Overview, Connection &
Application, Pole Work & Wiring, Metering, and Follow-up tabs. Overview has
Region-wise, Division-wise, and CCC-wise summary views. Pending CCC mapping is
a single emphasized KPI that opens the unmapped worklist. Source fields are
retained for search and follow-up, and unclear pole/status entries remain
reviewable rather than being counted as complete. Worklists are paged and
office scope remains login-derived.

**Fix-up block written but switched OFF (not verified) — 32 pages.** Helper agents were
stopped before finishing QA, so `data-mzo-ui` was removed from their `<html>` tag. They
look exactly as before. To finish one: add `data-mzo-ui` back, run QA (section 4), fix
what fails.

- Revenue/consumer: meter_utilization, pending_load_extension, capex_all, advance_onm,
  advance_division, collection, remosd5000, rem/defaulters, theft_assessment, consumer/consumer
- NSC/DD/ops: nsc/kpi, historical_nsc, icds, dd/dd_visit, dd/upcomingDD, docket, docket/kpi,
  cmo, executive_briefing, performance_index, weekly
- Network/assets: dtr/index, dtr/load, feeder_outage, smart_meter/dashboard, stock/index,
  si-works/si, safety_inspection, accident/accident, power_map/map,
  power_map/nh_sh_crossings, Upkeeping/index

Page notes:
- `remosd5000.html`, `rem/defaulters.html` copy the Disconnection look → compare with its fix-up block.
- `meter_utilization.html` copies the NSC header/KPI look → compare with `nsc.html`.
- `executive_briefing.html` (and `index.html`) write localStorage `theme`; check that
  executive_briefing does not overwrite the user's choice. Report before changing.
- Map pages (power_map/*, accident): theme chrome only, never map tiles; keep Power Map pan/zoom.
- `stock/index.html`: do not touch anything related to upload.
- `weekly.html` "Invalid Date to Invalid Date" header is a known separate bug.

**Not in scope yet:** admin pages, upload pages, `puja.html`, `estimate-generator/*`,
old versioned duplicate pages.

## 4. QA (required for every page before it ships)

Start the test server (login bypass, Malda Region scope; it reads/writes LIVE data):
```
MZO_DEV_AUTH_BYPASS=1 PORT=3001 node server.js
```
Run the comparison (old = committed page at git HEAD, new = working copy):
```
PAGES=a.html,b.html OUT=<dir> node <browser-automation>/browser.mjs http://localhost:3001/index.html --script scripts/ui_qa.mjs --timeout 60000
```
`<browser-automation>` is the browser-automation skill folder (patchright/Playwright runner
with `--script`). Pass criteria per page:
- `numbersMatch`: `yes` in light and dark (all numbers in the page text identical). A NO on
  a live feed (e.g. "3h ago") is timing: rerun once and explain.
- `contrast`: new = 0 WCAG AA failures in dark AND light (samples list what fails).
- `overflow390`: new ≤ 392, or no worse than old (scroll inside a table is fine; fix
  whole-page overflow, usually `min-width: 0` on a flex column).
- `posts`: empty. `errs`: no new page errors.
- Look at the screenshots in OUT (1280 dark, 1280 light, 390): no white boxes in dark, no
  invisible text.

Never click Upload / Publish / Sync / Save / Delete in QA.

## 5. Shipping

1. Run AGENTS.md §7 checks (`npm run check:js`, `check_precache`, `check_cache_version`,
   `smoke_pages`, `npm test`; `test_disconnection_sync_meta.js` fails on Windows only).
2. Bump `sw.js` `CACHE_NAME` and `version.json` `cache` together (live: v326), set
   `version` + `message`. Use `force_update: false` for look-only changes.
3. Commit only when the owner asks. Push `origin main` and `smartlineman main`; Vercel builds
   from smartlineman. Confirm `https://mzo-reports.vercel.app/version.json` shows the new cache.

## 6. Next steps (in order)

1. Switch on and QA the 32 pages above, in small batches (about 10 per release).
2. Look at Manpower's dashboard (behind the PIN) in dark.
3. Font cleanup: pages still loading other families (bharatnet Outfit, wridd Poppins,
   prt-oil Poppins, solar Roboto). Keep Noto Sans Bengali on media_news and Noto Sans for
   prt-oil PDF export.
4. Brief strips ("Needs action") on more reports: agree the actions with the owner first.
   Rules: rank from rows before `MzoScope.filterRows`; clicking applies the page's own
   filters and never changes KPI totals.
5. Later, with the owner: admin and upload pages; remove old duplicate pages and mixed
   Bootstrap versions.

## 7. Constraints that still apply

- Present a plan + QA pass and wait for the owner's confirmation before any app change.
- Never print PINs, usernames or keys; never commit `.env` / `data/supabase_config.json`.
  Security fixes (AGENTS.md §9 item 8) are deferred by the owner.
- Page data includes personal details: report counts only, never copy rows.
- Keep cost low: batch QA runs, one screenshot per page unless something fails.
