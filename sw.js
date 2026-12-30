// sw.js - Service Worker for MZO Reports PWA
// v37: withheld Updated-on uses live NSC TODAY (not stale meta id)
// v38: historical NSC filters network-first
// v39: pending load extension filters + network-first
// v40: drop office prefs UI; pending load extension ticker/modal
// v41: login scope on solar, JJM, meter utilization, WRIDD
// v42: WRIDD filter dropdowns show scoped office names
// v84: defective/NSC sheet-mirror retries Failed to fetch; skip duplicate chunks
// v85: home hub Often used favorites group
// v86: app update banner; reload stale NSC dump; drop install-app modal
// v87: Sync Data version-checks reports and downloads only if changed
// v88: homepage Sync must not hang on multi-MB Google sheet GETs
// v89: do not intercept Google Sheet fetches (CORS); keep cached copy if a check fails
// v90: Meter Utilization treats Div and Division as the same office
// v91: drop division HQ names from Meter Utilization CCC list
// v92: disconnection base OSD dates + KPI status does not shrink other KPIs
// v93: do not intercept Apps Script; retry Google echo HTML 404 on NSC publish
// v94: Bharat Net connections dashboard under NSC
// v95: Bharat Net loads via /api/bharatnet/dataset (Google pub CORS redirect)
// v96: Bharat Net opens without DataHub wait; CSV via /api only
// v97: Bharat Net paints from local CSV if the live API is empty
// v98: fix Bharat Net syntax error (CCC NAME key)
// v99: Bharat Net region/division charts with value labels
// v100: Bharat Net CSV from Google in the browser, not through Vercel
// v101: NSC Detailed Analysis drills to consumers; compact consumer modal on mobile
// v102: retired mzo-report-pwa host redirects to mzo-reports.vercel.app
// v103: old host shows install link; new origin uses gold MZO icon
// v104: retired host freezes with install link; login is blocked
// v105: stock dump can load from Supabase Storage; do not intercept supabase.co
// v106: stock upload guidance for authorised users
// v108: NSC upload retries, slimmer Withheld sheet, manual CSV fallback
// v109: stock signed upload path includes /storage/v1; home Uploads sheet list
// v110: admin Sheet links Yes/No for the home-bar button
// v111: versioned DataHub — download dumps only when remote version differs
// v116: desktop presentation zoom (mzo_present.js)
// v117: presentation zoom uses one scrollbar
// v118: disconnection consumer modal keeps a device-local follow-up timeline
// v119: NSC page uses presentation zoom (ignore side panels)
// v120: disconnection follow-up stores the signed-in user's name with the time
// v121: NSC counts each APPL_NO once (duplicate consumers in a division)
// v122: disconnection follow-ups save instantly and refresh comments from the sheet
// v123: admin lives in the Administration group, not the home-bar icon
// v124: disconnection page has a Follow-ups tab
// v125: KPI cards show a share of the total; Recent opens consumer follow-ups
// v145: Pending NSC follow-ups stay with the application number
// v146: only an admin can delete a follow-up
// v147: a saved follow-up appears before the sheet write
// v148: follow-up lists use the same tables as the other views
// v149: Pending NSC opens on the office hierarchy table
// v150: the Pending NSC consumer list is tighter, and Class fits its text
// v151: report frames clear the bottom back arrow
// v152: offline opens the saved page; the offline screen is only for a page never saved
// v153: offline shows a quiet saved-data note, not an error over the page
// v154: sheet links open as a full page with serial numbers and update dates
// v155: report frame is full height; the back button floats and each page keeps bottom space
// v161: home rows show the sheet-links update date
// v175: Bharat Net header/home/sheet-links show N2 update date
// v176: Loss header/home/sheet-links show Sheet1 J2 update date
// v177: ICDS Connections under New Service Connection
// v178: ICDS division chart and CCC chart/table
// v179: PM Surya Ghar delay tracking under Important
// v180: PM Surya Ghar chart and table sit side by side
// v181: PM Surya Ghar tables include a total row
// v182: PM Surya Ghar KPI, charts, and tables share one header set
// v183: PM Surya Ghar treats net metering as connection and installation as the solar plate
// v195: feeder outage trend page
// v196: feeder outage trend by office level
// v197: feeder outage rechecks the published sheet on open
// v198: feeder outage trend and rankings are tabs
// v199: feeder outage month chips under filters; one chart plus table
// v200: feeder outage sheet-links date is the latest report month
// v208: Enable widget=true for Puja sheets so all sheet tabs are displayed
// v209: Mobile masthead clean layout and logo sizing across all themes
// v311: precache skips missing shell files so one 404 cannot fail install
// v312: home and division links no longer point at missing pages
// v313: peak load and simplified NSC check a PIN on the server
// v314: home lists reports whose update date is today
// v315: update prompt, offline page, faster data sync, security fixes
// v316: one Advance page for all divisions
// v317: error pages for all failure cases
// v320: Pending NSC can read Malda Zone rows from the synced Disha data folder
// v330: Docket Calls office filters and mobile docket details
// v332: desktop search overlay and clearer home summary cards
// v333: Capex sheet and cost-center lookup sync through DataHub at startup
// v334: homepage AT&C and T&D trend shows all available months
// v335: home KPI cards render saved data immediately and preload missing sources together
// v337: PM Surya Ghar loan applicants summarize by office and bank before consumer drill-down
// v338: admin CMO raw-register uploader preserves formula and header rows
// v339: release pending desktop shell, search, report and data updates
// v340: CMO uploader skips source serial and preserves formula/manual columns
// v343: CMO All filter selected by default plus 3D/7D/15D/30D bands
// v344: remove CMO floating grievances menu button
// v345: CMO header uses latest valid Report Date from full source
// v346: CMO force-checks live published sheet instead of stale IndexedDB
// v347: remove duplicate title row from Pending NSC detailed summary tables
// v348: add poles-per-consumer average to NSC office summary tables
// v349: fix desktop report refresh iframe reload and live DataHub refresh
// v350: remove Install App control from login screen
// v351: keep data failures page-local and use saved CMO data without an error card
// v352: stop shared report failures from creating global overlays on every page
// v353: disable generic report error cards with Home/Retry
// v354: CMO cache-first loading with no full-screen or stacked spinners
// v355: reorder New Service Connection menu priority reports
// v356: harden Stock View Allotments binding and cache versions
// v357: Stock View Allotments GET route and robust CSV/download controls
// v358: clarify Stock allotment empty state and Supabase quota fallback
// v359: route Stock writes and allotments through Oracle VM PocketBase
// v361: deploy complete Oracle VM Stock allotment and snapshot proxy
// v362: hide Administration sidebar group for non-admins on desktop
// v363: homepage DD in next 7 days card (count + amount) via DataHub
// v364: home KPI cards open paginated drill-down modal with report link; rename Def Meter>10y
// v365: show lowest and highest AT&C loss Division and CCC under home loss table
// v366: show Zone-wide lowest/highest AT&C loss Division and CCC for all users
// v367: add Top 20 Defaulters home KPI card from Disconnection Tracker
// v368: add Advance to Vendor (Capex) home KPI card with vendor-wise drill-down
// v369: speed up capex_all.html initial load (parallel cache-first + O(N) filter totals + deferred xlsx)
// v370: speed up docket.html load (cache-first paint, remove per-row console.log, fast CSV parse)
// v371: add Billing sidebar tab and Unbilled Consumers report + DbVisualizer pipeline
// v372: add Upload Center detection, handoff, and gated upload card for Unbilled Consumers
// v373: move Unbilled publish + DbVisualizer script helper into unified upload.html
// v374: add compact CSV download buttons to all tables on billing/unbilled.html
// v383: restore Sep-Dec 2026 unbilled months on important_sheets.html
// v384: add skeleton shimmer loading animations to home chart, loss table, and individual KPI cards
// v385: add SAP .TXT streaming unbilled processor + Smart/Needs Attention/alerts in Unbilled dashboard
// v386: always-visible Report Date & MR Schedule strip on billing/unbilled.html + latest date across multi-file CCCs
// v387: add clickable consumer-wise drill-down modal (<1000 CCCs & Classes) + Detail tab upload
// v388: remove local CSV picker from Unbilled consumer drill-down modal
// v389: tabbed Unbilled Summary (Region, Division, CCC, Class, MRU/Portion)
// v505: Unbilled Mismatch comparison of Billing Progress vs Unbilled Detail
// v506: Data Date on Unbilled Consumers; Progress/Detail dates on Unbilled Mismatch
// v507: Upload Center AT&C / T&D Loss entry with meta status
// v508: Fix 1.1B Loss two-row header parsing & dedupe batch uploads
// v509: Fix Upload Center detection for 1.1A and 1.1B Loss Excel headers
// v510: Allow non-row-1 headers for Loss Excel files in Upload Center
// v511: Protect 1.1B Zone/Region/Div totals from 1.1A overwrite and show Zone preview
// v512: Refresh homepage AT&C Loss chart from latest VM data & content signature
// v513: Show entire Loss timeline markers and x-axis labels on homepage chart
// v514: Merge North Malda -> Chanchal Div Total and South Malda -> Malda Div Total
// v515: Disconnection per-sheet Official PDF export & full Consumer CSV export
// v516: Include class-wise Min OSD range in Official Report PDF header
// v517: Billing Progress Agency-wise highlighted tab & compact PDF summary
// v518: Disconnection Official PDF executive design with KPI strip and Top/Bottom 3 performers
// v519: Remove SBM Upload column from Unbilled Consumers report table
// v520: Minimal split-screen MZO Reports landing & login page with animated map
// v521: Full-bleed real West Bengal GeoJSON district map backdrop on login page
// v522: Zero-overlap 3-column desktop login layout with integrated brand & theme pill
// v523: Show real district map on mobile view with compact login panel
// v524: Mobile clean landing with single Sign In button opening credential/Google bottom sheet
// v525: Split NSC & Stock chips and lock rotating caption height/width to eliminate layout jerk
// v526: Merge eOffice uploads by COMPUTER_NO on server instead of replacing entire snapshot
// v527: Rebuild Docket KPI with VM summary pipeline (FY 24-25/25-26/26-27, Tech/Non-Tech)
// v528: Fix Docket KPI CCC/Division/Region name lookup using MzoScope.parentOfCcc & cccNameOf
// v529: Exclude Regional Office rows from Division Avg Completion Time bar chart
// v530: Add Region | Division tabbed toggle to Docket KPI Avg Completion Time bar chart
// v531: Billing Progress VM scoped upsert by (CCC, CYCLE) so QPR and MPR never overwrite each other
// v532: Show short Title-Case agency name cleanly under CCC name on Billing Progress
// v533: Fix ICDS KPI independence, strict Y/N wiring count, and valid meter number check
// v534: Fix gzip auto-decompression bug on Docket KPI & eOffice merge reads
// v535: Remove "Was Withheld" KPI card from NSC page
// v536: Show landing page to returning signed-in users with clean Enter Portal CTA
const CACHE_NAME = 'mzo-reports-cache-v537';

// Assets to precache during installation (avoid pinning data-hub — it changes with dataset keys)
const PRECACHE_ASSETS = [
  './',
  'index.html',
  'executive_briefing.html',
  'media_news.html',
  'theft_assessment.html',
  'login.html',
  'puja.html',
  'puja-newspaper.css',
  'icons/desktop-bg.webp',
  'icons/grid-action-light.webp',
  'icons/grid-twilight-dark.webp',
  'offline.html',
  '404.html',
  '500.html',
  '403.html',
  'mzo_errors.js',
  'loss.html',
  'performance_index.html',
  'wridd.html',
  'weekly.html',
  'manifest.json',
  'manifest-legacy.json',
  'mzo_pwa_icons.js',
  'mzo_executive_briefing.js',
  'icons/icon-192-v2.png',
  'icons/icon-512-v2.png',
  'icons/maa-durga-eyes.gif',
  'icons/diya-cropped.svg',
  'tailwind_dist.css',
  'auth.js',
  'home-button.js',
  'mzo_present.js',
  'mzo_app_update.js',
  'advance_division.html',
  'advance_division.js'
];

// Third-party CDN URLs to match for Cache-First strategy
const CDN_URLS = [
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net'
];

function isGoogleSheetRequest(url) {
  const host = String(url.hostname || '');
  return (
    host === 'docs.google.com' ||
    host === 'spreadsheets.google.com' ||
    host === 'script.google.com' ||
    /googleusercontent\.com$/i.test(host)
  );
}

function isSupabaseRequest(url) {
  return /\.supabase\.co$/i.test(String(url.hostname || ''));
}

function canCacheRequest(request) {
  try {
    const url = new URL(request.url);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function safePut(cache, request, response) {
  if (!canCacheRequest(request)) return Promise.resolve();
  return cache.put(request, response).catch((err) => {
    console.warn('[Service Worker] cache.put skipped:', request.url, err && err.message);
  });
}

function appShellKey(request) {
  try {
    const url = new URL(request.url);
    if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return null;
    return new Request(url.origin + url.pathname, { method: 'GET' });
  } catch (_) {
    return null;
  }
}

function readAppCache(request) {
  const key = appShellKey(request);
  if (!key) return Promise.resolve(undefined);
  return caches.open(CACHE_NAME).then((cache) => cache.match(key).then((hit) => hit || cache.match(request)));
}

function writeAppCache(request, response) {
  const key = appShellKey(request);
  if (!key || !response || response.status !== 200 || response.redirected) return Promise.resolve();
  try {
    if (new URL(response.url).pathname !== new URL(request.url).pathname) return Promise.resolve();
  } catch (_) {
    return Promise.resolve();
  }
  return caches.open(CACHE_NAME).then((cache) => safePut(cache, key, response.clone()));
}

function isNetworkFirstPath(pathname) {
  return (
    pathname === '/dd/upcomingDD.html' ||
    pathname === '/dd/dd_visit.html' ||
    pathname === '/billing/unbilled.html' ||
    pathname === '/billing/unbilled_detail.html' ||
    pathname === '/billing/unbilled_mismatch.html' ||
    pathname === '/live_sheets.html' ||
    pathname === '/important_sheets.html' ||
    pathname === '/puja.html' ||
    pathname === '/nsc.html' ||
    pathname === '/login.html' ||
    pathname === '/offline.html' ||
    pathname === '/404.html' ||
    pathname === '/500.html' ||
    pathname === '/403.html' ||
    pathname === '/mzo_errors.js' ||
    pathname === '/auth.js' ||
    pathname.startsWith('/nsc/') ||
    pathname === '/dtr/load.html' ||
    pathname === '/dtr/load1.0.html' ||
    pathname === '/withheld.html' ||
    pathname === '/historical_nsc.html' ||
    pathname === '/advance_onm.html' ||
    pathname === '/summary.html' ||
    pathname === '/pending_load_extension.html' ||
    pathname === '/docket.html' ||
    pathname === '/docket/kpi.html' ||
    pathname === '/lib/mzo_docket_kpi.js' ||
    pathname === '/lib/mzo_docket_upload.js' ||
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/sheet_links.html' ||
    pathname === '/sheet_open.html' ||
    pathname === '/weekly.html' ||
    pathname === '/loss.html' ||
    pathname === '/performance_index.html' ||
    pathname === '/theft_assessment.html' ||
    pathname === '/media_news.html' ||
    pathname === '/disconnection.html' ||
    pathname === '/disconnection_upload.html' ||
    pathname === '/collection.html' ||
    pathname === '/pending_mc.html' ||
    pathname === '/remosd5000.html' ||
    pathname === '/feeder_outage.html' ||
    pathname === '/meter_utilization.html' ||
    pathname === '/jjm.html' ||
    pathname === '/wridd.html' ||
    pathname === '/bharatnet.html' ||
    pathname === '/icds.html' ||
    pathname === '/pmsgy.html' ||
    pathname === '/solar.html' ||
    pathname === '/rem/defaulters.html' ||
    pathname === '/admin_users.html' ||
    pathname === '/admin.html' ||
    pathname === '/consumer/defective_meter.html' ||
    pathname === '/lib/defective_meter_pipeline.js' ||
    pathname === '/lib/sheet_mirror_client.js' ||
    pathname === '/stock/upload.html' ||
    pathname === '/cmo.html' ||
    pathname === '/eoffice.html' ||
    pathname === '/disconnection_disputes.html' ||
    pathname === '/cmo_upload.html' ||
    pathname === '/upload.html' ||
    pathname === '/mzo_ui.css' ||
    pathname === '/mzo_standing.js' ||
    pathname === '/mzo_theme.js' ||
    pathname === '/mzo_upload_handoff.js' ||
    pathname === '/lib/mzo_upload_detect.js' ||
    pathname === '/lib/mzo_pending_mc_upload.js' ||
    pathname === '/lib/mzo_capex_upload.js' ||
    pathname === '/lib/mzo_cmo_upload.js' ||
    pathname === '/lib/mzo_unbilled_mru.js' ||
    pathname === '/lib/mzo_unbilled_mismatch.js' ||
    pathname === '/lib/mzo_loss_upload.js' ||
    pathname === '/advance_divsion.html' ||
    pathname === '/advance_division.html' ||
    pathname === '/advance_division.js' ||
    pathname === '/adv_malda.html' ||
    pathname === '/adv_chanchal.html' ||
    pathname === '/adv_gazole.html' ||
    pathname === '/adv_islampur.html' ||
    pathname === '/adv_raiganj.html' ||
    pathname === '/adv_balurghat.html' ||
    pathname === '/adv_buniadpur.html' ||
    pathname === '/Upkeeping/analytics.html' || pathname === '/Upkeeping/report1.html' ||
    pathname === '/stock/index.html' ||
    pathname === '/stock/script.js' ||
    pathname === '/stock/allotment.js' ||
    pathname === '/stock/allotment_view.js' ||
    pathname === '/stock/style.css' ||
    pathname === '/stock.html' ||
    pathname === '/capex_all.html' ||
    pathname === '/mzo_data_hub.js' ||
    pathname === '/mzo_presets_hub.js' ||
    pathname === '/mzo_docket_briefing.js' ||
    pathname === '/mzo_trend_spark.js' ||
    pathname === '/mzo_scope.js' ||
    pathname === '/config/zones.json' ||
    pathname === '/mzo_origin_redirect.js' ||
    pathname === '/mzo_pwa_icons.js' ||
    pathname === '/manifest.json' ||
    pathname === '/manifest-legacy.json' ||
    pathname === '/icons/icon-192-v2.png' ||
    pathname === '/icons/icon-512-v2.png' ||
    pathname === '/mzo_app_update.js' ||
    pathname === '/mzo_present.js' ||
    pathname === '/version.json' ||
    pathname === '/sw.js' ||
    pathname.startsWith('/api/')
  );
}

function skipPresentZoom(pathname) {
  const p = String(pathname || '');
  if (p === '/login.html' || p === '/offline.html' || p === '/404.html' || p === '/500.html' || p === '/403.html') return true;
  if (p.startsWith('/power_map/') || p.startsWith('/sld/')) return true;
  if (p === '/accident/map.html' || p === '/accident/accident.html') return true;
  return false;
}

function isAppHtmlRequest(request, url) {
  if (url.origin !== self.location.origin) return false;
  const path = url.pathname || '';
  if (path.startsWith('/api/')) return false;
  if (/\.(js|mjs|css|json|png|jpe?g|gif|webp|svg|ico|csv|map|woff2?|ttf|txt|xml)$/i.test(path)) return false;
  if (request.mode === 'navigate') return true;
  if (path === '/' || /\.html$/i.test(path)) return true;
  const accept = request.headers.get('accept') || '';
  return accept.indexOf('text/html') !== -1;
}

const PRESENT_SNIPPET = '<script src="/mzo_present.js" defer></' + 'script>';
const ERRORS_SNIPPET = '<script src="/mzo_errors.js"></' + 'script>';

function isDocumentNavigation(request) {
  if (!request) return false;
  if (request.mode === 'navigate') return true;
  const dest = request.destination || '';
  return dest === 'document' || dest === 'iframe';
}

function injectHtmlSnippet(response, snippet, marker) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = '';
  let decided = false;
  const stream = new TransformStream({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      if (!decided) {
        const match = pending.match(/<head[^>]*>/i);
        if (!match) {
          if (pending.length > 16384) decided = true;
          else return;
        } else {
          const headEnd = pending.indexOf(match[0]) + match[0].length;
          if (pending.length < headEnd + 1200) return;
          const windowText = pending.slice(headEnd, headEnd + 1200);
          if (windowText.indexOf(marker) === -1) {
            pending = pending.slice(0, headEnd) + snippet + pending.slice(headEnd);
          }
          decided = true;
        }
      }
      if (pending) {
        controller.enqueue(encoder.encode(pending));
        pending = '';
      }
    },
    flush(controller) {
      pending += decoder.decode();
      if (!decided) {
        const match = pending.match(/<head[^>]*>/i);
        if (match && pending.indexOf(marker) === -1) {
          const headEnd = pending.indexOf(match[0]) + match[0].length;
          pending = pending.slice(0, headEnd) + snippet + pending.slice(headEnd);
        }
      }
      if (pending) controller.enqueue(encoder.encode(pending));
    }
  });
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  return new Response(response.body.pipeThrough(stream), {
    status: response.status,
    statusText: response.statusText,
    headers: headers
  });
}

function withPresentZoom(response, request, url) {
  try {
    if (!response || response.status !== 200 || !response.body) return response;
    if (!isAppHtmlRequest(request, url)) return response;
    const type = (response.headers.get('content-type') || '').toLowerCase();
    if (type && type.indexOf('text/html') === -1) return response;
    let out = injectHtmlSnippet(response, ERRORS_SNIPPET, 'mzo_errors.js');
    let finalPath = '';
    try { finalPath = new URL(response.url).pathname; } catch (e) {}
    if (skipPresentZoom(url.pathname) || skipPresentZoom(finalPath)) return out;
    return injectHtmlSnippet(out, PRESENT_SNIPPET, 'mzo_present.js');
  } catch (e) {
    return response;
  }
}

// Install Event: cache static shell assets.
// cache.addAll rejects the whole install when any URL 404s, which blocked
// PWA install. Fetch each asset and keep going if one is missing.
// scripts/check_precache.js rejects a PRECACHE_ASSETS path that is missing
// or that vercel.json would not serve.
function offlineDocument() {
  return caches.match('offline.html').then((page) => {
    if (page) return page;
    return new Response(
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Offline</title></head><body><p>You are offline. Reconnect, then try again.</p></body></html>',
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  });
}

self.addEventListener('message', (event) => {
  const data = event && event.data;
  if (data && data.type === 'SKIP_WAITING') self.skipWaiting();
});

function precacheShell(cache) {
  return Promise.all(PRECACHE_ASSETS.map((asset) => {
    return fetch(new Request(asset, { cache: 'reload' })).then((response) => {
      if (!response || !response.ok) {
        console.warn('[Service Worker] Precache skipped:', asset, response && response.status);
        return;
      }
      return cache.put(asset, response);
    }).catch((err) => {
      console.warn('[Service Worker] Precache skipped:', asset, err && err.message);
    });
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => {
        console.log('[Service Worker] Pre-caching application shell', CACHE_NAME);
        return precacheShell(cache);
      })
      .then(() => self.skipWaiting())
      .catch((err) => {
        console.warn('[Service Worker] Install failed; this page keeps working', err && err.message);
        throw err;
      })
  );
});

// Activate Event: clean up old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cache) => {
          if (cache !== CACHE_NAME) {
            console.log('[Service Worker] Clearing old cache:', cache);
            return caches.delete(cache);
          }
        })
      );
    }).then(() => self.clients.claim()).then(() => {
      return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        clients.forEach((client) => {
          client.postMessage({ type: 'MZO_APP_UPDATED', cache: CACHE_NAME });
        });
      });
    })
  );
});

// Fetch Event: intercept network requests
self.addEventListener('fetch', (event) => {
  const request = event.request;

  // Ignore non-GET requests immediately
  if (request.method !== 'GET') {
    return;
  }

  // Ignore chrome-extension: and other non-http schemes (avoids Cache.put TypeError)
  if (!canCacheRequest(request)) {
    return;
  }

  const url = new URL(request.url);

  // Leave Google Sheet CSVs to the browser. Intercepting them (even to
  // pass through) can fail CORS and make homepage Sync report failures.
  if (isGoogleSheetRequest(url) || isSupabaseRequest(url) || (url.origin !== self.location.origin && !CDN_URLS.some(cdn => request.url.startsWith(cdn)))) {
    return;
  }

  // Always network for API + NSC page/hub scripts (filters/data keys change often)
  if (isNetworkFirstPath(url.pathname)) {
    event.respondWith(
      fetch(request).then((res) => {
        if (!url.pathname.startsWith('/api/')) writeAppCache(request, res.clone());
        return withPresentZoom(res, request, url);
      }).catch(() => {
        if (url.pathname.startsWith('/api/')) {
          return new Response(
            JSON.stringify({ error: 'Network unavailable. Offline cache cannot retrieve live API data.' }),
            { headers: { 'Content-Type': 'application/json' }, status: 503 }
          );
        }
        return readAppCache(request).then((cached) => {
          if (cached) return withPresentZoom(cached, request, url);
          if (isDocumentNavigation(request)) return offlineDocument();
          return Response.error();
        });
      })
    );
    return;
  }

  // Caching Strategy: Stale-While-Revalidate for local assets and HTML navigation
  // Cache-First for static external CDN resources (Libraries & Web Fonts)
  const isCDN = CDN_URLS.some(cdn => request.url.startsWith(cdn));

  if (isCDN) {
    // Cache-First Strategy
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse;
        }
        return fetch(request).then((networkResponse) => {
          if (!networkResponse || networkResponse.status !== 200) {
            return networkResponse;
          }
          return caches.open(CACHE_NAME).then((cache) => {
            safePut(cache, request, networkResponse.clone());
            return networkResponse;
          });
        });
      })
    );
  } else {
    // Stale-While-Revalidate Strategy with Offline HTML fallback for navigation
    event.respondWith(
      readAppCache(request).then((cachedResponse) => {
        const fetchPromise = fetch(request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) writeAppCache(request, networkResponse.clone());
          return withPresentZoom(networkResponse, request, url);
        }).catch((err) => {
          console.log('[Service Worker] Fetch failed; returning cached version or fallback page', err);
          if (isDocumentNavigation(request)) return offlineDocument();
          throw err;
        });

        return cachedResponse
          ? withPresentZoom(cachedResponse, request, url)
          : fetchPromise;
      })
    );
  }
});
