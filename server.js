const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 3000;

const https = require('https');

// Optional in-process Oracle VM bridge (saves ~48 MB RAM by retiring the separate Node process).
// Mounted before express.json() because stock_allotment_vm.js parses raw JSON and CSV streams itself.
if (process.env.MZO_ENABLE_VM_BRIDGE === '1' && !process.env.VERCEL) {
    try {
        const vmBridge = require('./vm/stock_allotment_vm');
        app.use((req, res, next) => {
            if (req.url.startsWith('/api/stock-vm/') || req.url.startsWith('/api/login-vm/')) {
                return vmBridge.handleApi(req, res);
            }
            return next();
        });
        console.log('[VM Bridge] Mounted /api/stock-vm/* and /api/login-vm/* in-process.');
    } catch (err) {
        console.error('[VM Bridge] Failed to mount in-process bridge:', err.message);
    }
}

// Multi-zone hierarchy registry (config/zones.json)
app.get('/api/config/zones', (req, res) => {
    try {
        const raw = fs.readFileSync(path.join(__dirname, 'config', 'zones.json'), 'utf8');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        return res.status(200).send(raw);
    } catch (err) {
        return res.status(500).json({ status: 'error', message: 'Failed to load zones config.' });
    }
});

// Middleware to parse JSON bodies (raised for NSC/stock publish payloads on Vercel)
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
// Clickjacking and sniffing headers. frame-ancestors is the only CSP
// directive: script-src / connect-src would break Google Fonts, the CDNs,
// Supabase, Google Sheets, and maps. vercel.json sets the same headers for
// files that Vercel serves without this process.
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    next();
});
const publicStatic = express.static(path.join(__dirname));
// When the HTML gate is on, do not send pages before requireAuth. Assets
// still go out here. On Vercel the gate is off, and HTML is not routed here.
app.use((req, res, next) => {
    if (isBlockedPublicPath(req.path)) return next();
    if (htmlAuthGateEnabled() && isHtmlDocumentPath(req.path)) return next();
    return publicStatic(req, res, next);
});

// --- Authentication Session Storage & Helpers ---
const JWT_SECRET_FALLBACK = 'mzo-portal-super-secret-key-123456';
const JWT_SECRET = process.env.JWT_SECRET || JWT_SECRET_FALLBACK;
if (!process.env.JWT_SECRET) {
    console.warn('[Auth] JWT_SECRET is not set. Sessions use the built-in fallback. Set JWT_SECRET before removing that fallback.');
}
const POWER_MAP_SHEET_CSV_URL = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vT8hYE6YBbfVQDJhgB3cIWqrrGrjMQAQ22mcmCJTOa995gCH-xBAfsAPpBvNYS1KlYIFMRHM59iGB7K/pub?output=csv';
// Distinct table names (do not use generic "substations" — may clash with other projects/tables)
const POWER_MAP_TABLE = 'mzo_power_substations';
const POWER_MAP_CORRECTIONS_TABLE = 'mzo_power_corrections';
// Portal login + activity logs live in mzo_insight (not Google Sheet)
const PORTAL_USERS_SCHEMA = 'mzo_insight';
const PORTAL_USERS_TABLE = 'portal_users';
const ACTIVITY_LOGS_TABLE = 'activity_logs';
const USERS_FILE = path.join(__dirname, 'data', 'users.json');
const LOGS_FILE = path.join(__dirname, 'data', 'activity_log.json');

function datasetEtag_(value) {
    const v = String(value == null ? '' : value).replace(/"/g, '').trim();
    return v ? `"${v}"` : '';
}

function bodyEtag_(body) {
    const hex = crypto.createHash('sha1').update(String(body == null ? '' : body), 'utf8').digest('hex').slice(0, 16);
    return `"${hex}"`;
}

function nscReportDateLabel_(meta) {
    if (!meta) return '';
    return String(meta.reportDate || (meta.stats && meta.stats.today) || '').trim();
}

function snapshotVersion_(meta) {
    if (!meta) return '';
    const today = nscReportDateLabel_(meta);
    const rows = meta.publishedRows != null ? String(meta.publishedRows) : '';
    const at = String(meta.uploadedAt || '').trim();
    if (meta.supabaseUploadId != null && String(meta.supabaseUploadId).trim() !== '') {
        return `${meta.supabaseUploadId}|${today}|${rows}|${at}`;
    }
    return `${today}|${at}|${rows}`;
}

function snapshotWithheldVersion_(meta) {
    if (!meta) return '';
    const base = snapshotVersion_(meta);
    const withheldRows = meta.withheldRows != null ? meta.withheldRows : (meta.stats && meta.stats.withheldRows);
    return `${base}|w${withheldRows ?? ''}|t${nscReportDateLabel_(meta)}`;
}

function ifNoneMatchHits_(req, etag) {
    const inm = req.headers && req.headers['if-none-match'];
    if (!inm || !etag) return false;
    const want = String(etag).trim();
    return String(inm).split(',').some((part) => {
        const p = part.trim().replace(/^W\//i, '').trim();
        return p === '*' || p === want;
    });
}

/** Auth-gated dumps: browser revalidate + 304. Do not public-CDN-cache (would skip login). */
function sendDatasetCsv_(req, res, csv, options) {
    const opts = options || {};
    const body = csv == null ? '' : String(csv);
    const etag = opts.etag || bodyEtag_(body);
    if (opts.headers) {
        Object.keys(opts.headers).forEach((k) => {
            if (opts.headers[k] != null && opts.headers[k] !== '') {
                res.setHeader(k, String(opts.headers[k]));
            }
        });
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    if (ifNoneMatchHits_(req, etag)) {
        return res.status(304).end();
    }
    return res.status(200).send(body);
}

function parseCookies(cookieHeader) {
    const list = {};
    if (!cookieHeader) return list;
    cookieHeader.split(';').forEach(cookie => {
        const parts = cookie.split('=');
        list[parts.shift().trim()] = decodeURI(parts.join('='));
    });
    return list;
}

function fetchSheet(url) {
    if (typeof fetch === 'function') {
        return fetch(url).then(res => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.text();
        });
    }
    
    return new Promise((resolve, reject) => {
        https.get(url, (res) => {
            if (res.statusCode !== 200) {
                reject(new Error(`Failed to fetch sheet: HTTP ${res.statusCode}`));
                return;
            }
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve(data));
        }).on('error', err => reject(err));
    });
}

let globalCachedUsers = null;
let globalCachedLogs = null;
let usersCacheLoadedAt = 0;
const USERS_CACHE_TTL_MS = 2 * 60 * 1000; // short TTL for admin/list reads

// Supabase: Power Map stays on the old project. Insight (login/stock/logs)
// switches only when INSIGHT_SUPABASE_URL is set or local insightLive=true.
let SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
let SUPABASE_KEY = process.env.SUPABASE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

// Same project anon key already shipped in client pages (e.g. dd/upcomingDD2.html).
const SUPABASE_FALLBACK_URL = 'https://unsmtschmcvftfqwabaq.supabase.co';
const SUPABASE_FALLBACK_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVuc210c2NobWN2ZnRmcXdhYmFxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTM1NzA1MTYsImV4cCI6MjA2OTE0NjUxNn0.X3_q0FyEjam4ct03sjiqINz0_Hfu0AlWgRcymA3us9o';

let fileConfig = {};
const supabaseConfigPath = path.join(__dirname, 'data', 'supabase_config.json');
if (fs.existsSync(supabaseConfigPath)) {
    try {
        fileConfig = JSON.parse(fs.readFileSync(supabaseConfigPath, 'utf8')) || {};
        if (fileConfig.supabaseUrl) SUPABASE_URL = fileConfig.supabaseUrl;
        if (fileConfig.supabaseKey) SUPABASE_KEY = fileConfig.supabaseKey;
        console.log('[Supabase] Loaded credentials from data/supabase_config.json');
    } catch (e) {
        console.error('[Supabase] Failed to parse data/supabase_config.json:', e.message);
    }
}

if (!SUPABASE_URL || !SUPABASE_KEY) {
    SUPABASE_URL = SUPABASE_URL || SUPABASE_FALLBACK_URL;
    SUPABASE_KEY = SUPABASE_KEY || SUPABASE_FALLBACK_ANON_KEY;
    console.log('[Supabase] Using built-in anon fallback credentials for Power Map API');
} else {
    console.log('[Supabase] Credentials ready for host:', (() => {
        try { return new URL(SUPABASE_URL).host; } catch (_) { return 'invalid-url'; }
    })());
}

let POWERMAP_URL = process.env.POWERMAP_SUPABASE_URL || fileConfig.powermapUrl || SUPABASE_URL || SUPABASE_FALLBACK_URL;
let POWERMAP_KEY = process.env.POWERMAP_SUPABASE_KEY || fileConfig.powermapKey || SUPABASE_KEY || SUPABASE_FALLBACK_ANON_KEY;

const NEW_INSIGHT_URL = String(
    process.env.INSIGHT_SUPABASE_URL || fileConfig.insightUrl || ''
).trim();
const NEW_INSIGHT_KEY = String(
    process.env.INSIGHT_SUPABASE_KEY ||
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        fileConfig.insightKey ||
        fileConfig.insightServiceKey ||
        ''
).trim();

const insightLiveFlag = String(
    process.env.INSIGHT_LIVE || (fileConfig.insightLive ? '1' : '')
).trim().toLowerCase();
const insightLive = insightLiveFlag === '1' || insightLiveFlag === 'true' || insightLiveFlag === 'yes';

let INSIGHT_URL = insightLive && NEW_INSIGHT_URL ? NEW_INSIGHT_URL : SUPABASE_URL;
let INSIGHT_KEY = insightLive && NEW_INSIGHT_KEY ? NEW_INSIGHT_KEY : SUPABASE_KEY;

const stockStorageFlag = String(
    process.env.STOCK_USE_STORAGE || (fileConfig.stockUseStorage ? '1' : '')
).trim().toLowerCase();
const STOCK_USE_STORAGE =
    stockStorageFlag === '1' || stockStorageFlag === 'true' || stockStorageFlag === 'yes';
const STOCK_STORAGE_BUCKET = process.env.STOCK_STORAGE_BUCKET || fileConfig.stockBucket || 'stock';
const STOCK_STORAGE_OBJECT = process.env.STOCK_STORAGE_OBJECT || fileConfig.stockObject || 'snapshot.csv';

function stockStorageOrigin_() {
    return !!(STOCK_USE_STORAGE && NEW_INSIGHT_URL && NEW_INSIGHT_KEY);
}

function stockProjectCfg_() {
    if (stockStorageOrigin_()) return { url: NEW_INSIGHT_URL, key: NEW_INSIGHT_KEY };
    return { url: INSIGHT_URL, key: INSIGHT_KEY };
}

console.log(
    '[Supabase] Insight host:',
    (() => { try { return new URL(INSIGHT_URL).host; } catch (_) { return 'invalid-url'; } })(),
    insightLive ? '(new project live for login)' : '(login still old project)'
);
console.log('[Supabase] Stock dump origin:', stockStorageOrigin_() ? 'supabase storage' : 'google sheet');

function isPowerMapPath_(apiPath) {
    const p = String(apiPath || '');
    return p.startsWith(POWER_MAP_TABLE) || p.startsWith(POWER_MAP_CORRECTIONS_TABLE);
}

function isStockDumpPath_(apiPath) {
    const p = String(apiPath || '');
    return p.startsWith('stock_upload_meta') || p.startsWith('stock_snapshot');
}

function supabaseCfgForPath_(apiPath) {
    if (isPowerMapPath_(apiPath)) return { url: POWERMAP_URL, key: POWERMAP_KEY };
    if (stockStorageOrigin_() && isStockDumpPath_(apiPath)) return stockProjectCfg_();
    return { url: INSIGHT_URL, key: INSIGHT_KEY };
}

function stockPublicCsvUrl_(version) {
    const cfg = stockProjectCfg_();
    const base = `${String(cfg.url || '').replace(/\/$/, '')}/storage/v1/object/public/${STOCK_STORAGE_BUCKET}/${STOCK_STORAGE_OBJECT}`;
    const v = String(version || '').trim();
    return v ? `${base}?v=${encodeURIComponent(v)}` : base;
}

async function createStockSignedUpload_() {
    const cfg = stockProjectCfg_();
    const root = String(cfg.url || '').replace(/\/$/, '');
    const objectPath = `${STOCK_STORAGE_BUCKET}/${STOCK_STORAGE_OBJECT}`;
    const res = await fetch(`${root}/storage/v1/object/upload/sign/${objectPath}`, {
        method: 'POST',
        headers: {
            apikey: cfg.key,
            Authorization: `Bearer ${cfg.key}`,
            'Content-Type': 'application/json',
            'x-upsert': 'true'
        },
        body: JSON.stringify({ expiresIn: 600, upsert: true })
    });
    const text = await res.text();
    let parsed = {};
    try { parsed = text ? JSON.parse(text) : {}; } catch (_) { parsed = {}; }
    if (!res.ok) {
        throw new Error(`Stock signed upload HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    const token = parsed.token || '';
    let signedUrl = parsed.signedUrl || parsed.url || '';
    if (signedUrl && !/^https?:\/\//i.test(signedUrl)) {
        if (!signedUrl.startsWith('/')) signedUrl = '/' + signedUrl;
        // Supabase returns /object/upload/sign/... — the host alone 404s.
        signedUrl = signedUrl.startsWith('/storage/')
            ? root + signedUrl
            : root + '/storage/v1' + signedUrl;
    }
    if (!signedUrl && token) {
        signedUrl = `${root}/storage/v1/object/upload/sign/${objectPath}?token=${encodeURIComponent(token)}`;
    }
    if (!signedUrl) throw new Error('Supabase did not return a stock upload URL.');
    return { signedUrl, token, path: parsed.path || objectPath };
}

async function putStockCsvToStorage_(csv) {
    const body = String(csv || '');
    if (!body.trim()) throw new Error('Empty stock CSV.');
    const cfg = { url: NEW_INSIGHT_URL, key: NEW_INSIGHT_KEY };
    if (!cfg.url || !cfg.key) throw new Error('Insight Supabase is not configured for stock Storage.');
    const root = String(cfg.url).replace(/\/$/, '');
    const res = await fetch(`${root}/storage/v1/object/${STOCK_STORAGE_BUCKET}/${STOCK_STORAGE_OBJECT}`, {
        method: 'POST',
        headers: {
            apikey: cfg.key,
            Authorization: `Bearer ${cfg.key}`,
            'Content-Type': 'text/csv',
            'x-upsert': 'true'
        },
        body
    });
    const text = await res.text();
    if (!res.ok) {
        throw new Error(`Stock Storage write HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    return true;
}

// Zero-dependency Supabase REST Query Helper
async function querySupabase(apiPath, options = {}) {
    const cfg = supabaseCfgForPath_(apiPath);
    if (!cfg.url || !cfg.key) {
        throw new Error('Supabase credentials not configured. Set SUPABASE_URL and SUPABASE_KEY env vars.');
    }
    const schema = options.schema || 'public';
    const url = `${cfg.url}/rest/v1/${apiPath}`;
    const headers = {
        apikey: cfg.key,
        Authorization: `Bearer ${cfg.key}`,
        'Content-Type': 'application/json',
        'Accept-Profile': schema,
        ...options.headers
    };
    const method = (options.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
        headers.Prefer = options.prefer || 'return=representation';
        headers['Content-Profile'] = schema;
    }

    const response = await fetch(url, {
        method,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Supabase REST API returned HTTP ${response.status}: ${errText}`);
    }

    const text = await response.text();
    if (!text || text.trim().length === 0) return null;
    try {
        return JSON.parse(text);
    } catch (e) {
        return text;
    }
}

const PIN_HASH_PREFIX = 'scrypt$';

function isPinHash(value) {
    return String(value || '').startsWith(PIN_HASH_PREFIX);
}

function hashPin(pin) {
    const plain = String(pin || '').trim();
    if (!plain) return '';
    if (isPinHash(plain)) return plain;
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(plain, salt, 32, { N: 16384, r: 8, p: 1 });
    return `${PIN_HASH_PREFIX}${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPin(pin, stored) {
    const plain = String(pin || '').trim();
    const saved = String(stored || '').trim();
    if (!plain || !saved) return false;
    if (!isPinHash(saved)) return saved === plain;
    const parts = saved.split('$');
    let saltB64 = '';
    let hashB64 = '';
    if (parts.length === 3) {
        saltB64 = parts[1];
        hashB64 = parts[2];
    } else if (parts.length === 4) {
        saltB64 = parts[2];
        hashB64 = parts[3];
    } else {
        return false;
    }
    try {
        const salt = Buffer.from(saltB64, 'base64');
        const expected = Buffer.from(hashB64, 'base64');
        if (!salt.length || !expected.length) return false;
        const actual = crypto.scryptSync(plain, salt, expected.length, { N: 16384, r: 8, p: 1 });
        return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    } catch (err) {
        return false;
    }
}

function pinStorageStatus(value) {
    const saved = String(value || '').trim();
    if (!saved) return 'blank';
    if (!saved.startsWith(PIN_HASH_PREFIX)) {
        return /^[A-Za-z0-9+/]+={0,2}$/.test(saved) ? 'legacy_plaintext' : 'unrecognized';
    }
    const parts = saved.split('$');
    const saltB64 = parts.length === 3 ? parts[1] : (parts.length === 4 ? parts[2] : '');
    const hashB64 = parts.length === 3 ? parts[2] : (parts.length === 4 ? parts[3] : '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(saltB64) || !/^[A-Za-z0-9+/]+={0,2}$/.test(hashB64)) return 'unrecognized';
    const salt = Buffer.from(saltB64, 'base64');
    const hash = Buffer.from(hashB64, 'base64');
    return salt.length === 16 && hash.length === 32 ? 'hashed' : 'unrecognized';
}

/** Profile sent to browsers. PIN never leaves the server. */
function portalUserForClient(user) {
    if (!user) return null;
    const { PIN, ...clientProfile } = user;
    return clientProfile;
}

/** Map DB row → legacy client profile shape (Username, PIN, dtr-autho, …) */
function portalUserToClient(row) {
    if (!row) return null;
    return {
        Username: row.username || '',
        PIN: row.pin != null ? String(row.pin) : '',
        Name: row.name || '',
        designation: row.designation || '',
        zone_id: row.zone_id || '',
        role: row.role || '',
        LastLogin: row.last_login || '',
        'dtr-autho': row.dtr_autho || '',
        'ss-autho': row.ss_autho || '',
        'dd-autho': row.dd_autho || '',
        'nsc-autho': row.nsc_autho || '',
        'nsc-upload-autho': row.nsc_upload_autho || '',
        'stock-upload-autho': row.stock_upload_autho || '',
        'stock-allot-autho': row.stock_allot_autho || '',
        'stock-cancel-autho': row.stock_cancel_autho || '',
        'defective-upload-autho': row.defective_upload_autho || '',
        'disconnection-sync-autho': row.disconnection_sync_autho || '',
        'docket-upload-autho': row.docket_upload_autho || '',
        'pending-mc-sync-autho': row.pending_mc_sync_autho || '',
        'capex-upload-autho': row.capex_upload_autho || '',
        'eoffice-upload-autho': row.eoffice_upload_autho || '',
        'unbilled-upload-autho': row.unbilled_upload_autho || '',
        'cmo-upload-autho': row.cmo_upload_autho || '',
        'loss-upload-autho': row.loss_upload_autho || '',
        'load-ext-sync-autho': row.load_ext_sync_autho || '',
        'si-autho': row.si_autho || '',
        'si-divisions': row.si_divisions || '',
        'sheets-autho': row.sheets_autho || '',
        zone_code: row.zone_code || '',
        region_code: row.region_code || '',
        division_code: row.division_code || '',
        ccc_code: row.ccc_code || ''
    };
}

/** Map legacy / admin payload → DB columns */
function clientUserToPortal(user) {
    const username = String(user.Username || user.username || '').trim();
    return {
        username,
        pin: hashPin(String(user.PIN != null ? user.PIN : (user.pin || '')).trim()),
        name: String(user.Name != null ? user.Name : (user.name || '')).trim(),
        role: String(user.role || '').trim(),
        last_login: String(user.LastLogin != null ? user.LastLogin : (user.last_login || '')).trim(),
        dtr_autho: String(user['dtr-autho'] != null ? user['dtr-autho'] : (user.dtr_autho || '')).trim(),
        ss_autho: String(user['ss-autho'] != null ? user['ss-autho'] : (user.ss_autho || '')).trim(),
        dd_autho: String(user['dd-autho'] != null ? user['dd-autho'] : (user.dd_autho || '')).trim(),
        nsc_autho: String(user['nsc-autho'] != null ? user['nsc-autho'] : (user.nsc_autho || '')).trim(),
        nsc_upload_autho: String(
            user['nsc-upload-autho'] != null ? user['nsc-upload-autho'] : (user.nsc_upload_autho || '')
        ).trim(),
        stock_upload_autho: String(
            user['stock-upload-autho'] != null ? user['stock-upload-autho'] : (user.stock_upload_autho || '')
        ).trim(),
        stock_allot_autho: String(
            user['stock-allot-autho'] != null ? user['stock-allot-autho'] : (user.stock_allot_autho || '')
        ).trim(),
        stock_cancel_autho: String(
            user['stock-cancel-autho'] != null ? user['stock-cancel-autho'] : (user.stock_cancel_autho || '')
        ).trim(),
        defective_upload_autho: String(
            user['defective-upload-autho'] != null ? user['defective-upload-autho'] : (user.defective_upload_autho || '')
        ).trim(),
        ...(loginVmEnabled_() ? { docket_upload_autho: user['docket-upload-autho'] || '' } : {}),
        disconnection_sync_autho: String(
            user['disconnection-sync-autho'] != null ? user['disconnection-sync-autho'] : (user.disconnection_sync_autho || '')
        ).trim(),
        pending_mc_sync_autho: String(
            user['pending-mc-sync-autho'] != null ? user['pending-mc-sync-autho'] : (user.pending_mc_sync_autho || '')
        ).trim(),
        capex_upload_autho: String(
            user['capex-upload-autho'] != null ? user['capex-upload-autho'] : (user.capex_upload_autho || '')
        ).trim(),
        eoffice_upload_autho: String(
            user['eoffice-upload-autho'] != null ? user['eoffice-upload-autho'] : (user.eoffice_upload_autho || '')
        ).trim(),
        unbilled_upload_autho: String(
            user['unbilled-upload-autho'] != null ? user['unbilled-upload-autho'] : (user.unbilled_upload_autho || '')
        ).trim(),
        cmo_upload_autho: String(
            user['cmo-upload-autho'] != null ? user['cmo-upload-autho'] : (user.cmo_upload_autho || '')
        ).trim(),
        loss_upload_autho: String(
            user['loss-upload-autho'] != null ? user['loss-upload-autho'] : (user.loss_upload_autho || '')
        ).trim(),
        load_ext_sync_autho: String(
            user['load-ext-sync-autho'] != null ? user['load-ext-sync-autho'] : (user.load_ext_sync_autho || '')
        ).trim(),
        si_autho: String(user['si-autho'] != null ? user['si-autho'] : (user.si_autho || '')).trim(),
        si_divisions: String(user['si-divisions'] != null ? user['si-divisions'] : (user.si_divisions || '')).trim(),
        sheets_autho: String(user['sheets-autho'] != null ? user['sheets-autho'] : (user.sheets_autho || '')).trim(),
        zone_code: String(user.zone_code || '').trim(),
        region_code: String(user.region_code || '').trim(),
        division_code: String(user.division_code || '').trim(),
        ccc_code: String(user.ccc_code || '').trim(),
        updated_at: new Date().toISOString()
    };
}

async function fetchPortalUsersFromSupabase() {
    const rows = await querySupabase(`${PORTAL_USERS_TABLE}?select=*&order=username.asc`, {
        schema: PORTAL_USERS_SCHEMA
    });
    if (!Array.isArray(rows)) return [];
    return rows.map(portalUserToClient);
}

async function insertActivityLogToSupabase(entry) {
    await querySupabase(ACTIVITY_LOGS_TABLE, {
        schema: PORTAL_USERS_SCHEMA,
        method: 'POST',
        body: {
            timestamp: entry.timestamp,
            username: entry.username || '',
            name: entry.name || '',
            type: entry.type || '',
            details: entry.details || ''
        },
        prefer: 'return=minimal'
    });
}

async function fetchActivityLogsFromSupabase(limit = 2000, sinceIso) {
    const safeLimit = Math.min(Math.max(Number(limit) || 2000, 1), 5000);
    let query = `${ACTIVITY_LOGS_TABLE}?select=timestamp,username,name,type,details&order=timestamp.desc&limit=${safeLimit}`;
    if (sinceIso) {
        query = `${ACTIVITY_LOGS_TABLE}?select=timestamp,username&timestamp=gte.${encodeURIComponent(sinceIso)}&order=timestamp.desc&limit=${safeLimit}`;
    }
    const rows = await querySupabase(query, { schema: PORTAL_USERS_SCHEMA });
    if (!Array.isArray(rows)) return [];
    return rows.map((l) => ({
        timestamp: l.timestamp,
        username: l.username || '',
        name: l.name || '',
        type: l.type || '',
        details: l.details || ''
    }));
}

async function logActivity(activity) {
    try {
        const entry = {
            timestamp: new Date().toISOString(),
            username: activity.username,
            name: activity.name,
            type: activity.type,
            details: activity.details
        };

        // In VM mode, keep activity logging best-effort on the VM; do not write to a locked legacy store.
        if (useVmLogs_()) {
            try {
                await appendActivityLogToVm_(entry);
            } catch (vmErr) {
                console.error('[Activity Log] Oracle VM write failed:', vmErr.message);
            }
        } else {
            try {
                await insertActivityLogToSupabase(entry);
            } catch (sbErr) {
                console.error('[Activity Log] Supabase write failed:', sbErr.message);
            }
        }

        if (loginVmEnabled_()) return;
        if (globalCachedLogs === null) {
            globalCachedLogs = [];
        }
        globalCachedLogs.unshift(entry);
        if (globalCachedLogs.length > 5000) {
            globalCachedLogs = globalCachedLogs.slice(0, 5000);
        }

        // Best-effort local cache (ignored on read-only serverless FS)
        try {
            const dataDir = path.dirname(LOGS_FILE);
            if (!fs.existsSync(dataDir)) {
                fs.mkdirSync(dataDir, { recursive: true });
            }
            fs.writeFileSync(LOGS_FILE, JSON.stringify(globalCachedLogs, null, 2), 'utf-8');
        } catch (writeErr) {
            // Fail silently on read-only serverless filesystems
        }
    } catch (err) {
        console.error('[Activity Log] Error saving log:', err.message);
    }
}

function loginVmEnabled_() {
    const flag = String(process.env.LOGIN_USE_VM || '').trim().toLowerCase();
    return flag === '1' || flag === 'true' || flag === 'yes';
}

function loginVmBaseUrl_() {
    return String(process.env.LOGIN_VM_URL || STOCK_ALLOTMENT_VM_URL || '')
        .trim()
        .replace(/\/+$/, '')
        .replace(/\/api\/login-vm$/, '')
        .replace(/\/api\/stock-vm$/, '');
}

function loginVmSecret_() {
    return String(process.env.LOGIN_VM_SECRET || STOCK_ALLOTMENT_VM_SECRET || '').trim();
}

function logsVmBaseUrl_() {
    return String(process.env.LOGS_VM_URL || process.env.LOGIN_VM_URL || STOCK_ALLOTMENT_VM_URL || '')
        .trim()
        .replace(/\/+$/, '')
        .replace(/\/api\/logs-vm$/, '')
        .replace(/\/api\/login-vm$/, '')
        .replace(/\/api\/stock-vm$/, '');
}

function logsVmSecret_() {
    return String(process.env.LOGS_VM_SECRET || process.env.LOGIN_VM_SECRET || STOCK_ALLOTMENT_VM_SECRET || '').trim();
}

function useVmLogs_() {
    if (loginVmEnabled_()) return true;
    const f = String(process.env.LOGS_USE_VM || '').trim().toLowerCase();
    if (f === '0' || f === 'false' || f === 'no') return false;
    return logsVmBaseUrl_().length > 0 && logsVmSecret_().length >= 32;
}

async function logsVmRequest_(pathname, options = {}) {
    const base = logsVmBaseUrl_();
    const secret = logsVmSecret_();
    if (!base || secret.length < 32) throw new Error('Activity Logs VM bridge is not configured.');
    const response = await fetch(base + pathname, {
        method: options.method || 'GET',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-MZO-VM-SECRET': secret
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.status === 'error') {
        throw new Error(data.error || data.message || ('Logs VM HTTP ' + response.status));
    }
    return data;
}

async function appendActivityLogToVm_(entry) {
    return logsVmRequest_('/api/logs-vm/append', {
        method: 'POST',
        body: { entry }
    });
}

async function fetchActivityLogsFromVm_(opts = {}) {
    const qs = new URLSearchParams();
    if (opts.limit) qs.set('limit', String(opts.limit));
    if (opts.since) qs.set('since', String(opts.since));
    if (opts.username) qs.set('username', String(opts.username));
    if (opts.type) qs.set('type', String(opts.type));
    const data = await logsVmRequest_('/api/logs-vm/list' + (qs.toString() ? '?' + qs.toString() : ''));
    return Array.isArray(data.logs) ? data.logs : [];
}

async function loginVmRequest_(pathname, options = {}) {
    const base = loginVmBaseUrl_();
    const secret = loginVmSecret_();
    if (!base || secret.length < 32) {
        throw new Error('Login VM bridge is not configured.');
    }
    const response = await fetch(base + pathname, {
        method: options.method || 'GET',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-MZO-VM-SECRET': secret
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.status === 'error') {
        throw new Error(data.error || data.message || ('Login VM HTTP ' + response.status));
    }
    return data;
}

async function fetchPortalUsersFromVm() {
    const data = await loginVmRequest_('/api/login-vm/users');
    const rows = Array.isArray(data.users) ? data.users : [];
    return rows.map(portalUserToClient).filter((user) => user && user.Username);
}

async function writePortalUserToVm_(action, payload) {
    return loginVmRequest_('/api/login-vm/users', {
        method: 'POST',
        body: Object.assign({ action }, payload || {})
    });
}

async function initializeLocalUsers() {
    if (loginVmEnabled_()) {
        try {
            console.log('[Auth] Loading portal users from Oracle VM…');
            const users = await fetchPortalUsersFromVm();
            if (users.length > 0) {
                console.log(`[Auth] Loaded ${users.length} portal users from Oracle VM.`);
                return users;
            }
            console.warn('[Auth] Oracle VM portal user store is empty.');
        } catch (err) {
            console.error('[Auth] Failed to load portal users from Oracle VM:', err.message);
        }
        // When VM login is enabled, never fall back to stale or locked stores.
        return [];
    }

    try {
        console.log(`[Auth] Loading portal users from ${PORTAL_USERS_SCHEMA}.${PORTAL_USERS_TABLE}…`);
        const users = await fetchPortalUsersFromSupabase();

        globalCachedUsers = users;
        usersCacheLoadedAt = Date.now();

        console.log(`[Auth] Loaded ${users.length} portal users.`);
        return users;
    } catch (err) {
        console.error("[Auth] Failed to load portal users from Supabase:", err.message);
        return [];
    }
}

function readUsersFromLocalFile() {
    if (!fs.existsSync(USERS_FILE)) return null;
    try {
        const data = fs.readFileSync(USERS_FILE, 'utf-8');
        const users = JSON.parse(data);
        if (!Array.isArray(users)) return null;
        return users;
    } catch (err) {
        console.error("[Auth] Error reading local users file:", err.message);
        return null;
    }
}

/**
 * Login credentials: Oracle VM when LOGIN_USE_VM=1, else mzo_insight.portal_users.
 * forceRefresh=true (used by /api/login) always re-queries so PIN changes apply immediately.
 */
async function getLoginCredentials(options = {}) {
    if (loginVmEnabled_()) return initializeLocalUsers();
    const forceRefresh = !!(options && options.forceRefresh);
    const now = Date.now();
    const cacheFresh = Array.isArray(globalCachedUsers)
        && globalCachedUsers.length > 0
        && (now - usersCacheLoadedAt) < USERS_CACHE_TTL_MS;

    if (!forceRefresh && cacheFresh) {
        return globalCachedUsers;
    }

    const fromSupabase = await initializeLocalUsers();
    if (fromSupabase && fromSupabase.length > 0) {
        return fromSupabase;
    }


    // Fallback only if Supabase is unreachable
    const fromFile = readUsersFromLocalFile();
    if (fromFile && fromFile.length > 0) {
        console.warn('[Auth] Using local users.json fallback — Supabase portal_users unavailable.');
        globalCachedUsers = fromFile;
        usersCacheLoadedAt = Date.now();
        return fromFile;
    }

    if (globalCachedUsers && globalCachedUsers.length > 0) {
        return globalCachedUsers;
    }

    return [];
}

function matchLoginUser(users, username, pin) {
    const userKey = String(username || '').trim().toLowerCase();
    const pinKey = String(pin || '').trim();
    if (!userKey || !pinKey) return null;

    return (users || []).find(u => {
        if (!u || !u.Username) return false;
        const storedPin = String(u.PIN || '').trim();
        if (!storedPin) return false; // users with blank PIN cannot log in
        return String(u.Username).trim().toLowerCase() === userKey && verifyPin(pinKey, storedPin);
    }) || null;
}

const LOCAL_DEV_PROFILE = Object.freeze({
    Username: 'local-dev',
    Name: 'Local Developer',
    role: 'developer',
    region_code: 'Malda',
    dev_mode: true
});

function isLocalDevAuthBypass_(req) {
    if (String(process.env.MZO_DEV_AUTH_BYPASS || '').trim() !== '1') return false;
    const hostname = String(req.hostname || '').toLowerCase();
    const remote = String(req.socket && req.socket.remoteAddress || '').toLowerCase();
    const isLoopbackHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
    const isLoopbackClient = remote === '::1' || remote === '127.0.0.1' || /^::ffff:127(?:\.\d{1,3}){3}$/.test(remote);
    return isLoopbackHost && isLoopbackClient;
}

/**
 * HTML login redirect.
 * Local Express (npm run dev) keeps redirecting unsigned HTML to /login.html.
 * On Vercel the flag defaults off: production HTML is served as static files
 * and does not pass through this function. Set MZO_HTML_AUTH_GATE=1 only
 * after HTML is routed through this server and login has been tested.
 * MZO_HTML_AUTH_GATE=0 turns the redirect off everywhere.
 */
function htmlAuthGateEnabled() {
    const flag = String(process.env.MZO_HTML_AUTH_GATE || '').trim().toLowerCase();
    if (flag === '0' || flag === 'false' || flag === 'off') return false;
    if (flag === '1' || flag === 'true' || flag === 'on') return true;
    if (process.env.VERCEL) return false;
    return true;
}

function isHtmlDocumentPath(pathName) {
    if (!pathName || String(pathName).startsWith('/api/')) return false;
    const ext = path.extname(pathName).toLowerCase();
    return ext === '.html' || pathName === '/' || pathName === '';
}

function isBlockedPublicPath(pathName) {
    const p = String(pathName || '').toLowerCase();
    return (
        p === '/server.js' ||
        p.startsWith('/data/') ||
        p.endsWith('/users.json') ||
        p.includes('.env')
    );
}

function publicFileExists(pathName) {
    try {
        let rel = String(pathName || '').split('?')[0];
        rel = decodeURIComponent(rel);
        if (!rel || rel.includes('\0')) return false;
        if (rel === '/' || rel === '') rel = '/index.html';
        if (!rel.startsWith('/') || rel.split('/').indexOf('..') !== -1) return false;
        const root = path.resolve(__dirname);
        const full = path.resolve(root, '.' + rel);
        if (full !== root && !full.startsWith(root + path.sep)) return false;
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return true;
        const indexFile = path.join(full, 'index.html');
        return fs.existsSync(indexFile) && fs.statSync(indexFile).isFile();
    } catch (e) {
        return false;
    }
}

function apiRouteMatches(req) {
    try {
        const stack = app._router && app._router.stack;
        if (!stack) return true;
        const method = String(req.method || 'GET').toLowerCase();
        const pathName = req.path;
        for (let i = 0; i < stack.length; i++) {
            const layer = stack[i];
            if (!layer || !layer.route) continue;
            const methods = layer.route.methods || {};
            const ok = methods[method] || (method === 'head' && methods.get);
            if (!ok) continue;
            if (typeof layer.match === 'function' && layer.match(pathName)) return true;
        }
        return false;
    } catch (e) {
        return true;
    }
}

function safePublicMessage(message, fallback) {
    const text = String(message == null ? '' : message).replace(/\s+/g, ' ').trim();
    if (!text || text.length > 180) return fallback;
    if (/\/[A-Za-z0-9_.-]+\.js:\d+/.test(text)) return fallback;
    if (/\bat\s+\S+\s+\(/.test(text)) return fallback;
    if (/node_modules/.test(text)) return fallback;
    return text;
}

function normalizeApiError(statusCode, body) {
    const status = Number(statusCode) || 500;
    const codes = {
        400: 'bad_request',
        401: 'unauthorized',
        403: 'forbidden',
        404: 'not_found',
        429: 'rate_limited'
    };
    const defaults = {
        400: 'Bad request',
        401: 'Unauthorized',
        403: 'Forbidden',
        404: 'Not found',
        429: 'Too many attempts. Try again later.',
        500: 'Something went wrong'
    };
    const fallback = defaults[status] || (status >= 500 ? 'Something went wrong' : 'Bad request');
    let message = '';
    let code = codes[status] || (status >= 500 ? 'server_error' : 'bad_request');
    if (body && typeof body === 'object' && !Array.isArray(body)) {
        message = body.message != null ? body.message : (body.error != null ? body.error : '');
        if (body.code && /^[a-z0-9_]+$/i.test(String(body.code))) code = String(body.code);
    } else if (typeof body === 'string') {
        message = body;
    }
    return {
        status: 'error',
        message: safePublicMessage(message, fallback),
        code: code
    };
}

function installApiErrorShape(req, res, next) {
    if (!String(req.path || '').startsWith('/api/') || res.json.__mzoErrorShape) return next();
    const orig = res.json.bind(res);
    function shaped(body) {
        if (res.statusCode >= 400) body = normalizeApiError(res.statusCode, body);
        return orig(body);
    }
    shaped.__mzoErrorShape = true;
    res.json = shaped;
    next();
}

function sendNotFound(req, res) {
    if (String(req.path || '').startsWith('/api/')) {
        return res.status(404).json({ status: 'error', message: 'Not found', code: 'not_found' });
    }
    res.status(404);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(path.join(__dirname, '404.html'), (err) => {
        if (err && !res.headersSent) {
            res.status(404).type('html').send('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Page not found</title></head><body><h1>Page not found</h1><a href="/index.html">Home</a></body></html>');
        }
    });
}

function sendServerError(req, res) {
    if (String(req.path || '').startsWith('/api/') || (req.headers.accept && req.headers.accept.includes('application/json'))) {
        return res.status(500).json({ status: 'error', message: 'Something went wrong', code: 'server_error' });
    }
    res.status(500);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(path.join(__dirname, '500.html'), (err) => {
        if (err && !res.headersSent) {
            res.status(500).type('html').send('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Something went wrong</title></head><body><h1>Something went wrong</h1><button type="button" onclick="location.reload()">Retry</button><a href="/index.html">Home</a></body></html>');
        }
    });
}

// Authentication middleware
async function requireAuth(req, res, next) {
    const pathName = req.path;
    
    // Whitelist static assets, login page, and login API
    if (
        pathName === '/login.html' || 
        pathName === '/api/login' ||
        pathName === '/api/login/google' ||
        pathName === '/api/login/google/register' ||
        pathName === '/api/news' || 
        pathName === '/sw.js' ||
        pathName === '/manifest.json' ||
        pathName === '/offline.html' ||
        pathName === '/404.html' ||
        pathName === '/500.html' ||
        pathName === '/403.html' ||
        pathName.startsWith('/icons/') || 
        pathName.startsWith('/assets/') || 
        pathName.endsWith('.css') || 
        pathName.endsWith('.js') || 
        pathName.endsWith('.png') || 
        pathName.endsWith('.json') ||
        pathName.endsWith('.ico')
    ) {
        return next();
    }

    if (isLocalDevAuthBypass_(req)) {
        req.user = { ...LOCAL_DEV_PROFILE };
        return next();
    }
    
    // Read and verify session cookies
    const cookieHeader = req.headers.cookie || '';
    const cookies = parseCookies(cookieHeader);
    const token = cookies.mzo_session;
    
    if (token) {
        try {
            const parts = token.split('.');
            if (parts.length === 2) {
                const [payloadStr, signature] = parts;
                const expectedSignature = require('crypto').createHmac('sha256', JWT_SECRET).update(payloadStr).digest('base64');
                if (signature === expectedSignature) {
                    const session = JSON.parse(Buffer.from(payloadStr, 'base64').toString('utf-8'));
                    if (Date.now() < session.expiry) {
                        if (session.googleLink) {
                            const current = await googleSession(req, session.googleLink);
                            if (!current || current.Username !== session.profile.Username) {
                                return res.status(401).json({ status: 'error', message: 'Google access expired.' });
                            }
                            req.user = portalUserForClient(current);
                            req.googleSession = true;
                        } else req.user = session.profile;
                        
                        // Log page visits (intercept requests for HTML pages, excluding APIs and assets)
                        const ext = path.extname(pathName).toLowerCase();
                        const isHtml = ext === '.html' || pathName === '/' || pathName === '';
                        const isAssetOrApi = pathName.startsWith('/api/') || pathName.startsWith('/icons/') || pathName.startsWith('/assets/') || ext === '.css' || ext === '.js' || ext === '.png' || ext === '.json' || ext === '.ico';
                        
                        if (isHtml && !isAssetOrApi && pathName !== '/login.html' && pathName !== '/admin_users.html') {
                            await logActivity({
                                username: req.user.Username,
                                name: req.user.Name || 'No Name',
                                type: 'page_visit',
                                details: `Visited page: ${pathName === '/' ? '/index.html' : pathName}`
                            });
                        }
                        
                        return next();
                    }
                }
            }
        } catch (err) {
            console.error("[Auth] Session cookie verification failed:", err.message);
        }
    }
    
    // Unknown pages and assets get the 404 page. Unknown /api paths get
    // JSON 404. A known /api path without a session stays 401 JSON.
    if (pathName.startsWith('/api/')) {
        if (process.env.MZO_TEST === '1' && pathName === '/api/test/error') return next();
        if (!apiRouteMatches(req)) return next();
        return res.status(401).json({ status: 'error', message: 'Unauthorized', code: 'unauthorized' });
    }
    if (!publicFileExists(pathName)) return next();
    if (!htmlAuthGateEnabled() && isHtmlDocumentPath(pathName)) {
        return next();
    }
    if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized', code: 'unauthorized' });
    }
    return res.redirect('/login.html');
}

// Shape every /api error as {status, message, code} and drop stack traces.
app.use(installApiErrorShape);
// Enable authentication check before serving static files
app.use(requireAuth);
app.use((req, res, next) => {
    if (req.path === '/withheld.html' || req.path === '/nsc.html') {
        res.setHeader('Cache-Control', 'no-store, must-revalidate');
    }
    next();
});
app.use((req, res, next) => {
    const p = String(req.path || '').toLowerCase();
    if (
        p === '/server.js' ||
        p.startsWith('/data/') ||
        p.endsWith('/users.json') ||
        p.includes('.env')
    ) {
        return sendNotFound(req, res);
    }
    next();
});
app.use(express.static(__dirname));

// --- File Paths ---
const STRUCTURE_FILE = path.join(__dirname, 'data', 'structure.csv');

// --- CSV Parser Utility ---
function parseCSV(text) {
    const lines = text.trim().split('\n');
    const headers = lines[0].split(',').map(h => h.trim());
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
        // Handle quoted values with commas inside
        const values = parseCSVLine(lines[i]);
        if (values.length === headers.length) {
            const row = {};
            for (let j = 0; j < headers.length; j++) {
                row[headers[j]] = values[j];
            }
            rows.push(row);
        }
    }
    return rows;
}

function parseCSVLine(line) {
    const values = [];
    let current = '';
    let inQuotes = false;
    
    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '"') {
            inQuotes = !inQuotes;
        } else if (char === ',' && !inQuotes) {
            values.push(current.trim());
            current = '';
        } else {
            current += char;
        }
    }
    values.push(current.trim());
    return values;
}

// --- CSV Generator Utility ---
function generateCSV(structures) {
    const headers = ['id', 'name', 'description', 'voltage', 'materials', 'labour'];
    const lines = [headers.join(',')];
    
    structures.forEach(s => {
        const row = [
            s.id,
            `"${s.name}"`,
            `"${s.description}"`,
            `"${s.voltage}"`,
            `"${s.materials}"`,
            `"${s.labour}"`
        ];
        lines.push(row.join(','));
    });
    
    return lines.join('\n');
}

// API endpoint to GET the current structure data (as JSON)
app.get('/api/structures', (req, res) => {
    try {
        const csvText = fs.readFileSync(STRUCTURE_FILE, 'utf-8');
        const structures = parseCSV(csvText);
        
        // Convert to the format expected by the app
        const formattedStructures = structures.map(s => ({
            id: s.id,
            name: s.name,
            description: s.description,
            voltage: s.voltage,
            materials: s.materials,
            labour: s.labour
        }));
        
        res.json(formattedStructures);
    } catch (error) {
        console.error("Error reading structure file:", error.message);
        res.status(500).json({ message: 'Error reading structure data.', details: error.message });
    }
});

// API endpoint to POST (update) the structure data
app.post('/api/structures/update', (req, res) => {
    const updatedStructures = req.body;

    if (!Array.isArray(updatedStructures)) {
        return res.status(400).json({ status: 'error', message: 'Invalid data format. Expected an array of structures.', code: 'bad_request' });
    }

    try {
        const csvContent = generateCSV(updatedStructures);
        fs.writeFileSync(STRUCTURE_FILE, csvContent, 'utf-8');
        res.status(200).json({ message: 'Structures updated successfully!' });
    } catch (error) {
        console.error("Error writing structure file:", error.message);
        res.status(500).json({ message: 'An error occurred while saving data.', details: error.message });
    }
});

// API endpoint for User Login
const googleSession = require('./lib/google_login')(app, {
    vmEnabled: loginVmEnabled_, vmRequest: loginVmRequest_, toProfile: portalUserToClient,
    signIn: issueSession, requireAdmin, logActivity
});

async function issueSession(req, res, matchedUser, googleLink) {
    const clientProfile = portalUserForClient(matchedUser);

    // Google sessions also check the current VM link on protected requests.
    const payload = {
        profile: clientProfile,
        googleLink,
        expiry: Date.now() + 24 * 60 * 60 * 1000
    };
    const payloadStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    const signature = require('crypto').createHmac('sha256', JWT_SECRET).update(payloadStr).digest('base64');
    const token = `${payloadStr}.${signature}`;

    // Set session cookie
    res.append('Set-Cookie', `mzo_session=${token}; Path=/; HttpOnly; Max-Age=${24 * 60 * 60}; SameSite=Lax${googleLink && req.hostname !== "localhost" && req.hostname !== "127.0.0.1" ? "; Secure" : ""}`);

    // Log login event
    await logActivity({
        username: matchedUser.Username,
        name: matchedUser.Name || 'No Name',
        type: 'login',
        details: `Logged in from IP: ${req.ip || req.headers['x-forwarded-for'] || 'unknown'}`
    });

    return res.status(200).json({
        status: 'success',
        profile: clientProfile
    });
}

app.post('/api/login', async (req, res) => {
    const { username, pin } = req.body;

    if (!username || !pin || !String(pin).trim()) {
        return res.status(400).json({ status: 'error', message: 'Username and PIN are required.' });
    }

    try {
        // Always re-query the selected store so PIN changes apply immediately
        // (do not trust stale data/users.json or in-memory cache for auth)
        const users = await getLoginCredentials({ forceRefresh: true });
        if (!users.length) {
            return res.status(503).json({
                status: 'error',
                message: 'Login user list is unavailable. Try again later.'
            });
        }
        const matchedUser = matchLoginUser(users, username, pin);

        if (matchedUser) {
            if (!isPinHash(matchedUser.PIN)) {
                try {
                    const hashed = hashPin(pin);
                    if (loginVmEnabled_()) {
                        await writePortalUserToVm_('hashpin', {
                            username: matchedUser.Username,
                            pin: hashed
                        });
                    } else {
                        await querySupabase(
                            `${PORTAL_USERS_TABLE}?username=eq.${encodeURIComponent(matchedUser.Username)}`,
                            {
                                schema: PORTAL_USERS_SCHEMA,
                                method: 'PATCH',
                                body: { pin: hashed, updated_at: new Date().toISOString() },
                                prefer: 'return=minimal'
                            }
                        );
                    }
                    matchedUser.PIN = hashed;
                } catch (hashErr) {
                    console.warn('[Auth] PIN hash upgrade failed:', hashErr.message);
                }
            }
            return await issueSession(req, res, matchedUser);
        } else {
            return res.status(401).json({
                status: 'error',
                message: 'User ID or PIN was not accepted. Ask an admin to reset your PIN if needed.'
            });
        }
    } catch (err) {
        console.error("[Auth] Login error:", err.message);
        return res.status(500).json({ status: 'error', message: 'Internal Server Error during validation.' });
    }
});

// API endpoint to verify session status (refresh profile from portal_users when possible)
app.get('/api/session-check', async (req, res) => {
    if (!req.user || !req.user.Username) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    if (req.user.dev_mode === true || req.googleSession) {
        return res.status(200).json({ status: 'success', profile: req.user });
    }
    try {
        const users = await getLoginCredentials({ forceRefresh: true });
        const key = String(req.user.Username).trim().toLowerCase();
        const fresh = users.find((u) => u.Username && String(u.Username).trim().toLowerCase() === key);
        if (fresh) {
            return res.status(200).json({ status: 'success', profile: portalUserForClient(fresh) });
        }
        if (loginVmEnabled_() && users.length) return res.status(401).json({ status: 'error', message: 'Session expired.' });
    } catch (err) {
        console.warn('[Auth] session-check profile refresh failed:', err.message);
    }
    return res.status(200).json({ status: 'success', profile: req.user });
});

// API endpoint for User Logout
app.post('/api/logout', (req, res) => {
    // Invalidate session cookie
    res.setHeader('Set-Cookie', 'mzo_session=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax');
    return res.status(200).json({ status: 'success', message: 'Logged out successfully.' });
});

// --- Admin User Management & Logging Endpoints ---

function requireAdmin(req, res, next) {
    if (!req.user || req.user.role !== 'admin') {
        if (req.xhr || req.headers.accept?.includes('application/json')) {
            return res.status(403).json({ status: 'error', message: 'Forbidden: Admin access required.' });
        } else {
            return res.redirect('/index.html');
        }
    }
    next();
}

function canManageImportantSheets(user) {
    if (!user) return false;
    if (String(user.role || '').toLowerCase() === 'admin') return true;
    const flag = String(user['sheets-autho'] != null ? user['sheets-autho'] : (user.sheets_autho || ''))
        .trim()
        .toLowerCase();
    return flag === 'edit' || flag === 'y' || flag === 'all';
}

function requireSheetsEditor(req, res, next) {
    if (!canManageImportantSheets(req.user)) {
        return res.status(403).json({
            status: 'error',
            message: 'Forbidden: Important Sheets manage access required.'
        });
    }
    next();
}

const UNBILLED_MONTHS_TABLE = 'important_unbilled_months';

function mapUnbilledMonthRow(row) {
    if (!row) return null;
    return {
        id: row.id,
        label: row.label || '',
        sheetId: row.sheet_id || '',
        gid: row.gid != null && String(row.gid).trim() !== '' ? String(row.gid) : '0',
        sortOrder: Number(row.sort_order) || 0,
        active: row.active !== false
    };
}

function normalizeUnbilledPayload(body, { requireSort = false } = {}) {
    const label = String(body.label || '').trim();
    const sheetId = String(body.sheetId || body.sheet_id || '').trim();
    let gid = String(body.gid != null ? body.gid : '0').trim();
    if (!gid) gid = '0';
    const hasSort = body.sortOrder != null || body.sort_order != null;
    const sortOrder = Number(body.sortOrder != null ? body.sortOrder : body.sort_order);
    const active = body.active === false || body.active === 'false' ? false : true;
    const out = {
        label,
        sheet_id: sheetId,
        gid,
        active,
        updated_at: new Date().toISOString()
    };
    if (hasSort && Number.isFinite(sortOrder)) {
        out.sort_order = sortOrder;
    } else if (requireSort) {
        out.sort_order = 0;
    }
    return out;
}

// List unbilled months (any logged-in portal user)
app.get('/api/important-sheets/unbilled', async (req, res) => {
    try {
        const includeAll = String(req.query.all || '') === '1' && canManageImportantSheets(req.user);
        let path = `${UNBILLED_MONTHS_TABLE}?select=*&order=sort_order.asc,id.asc`;
        if (!includeAll) path += '&active=eq.true';
        const rows = await querySupabase(path, { schema: PORTAL_USERS_SCHEMA });
        const months = (Array.isArray(rows) ? rows : []).map(mapUnbilledMonthRow);
        res.json({ status: 'success', months });
    } catch (err) {
        console.error('[important-sheets] list failed:', err.message);
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Create unbilled month (admin only)
app.post('/api/important-sheets/unbilled', requireSheetsEditor, async (req, res) => {
    try {
        const payload = normalizeUnbilledPayload(req.body || {}, { requireSort: true });
        if (!payload.label || !payload.sheet_id || payload.sheet_id === '#') {
            return res.status(400).json({ status: 'error', message: 'Label and Sheet ID are required.' });
        }
        if (!payload.sort_order) {
            const existing = await querySupabase(
                `${UNBILLED_MONTHS_TABLE}?select=sort_order&order=sort_order.desc&limit=1`,
                { schema: PORTAL_USERS_SCHEMA }
            );
            const maxSort = Array.isArray(existing) && existing[0] ? Number(existing[0].sort_order) || 0 : 0;
            payload.sort_order = maxSort + 1;
        }
        const inserted = await querySupabase(UNBILLED_MONTHS_TABLE, {
            schema: PORTAL_USERS_SCHEMA,
            method: 'POST',
            body: payload
        });
        const row = Array.isArray(inserted) ? inserted[0] : inserted;
        await logActivity({
            username: req.user.Username,
            name: req.user.Name,
            type: 'user_management',
            details: `Added unbilled month: ${payload.label}`
        });
        res.json({ status: 'success', month: mapUnbilledMonthRow(row) });
    } catch (err) {
        console.error('[important-sheets] create failed:', err.message);
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Update unbilled month (admin only)
app.patch('/api/important-sheets/unbilled/:id', requireSheetsEditor, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ status: 'error', message: 'Invalid month id.' });
        }
        const payload = normalizeUnbilledPayload({ ...(req.body || {}), active: req.body?.active });
        if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'active')) {
            payload.active = !(req.body.active === false || req.body.active === 'false');
        }
        if (!payload.label || !payload.sheet_id || payload.sheet_id === '#') {
            return res.status(400).json({ status: 'error', message: 'Label and Sheet ID are required.' });
        }
        if (payload.sort_order == null) {
            // keep existing sort_order if client omitted it
            delete payload.sort_order;
        }
        const updated = await querySupabase(
            `${UNBILLED_MONTHS_TABLE}?id=eq.${id}`,
            {
                schema: PORTAL_USERS_SCHEMA,
                method: 'PATCH',
                body: payload
            }
        );
        const row = Array.isArray(updated) ? updated[0] : updated;
        await logActivity({
            username: req.user.Username,
            name: req.user.Name,
            type: 'user_management',
            details: `Updated unbilled month #${id}: ${payload.label}`
        });
        res.json({ status: 'success', month: mapUnbilledMonthRow(row) });
    } catch (err) {
        console.error('[important-sheets] update failed:', err.message);
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Delete unbilled month (admin only)
app.delete('/api/important-sheets/unbilled/:id', requireSheetsEditor, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ status: 'error', message: 'Invalid month id.' });
        }
        await querySupabase(`${UNBILLED_MONTHS_TABLE}?id=eq.${id}`, {
            schema: PORTAL_USERS_SCHEMA,
            method: 'DELETE',
            prefer: 'return=minimal'
        });
        await logActivity({
            username: req.user.Username,
            name: req.user.Name,
            type: 'user_management',
            details: `Deleted unbilled month #${id}`
        });
        res.json({ status: 'success' });
    } catch (err) {
        console.error('[important-sheets] delete failed:', err.message);
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// A signed session can outlive an account removal or role change.
function allowUserAdministration(req, res, users) {
    if (!loginVmEnabled_()) return true;
    if (!users.length) {
        res.status(503).json({ status: 'error', message: 'Login user list is unavailable. Try again later.' });
        return false;
    }
    const key = String(req.user.Username || '').trim().toLowerCase();
    if (key && users.some(user => user.Username.trim().toLowerCase() === key && user.role === 'admin')) return true;
    res.status(403).json({ status: 'error', message: 'Admin access required.' });
    return false;
}

// Docket exports are read directly from the VM with a single-use, office-limited ticket.
async function docketRequest(req, res) {
    res.set('Cache-Control', 'private, no-store');
    const publish = req.method === 'POST';
    const production = process.env.VERCEL_ENV === 'production' && req.hostname === 'mzo-reports.vercel.app';
    const enabled = process.env.DOCKET_DIRECT_ENABLED ?? (production && loginVmEnabled_() ? '1' : '0');
    if (enabled !== '1') {
        return res.status(publish ? 403 : 200).json({ enabled: false, direct: false, canUpload: false });
    }
    try {
        if (!loginVmEnabled_()) throw Error();
        const users = await fetchPortalUsersFromVm();
        const user = users.find(u => u.Username === req.user?.Username);
        if (!user) return res.sendStatus(403);
        const config = require('./config/zones.json');
        const zoneCode = String(user.zone_code || '').trim().toLowerCase();
        const zone = user.zone_id || (zoneCode ? Object.keys(config.zones).find(id => {
            const z = config.zones[id];
            const zPrefix = String(z.codePrefix || '').toLowerCase();
            return [id, z.shortName, z.name, zPrefix, zPrefix ? zPrefix + '00000' : '']
                .some(v => v && v.toLowerCase() === zoneCode);
        }) : config.defaultZone);
        if (!Object.hasOwn(config.zones, zone)) return res.sendStatus(403);
        const scope = require('./mzo_scope')({ ...user, zone_id: zone }, config).getScope();
        const admin = isPortalAdmin_(user);
        const codes = [];
        const matches = (value, names) => !value || names.some(n => n && String(n).toLowerCase() === String(value).trim().toLowerCase());
        for (const [region, r] of Object.entries(config.zones[zone].regions)) {
            const regNames = [region, region + ' region', r.prefix, r.prefix ? r.prefix + '0000' : '', ...(r.aliases || [])];
            if (!admin && !matches(user.region_code, regNames)) continue;
            for (const [division, d] of Object.entries(r.divisions)) {
                const divNames = [division, division + ' division', d.prefix, d.prefix ? d.prefix + '000' : ''];
                if (!admin && !matches(user.division_code, divNames)) continue;
                for (const c of d.cccs) {
                    const cccNames = [c.name, c.name + ' ccc', ...c.codes];
                    if (!admin && !matches(user.ccc_code, cccNames)) continue;
                    for (const code of c.codes) {
                        if (scope.unscoped || scope.codes.has(code) || scope.prefixes.some(prefix => code.startsWith(prefix))) codes.push(code);
                    }
                }
            }
            // Include Regional Office bulk consumer code (e.g. 6610000, 6620000, 6630000) for zone/region scope.
            const regBulkCode = r.prefix ? String(r.prefix) + '0000' : '';
            if (regBulkCode && /^\d{7}$/.test(regBulkCode)) {
                const regAllowed = admin || (
                    !user.division_code &&
                    (!user.ccc_code || matches(user.ccc_code, [regBulkCode, region + ' Regional Office', region + ' Bulk']))
                );
                if (regAllowed && (scope.unscoped || scope.codes.has(regBulkCode) || scope.prefixes.some(prefix => regBulkCode.startsWith(prefix)))) {
                    codes.push(regBulkCode);
                }
            }
        }
        if (!codes.length) return res.sendStatus(403);
        const full = scope.unscoped && (admin || !(user.region_code || user.division_code || user.ccc_code));
        if (scope.unscoped && !full) return res.sendStatus(403);
        const canUpload = admin || flagAuthoYes_(user['docket-upload-autho']);
        if (publish && !canUpload) return res.sendStatus(403);
        const payload = { zone, codes, full, action: publish ? 'publish' : 'meta', download: !publish && req.query.download === '1' };
        const scopeId = crypto.createHash('sha256').update(JSON.stringify([user.Username, zone, codes, full])).digest('hex');
        if (publish) {
            if (req.body.scopeId !== scopeId) return res.status(409).json({ message: 'Office access changed. Reload before publishing.' });
            const { text, reportDate, expected } = req.body;
            try { require('./lib/mzo_docket_upload').validate(text, reportDate, codes); }
            catch (error) { return res.status(400).json({ message: error.message }); }
            Object.assign(payload, { text, reportDate, expected, confirmOmitted: req.body.confirmOmitted });
        }
        const response = await fetch(loginVmBaseUrl_() + '/api/zones-vm/docket', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
            headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': loginVmSecret_() },
            body: JSON.stringify(payload)
        });
        const result = await response.json();
        if (response.status === 409) return res.status(409).json({ message: result.message });
        if (!response.ok || result.status !== 'success') throw Error();
        if (!canUpload) delete result.occupied;
        const owner = JSON.stringify([user.Username, user.role, user.zone_id, user.zone_code,
            user.region_code, user.division_code, user.ccc_code, user['nsc-autho']]);
        return res.json({ ...result, owner: result.ticket ? owner : undefined,
            scopeId, canUpload, full, codes: canUpload ? codes : undefined,
            readUrl: result.ticket ? loginVmBaseUrl_() + '/api/zones-vm/docket/read' : undefined });
    } catch {
        return res.status(503).json({ message: 'Docket service unavailable. Refresh before trying again.' });
    }
}
app.get('/api/docket/meta', docketRequest);
app.post('/api/docket/publish', docketRequest);

// 1. GET all users
app.get('/api/admin/users', requireAdmin, async (req, res) => {
    try {
        const users = await getLoginCredentials();
        if (!allowUserAdministration(req, res, users)) return;
        const pinHealth = { hashed: 0, legacy_plaintext: 0, blank: 0, unrecognized: 0 };
        const safeUsers = (users || []).map((user) => {
            const pinStatus = pinStorageStatus(user && user.PIN);
            pinHealth[pinStatus]++;
            return { ...portalUserForClient(user), pin_status: pinStatus };
        });
        res.json({ status: 'success', users: safeUsers, pinHealth });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// 2. CREATE a user
app.post('/api/admin/users/create', requireAdmin, async (req, res) => {
    try {
        const { Username, PIN, Name, role, ...otherFields } = req.body;
        
        if (!Username || !PIN) {
            return res.status(400).json({ status: 'error', message: 'Username and PIN are required.' });
        }
        
        const users = await getLoginCredentials({ forceRefresh: true });
        if (!allowUserAdministration(req, res, users)) return;
        const exists = users.some(u => u.Username && u.Username.toLowerCase() === Username.trim().toLowerCase());
        if (exists) {
            return res.status(400).json({ status: 'error', message: 'Username already exists.' });
        }
        
        const newUser = {
            Username: Username.trim(),
            PIN: PIN.trim(),
            LastLogin: '',
            Name: Name ? Name.trim() : '',
            role: role ? role.trim() : '',
            'dtr-autho': '',
            'ss-autho': '',
            'dd-autho': '',
            'nsc-autho': '',
            'nsc-upload-autho': '',
            'stock-upload-autho': '',
            'stock-allot-autho': '',
            'stock-cancel-autho': '',
            'defective-upload-autho': '',
            'disconnection-sync-autho': '',
            'pending-mc-sync-autho': '',
            'capex-upload-autho': '',
            'eoffice-upload-autho': '',
            'unbilled-upload-autho': '',
            'cmo-upload-autho': '',
            'loss-upload-autho': '',
            'load-ext-sync-autho': '',
            'si-autho': '',
            'si-divisions': '',
            'sheets-autho': '',
            zone_code: '',
            region_code: '',
            division_code: '',
            ccc_code: '',
            ...otherFields
        };

        const dbRow = clientUserToPortal(newUser);
        let saved = newUser;
        if (loginVmEnabled_()) {
            const insertedVm = await writePortalUserToVm_('create', { user: dbRow });
            saved = insertedVm.user ? portalUserToClient(insertedVm.user) : newUser;
        } else {
            const inserted = await insertPortalUserWithFallback(dbRow);
            saved = Array.isArray(inserted) && inserted[0]
                ? portalUserToClient(inserted[0])
                : newUser;
        }
        
        await initializeLocalUsers();
        
        await logActivity({
            username: req.user.Username,
            name: req.user.Name,
            type: 'user_management',
            details: `Created user account: ${Username}`
        });
        
        res.json({ status: 'success', message: 'User created successfully.', user: portalUserForClient(saved) });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

async function patchPortalUserWithFallback(username, dbRow) {
    let payload = { ...dbRow };
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            return await querySupabase(
                `${PORTAL_USERS_TABLE}?username=eq.${encodeURIComponent(username)}`,
                {
                    schema: PORTAL_USERS_SCHEMA,
                    method: 'PATCH',
                    body: payload
                }
            );
        } catch (err) {
            const m = err.message && err.message.match(/Could not find the '([^']+)' column/i);
            if (m && m[1] && payload[m[1]] !== undefined) {
                console.warn(`[Portal Users] DB table missing column '${m[1]}' - omitting from patch and retrying...`);
                delete payload[m[1]];
                continue;
            }
            throw err;
        }
    }
}

async function insertPortalUserWithFallback(dbRow) {
    let payload = { ...dbRow };
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            return await querySupabase(PORTAL_USERS_TABLE, {
                schema: PORTAL_USERS_SCHEMA,
                method: 'POST',
                body: payload
            });
        } catch (err) {
            const m = err.message && err.message.match(/Could not find the '([^']+)' column/i);
            if (m && m[1] && payload[m[1]] !== undefined) {
                console.warn(`[Portal Users] DB table missing column '${m[1]}' - omitting from insert and retrying...`);
                delete payload[m[1]];
                continue;
            }
            throw err;
        }
    }
}

// 3. UPDATE a user
app.post('/api/admin/users/update', requireAdmin, async (req, res) => {
    try {
        const updatedUser = req.body;
        const { Username } = updatedUser;
        
        if (!Username) {
            return res.status(400).json({ status: 'error', message: 'Username is required.' });
        }
        
        const users = await getLoginCredentials({ forceRefresh: true });
        if (!allowUserAdministration(req, res, users)) return;
        const idx = users.findIndex(u => u.Username && u.Username.toLowerCase() === Username.trim().toLowerCase());
        if (idx === -1) {
            return res.status(404).json({ status: 'error', message: 'User not found.' });
        }
        
        const incomingPin = String(updatedUser.PIN != null ? updatedUser.PIN : '').trim();
        const merged = {
            ...users[idx],
            ...updatedUser,
            Username: users[idx].Username, // Username cannot be changed
            PIN: incomingPin ? incomingPin : users[idx].PIN
        };

        const dbRow = clientUserToPortal(merged);
        delete dbRow.username; // do not patch username
        if (loginVmEnabled_()) {
            await writePortalUserToVm_('update', {
                user: Object.assign({ username: users[idx].Username }, dbRow)
            });
        } else {
            await patchPortalUserWithFallback(users[idx].Username, dbRow);
        }
        
        await initializeLocalUsers();
        
        await logActivity({
            username: req.user.Username,
            name: req.user.Name,
            type: 'user_management',
            details: `Updated user account: ${Username}`
        });
        
        res.json({ status: 'success', message: 'User updated successfully.', user: portalUserForClient(merged) });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// 4. DELETE a user
app.post('/api/admin/users/delete', requireAdmin, async (req, res) => {
    try {
        const { Username } = req.body;
        
        if (!Username) {
            return res.status(400).json({ status: 'error', message: 'Username is required.' });
        }
        
        const users = await getLoginCredentials({ forceRefresh: true });
        if (!allowUserAdministration(req, res, users)) return;
        const target = users.find(u => u.Username && u.Username.toLowerCase() === Username.trim().toLowerCase());
        
        if (!target) {
            return res.status(404).json({ status: 'error', message: 'User not found.' });
        }

        if (loginVmEnabled_()) {
            await writePortalUserToVm_('delete', { username: target.Username });
        } else {
            await querySupabase(
                `${PORTAL_USERS_TABLE}?username=eq.${encodeURIComponent(target.Username)}`,
                {
                    schema: PORTAL_USERS_SCHEMA,
                    method: 'DELETE',
                    prefer: 'return=minimal'
                }
            );
        }
        
        await initializeLocalUsers();
        
        await logActivity({
            username: req.user.Username,
            name: req.user.Name,
            type: 'user_management',
            details: `Deleted user account: ${Username}`
        });
        
        res.json({ status: 'success', message: 'User deleted successfully.' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// 5. GET logs (Supabase mzo_insight.activity_logs)
app.get('/api/admin/logs', requireAdmin, async (req, res) => {
    try {
        const days = Math.min(Math.max(parseInt(req.query.days, 10) || 0, 0), 30);
        const sinceIso = days
            ? new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
            : '';
        if (useVmLogs_()) {
            try {
                const logs = await fetchActivityLogsFromVm_({ limit: days ? 5000 : 2000, since: sinceIso });
                if (!days) globalCachedLogs = logs;
                return res.json({ status: 'success', logs, source: 'oracle_vm' });
            } catch (vmErr) {
                if (loginVmEnabled_()) return res.status(503).json({ status: 'error', message: 'Activity history is unavailable.' });
                console.warn('[Activity Log] Oracle VM read failed, falling back:', vmErr.message);
            }
        }
        try {
            const logs = await fetchActivityLogsFromSupabase(days ? 5000 : 2000, sinceIso);
            if (!days) globalCachedLogs = logs;
            return res.json({ status: 'success', logs });
        } catch (sbErr) {
            console.warn('[Activity Log] Supabase read failed, trying local cache:', sbErr.message);
        }

        if (globalCachedLogs === null) {
            if (fs.existsSync(LOGS_FILE)) {
                try {
                    globalCachedLogs = JSON.parse(fs.readFileSync(LOGS_FILE, 'utf-8'));
                } catch (e) {
                    globalCachedLogs = [];
                }
            } else {
                globalCachedLogs = [];
            }
        }
        res.json({ status: 'success', logs: globalCachedLogs || [] });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Signed-in user's own report visits, last 15 days (home "Often used")
app.get('/api/me/visits', async (req, res) => {
    try {
        const username = String((req.user && (req.user.Username || req.user.username)) || '').trim();
        if (!username) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
        const since = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
        let rows = null;
        if (useVmLogs_()) {
            try {
                rows = await fetchActivityLogsFromVm_({ username, type: 'page_visit', since, limit: 5000 });
            } catch (vmErr) {
                if (loginVmEnabled_()) return res.status(503).json({ status: 'error', message: 'Activity history is unavailable.' });
                console.warn('[Me Visits] Oracle VM read failed, falling back:', vmErr.message);
            }
        }
        if (!Array.isArray(rows)) {
            const query = `${ACTIVITY_LOGS_TABLE}?select=details&username=eq.${encodeURIComponent(username)}&type=eq.page_visit&timestamp=gte.${encodeURIComponent(since)}&order=timestamp.desc&limit=5000`;
            rows = await querySupabase(query, { schema: PORTAL_USERS_SCHEMA });
        }
        const counts = new Map();
        (Array.isArray(rows) ? rows : []).forEach((row) => {
            const details = String(row.details || '');
            const raw = details.replace(/^Visited page:\s*/i, '').split('?')[0];
            let path = raw.replace(/^\/+/, '');
            if (path === '' || path === 'index.html') return;
            if (/^(login|offline|admin|admin_users|sheet_links|sheet_open)\.html$/i.test(path)) return;
            path = path.toLowerCase();
            counts.set(path, (counts.get(path) || 0) + 1);
        });
        const pages = Array.from(counts.entries())
            .map(([path, count]) => ({ path, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 8);
        res.json({ status: 'success', days: 15, pages });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6. Refresh portal users from the configured source (legacy path name kept for admin UI)
app.post('/api/admin/sync', requireAdmin, async (req, res) => {
    try {
        const users = await initializeLocalUsers();
        if (!allowUserAdministration(req, res, users)) return;
        res.json({
            status: 'success',
            message: loginVmEnabled_()
                ? `Synced ${users.length} users from the Oracle VM login store.`
                : `Synced ${users.length} users from ${PORTAL_USERS_SCHEMA}.${PORTAL_USERS_TABLE}. Login uses Supabase as source of truth.`,
            count: users.length
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6.45. Expose endpoint to return substations CSV from Supabase (Google Sheet fallback)
app.get('/api/power-map/data', async (req, res) => {
    const sendCsv = (csvBody) => sendDatasetCsv_(req, res, csvBody);

    try {
        // Prefer Supabase when the table exists and has rows
        let substations = null;
        let supabaseError = null;
        try {
            substations = await querySupabase(POWER_MAP_TABLE + '?select=*&limit=5000');
        } catch (sbErr) {
            supabaseError = sbErr;
            console.warn('[Power Map Data] Supabase unavailable:', sbErr.message);
        }

        if (Array.isArray(substations) && substations.length > 0) {
            const columns = [
                "Region", "Division", "Substation", "MVA", "LATITUDE", "LONGITUDE",
                "Connected to", "Colour", "RL", "LineStyle", "Para-1", "Para-2", "Para-3",
                "Comment", "Symbol", "SymbolSize", "LegendText", "LegendSymbol",
                "LegendColour", "Remarks", "ConductorSize", "PeakLoad"
            ];

            const validSubstations = substations.filter(row =>
                row.Substation &&
                String(row.Substation).trim().length > 0 &&
                row.LATITUDE &&
                row.LONGITUDE
            );

            const csvRows = [columns.join(',')];
            validSubstations.forEach(row => {
                const values = columns.map(col => {
                    const val = row[col];
                    let cleanVal = val !== undefined && val !== null ? String(val) : '';
                    if (cleanVal.includes(',') || cleanVal.includes('"') || cleanVal.includes('\n')) {
                        cleanVal = `"${cleanVal.replace(/"/g, '""')}"`;
                    }
                    return cleanVal;
                });
                csvRows.push(values.join(','));
            });

            return sendCsv(csvRows.join('\n'));
        }

        // Fallback: published Google Sheet (used when Supabase table is missing/empty)
        console.warn('[Power Map Data] Falling back to Google Sheet CSV'
            + (supabaseError ? ` (reason: ${supabaseError.message})` : ' (empty Supabase result)'));
        const csvText = await fetchSheet(POWER_MAP_SHEET_CSV_URL);
        if (!csvText || !String(csvText).trim()) {
            return sendCsv('Region,Division,Substation,MVA,LATITUDE,LONGITUDE\n');
        }
        return sendCsv(csvText);
    } catch (err) {
        console.error("[Power Map Data] Error fetching network data:", err.message);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.status(500).json({
            status: 'error',
            message: 'Error fetching substations: ' + err.message
        });
    }
});

app.get('/api/power-map/meta', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    let version = '';
    let rows = 0;
    try {
        const latest = await querySupabase(
            POWER_MAP_TABLE + '?select=updated_at&order=updated_at.desc&limit=1'
        );
        const row = Array.isArray(latest) && latest[0] ? latest[0] : latest;
        version = String((row && row.updated_at) || '').trim();
        const counted = await querySupabase(POWER_MAP_TABLE + '?select=Substation');
        rows = Array.isArray(counted) ? counted.length : 0;
        if (!version && rows) version = 'rows:' + rows;
    } catch (e) {
        console.warn('[Power Map meta]', e.message);
    }
    res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
    return res.json({
        status: 'success',
        version: version || null,
        rows,
        csvUrl: POWER_MAP_SHEET_CSV_URL
    });
});

// 6.5. Edit sheet row (Power Map Admin Edit - Supabase Table version)
app.post('/api/admin/edit-sheet-row', async (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    try {
        const { rowKeyColumn, rowKeyValue, columnName, newValue, connectionTarget } = req.body;
        
        if (!rowKeyColumn || !rowKeyValue || !columnName) {
            return res.status(400).json({ status: 'error', message: 'Missing required parameters.' });
        }

        // Check permission if not super admin
        if (req.user.role !== 'admin') {
            const records = await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(rowKeyValue)}&select=*`);
            if (!records || records.length === 0) {
                return res.status(404).json({ status: 'error', message: 'Substation not found.' });
            }
            const record = records[0];
            
            const userDiv = (req.user.division_code || '').trim().toLowerCase();
            const userReg = (req.user.region_code || '').trim().toLowerCase();
            const recordDiv = (record.Division || '').trim().toLowerCase();
            const recordReg = (record.Region || '').trim().toLowerCase();
            
            const hasAccess = (userDiv && recordDiv === userDiv) || (userReg && recordReg === userReg);
            if (!hasAccess) {
                return res.status(403).json({ status: 'error', message: 'Forbidden: You do not have edit permission for this jurisdiction.' });
            }
            
            // Route to suggestions
            const suggestion = {
                type: 'edit_substation',
                substation: rowKeyValue,
                column_name: columnName,
                connection_target: connectionTarget || null,
                proposed_value: newValue,
                suggested_by: req.user.Username,
                suggested_by_name: req.user.Name || req.user.Username,
                status: 'pending'
            };
            
            await querySupabase(POWER_MAP_CORRECTIONS_TABLE, {
                method: 'POST',
                body: suggestion
            });
            
            return res.json({ status: 'success', isSuggestion: true, message: 'Edit submitted as suggested correction. Pending Admin approval.' });
        }

        let finalValue = newValue;

        // Handle colon-separated connection modifications
        if (connectionTarget) {
            // Fetch the existing record to retrieve its connections arrays
            const records = await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(rowKeyValue)}&select=*`);
            if (!records || records.length === 0) {
                return res.status(404).json({ status: 'error', message: `Substation '${rowKeyValue}' not found.` });
            }
            const record = records[0];
            
            const connStr = record["Connected to"] || '';
            const conns = connStr.split(':').map(s => s.trim().toLowerCase());
            
            const targetIdx = conns.indexOf(connectionTarget.trim().toLowerCase());
            if (targetIdx === -1) {
                return res.status(400).json({ status: 'error', message: `Connection target '${connectionTarget}' not found.` });
            }

            const currentValStr = record[columnName] || '';
            const vals = currentValStr.split(':').map(s => s.trim());
            while (vals.length < conns.length) {
                vals.push("");
            }
            vals[targetIdx] = newValue;
            finalValue = vals.join(" : ");
        }

        // Patch the column value in Supabase
        const patchBody = {};
        patchBody[columnName] = finalValue;
        
        await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(rowKeyValue)}`, {
            method: 'PATCH',
            body: patchBody
        });

        return res.json({ status: 'success', message: 'Database row updated successfully.' });
    } catch (err) {
        console.error("[Admin Edit] Error updating Supabase row:", err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6.6. Append sheet row (Power Map Admin Add Substation - Supabase version)
app.post('/api/admin/append-sheet-row', async (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    try {
        const { rowData } = req.body;
        
        if (!rowData) {
            return res.status(400).json({ status: 'error', message: 'Missing rowData.' });
        }

        // Check permission if not super admin
        if (req.user.role !== 'admin') {
            const userDiv = (req.user.division_code || '').trim().toLowerCase();
            const userReg = (req.user.region_code || '').trim().toLowerCase();
            const targetDiv = (rowData.Division || '').trim().toLowerCase();
            const targetReg = (rowData.Region || '').trim().toLowerCase();
            
            const hasAccess = (userDiv && targetDiv === userDiv) || (userReg && targetReg === userReg);
            if (!hasAccess) {
                return res.status(403).json({ status: 'error', message: 'Forbidden: You cannot create a substation outside your jurisdiction.' });
            }
            
            const suggestion = {
                type: 'add_substation',
                substation: rowData.Substation,
                proposed_value: JSON.stringify(rowData),
                suggested_by: req.user.Username,
                suggested_by_name: req.user.Name || req.user.Username,
                status: 'pending'
            };
            
            await querySupabase(POWER_MAP_CORRECTIONS_TABLE, {
                method: 'POST',
                body: suggestion
            });
            
            return res.json({ status: 'success', isSuggestion: true, message: 'Substation creation submitted for Admin approval.' });
        }
        
        // Build payload matching exact columns in Supabase (all 22 columns)
        const payload = {
            "Substation": rowData.Substation || '',
            "Region": rowData.Region || '',
            "Division": rowData.Division || '',
            "MVA": rowData.MVA || '',
            "LATITUDE": rowData.LATITUDE || '',
            "LONGITUDE": rowData.LONGITUDE || '',
            "Connected to": rowData["Connected to"] || '',
            "Colour": rowData.Colour || '',
            "RL": rowData.RL || '',
            "LineStyle": rowData.LineStyle || 'solid',
            "Para-1": rowData["Para-1"] || '',
            "Para-2": rowData["Para-2"] || '',
            "Para-3": rowData["Para-3"] || '',
            "Comment": rowData.Comment || 'black',
            "Symbol": rowData.Symbol || '⚡',
            "SymbolSize": rowData.SymbolSize ? parseInt(rowData.SymbolSize, 10) : 18,
            "LegendText": rowData.LegendText || '',
            "LegendSymbol": rowData.LegendSymbol || '',
            "LegendColour": rowData.LegendColour || '',
            "Remarks": rowData.Remarks || '',
            "ConductorSize": rowData.ConductorSize || '',
            "PeakLoad": rowData.PeakLoad || ''
        };

        console.log(`[Admin Add Substation] Appending row to Supabase:`, payload);
        
        await querySupabase(POWER_MAP_TABLE, {
            method: 'POST',
            body: payload
        });
        
        return res.json({ status: 'success', message: 'Substation appended successfully.' });
    } catch (err) {
        console.error("[Admin Add Substation] Error appending to Supabase:", err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6.7. Add connection (Power Map Admin Add Connection - Supabase version)
app.post('/api/admin/add-connection', async (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    try {
        const { sourceSubstation, targetSubstation, rl, conductorSize, peakLoad } = req.body;
        
        if (!sourceSubstation || !targetSubstation) {
            return res.status(400).json({ status: 'error', message: 'Missing sourceSubstation or targetSubstation.' });
        }

        // Check permission if not super admin
        if (req.user.role !== 'admin') {
            const records = await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(sourceSubstation)}&select=*`);
            if (!records || records.length === 0) {
                return res.status(404).json({ status: 'error', message: 'Source Substation not found.' });
            }
            const record = records[0];
            
            const userDiv = (req.user.division_code || '').trim().toLowerCase();
            const userReg = (req.user.region_code || '').trim().toLowerCase();
            const recordDiv = (record.Division || '').trim().toLowerCase();
            const recordReg = (record.Region || '').trim().toLowerCase();
            
            const hasAccess = (userDiv && recordDiv === userDiv) || (userReg && recordReg === userReg);
            if (!hasAccess) {
                return res.status(403).json({ status: 'error', message: 'Forbidden: You do not have connection edit permissions for this jurisdiction.' });
            }
            
            const connDetails = { rl, conductorSize, peakLoad };
            const suggestion = {
                type: 'add_connection',
                substation: sourceSubstation,
                connection_target: targetSubstation,
                proposed_value: JSON.stringify(connDetails),
                suggested_by: req.user.Username,
                suggested_by_name: req.user.Name || req.user.Username,
                status: 'pending'
            };
            
            await querySupabase(POWER_MAP_CORRECTIONS_TABLE, {
                method: 'POST',
                body: suggestion
            });
            
            return res.json({ status: 'success', isSuggestion: true, message: 'Feeder connection submitted for Admin approval.' });
        }
        
        // Fetch the source record to retrieve its connections arrays
        const records = await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(sourceSubstation)}&select=*`);
        if (!records || records.length === 0) {
            return res.status(404).json({ status: 'error', message: `Source Substation '${sourceSubstation}' not found.` });
        }
        const record = records[0];

        const currentConns = (record["Connected to"] || '').toString().trim();
        const nextConns = currentConns ? currentConns + " : " + targetSubstation : targetSubstation;

        const currentRl = (record["RL"] || '').toString().trim();
        const nextRl = currentRl ? currentRl + " : " + (rl || "") : (rl || "");

        const currentCond = (record["ConductorSize"] || '').toString().trim();
        const nextCond = currentCond ? currentCond + " : " + (conductorSize || "") : (conductorSize || "");

        const currentLoad = (record["PeakLoad"] || '').toString().trim();
        const nextLoad = currentLoad ? currentLoad + " : " + (peakLoad || "") : (peakLoad || "");

        // Patch connection details back to Supabase
        const patchBody = {
            "Connected to": nextConns,
            "RL": nextRl,
            "ConductorSize": nextCond,
            "PeakLoad": nextLoad
        };

        console.log(`[Admin Add Connection] Updating feeder connection in Supabase:`, patchBody);
        
        await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(sourceSubstation)}`, {
            method: 'PATCH',
            body: patchBody
        });

        return res.json({ status: 'success', message: 'Connection added successfully.' });
    } catch (err) {
        console.error("[Admin Add Connection] Error adding connection to Supabase:", err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6.47. Expose public list of pending corrections
app.get('/api/power-map/pending-corrections', async (req, res) => {
    try {
        const corrections = await querySupabase(POWER_MAP_CORRECTIONS_TABLE + "?status=eq.pending&select=*");
        return res.json({ status: 'success', data: corrections || [] });
    } catch (err) {
        console.error("[Pending Corrections] Error fetching:", err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6.48. Expose list of pending corrections for Admin
app.get('/api/admin/pending-corrections', requireAdmin, async (req, res) => {
    try {
        const corrections = await querySupabase(POWER_MAP_CORRECTIONS_TABLE + "?status=eq.pending&select=*");
        return res.json({ status: 'success', data: corrections || [] });
    } catch (err) {
        console.error("[Admin Pending Corrections] Error fetching:", err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6.49. Approve a suggested correction
app.post('/api/admin/approve-correction', requireAdmin, async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) {
            return res.status(400).json({ status: 'error', message: 'Missing suggestion ID.' });
        }
        
        // Fetch the correction details
        const corrections = await querySupabase(`${POWER_MAP_CORRECTIONS_TABLE}?id=eq.${id}&select=*`);
        if (!corrections || corrections.length === 0) {
            return res.status(404).json({ status: 'error', message: 'Suggested correction not found.' });
        }
        const proposal = corrections[0];
        
        console.log(`[Admin Approve] Processing proposal ID: ${id}, type: ${proposal.type}`);
        
        if (proposal.type === 'edit_substation') {
            // Apply edit to substations
            let finalValue = proposal.proposed_value;
            
            if (proposal.connection_target) {
                // Connection cell list edit (colon-separated)
                const records = await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(proposal.substation)}&select=*`);
                if (!records || records.length === 0) throw new Error(`Target Substation '${proposal.substation}' not found.`);
                const record = records[0];
                
                const connStr = record["Connected to"] || '';
                const conns = connStr.split(':').map(s => s.trim().toLowerCase());
                const targetIdx = conns.indexOf(proposal.connection_target.trim().toLowerCase());
                if (targetIdx === -1) throw new Error(`Connection target '${proposal.connection_target}' not found.`);
                
                const currentValStr = record[proposal.column_name] || '';
                const vals = currentValStr.split(':').map(s => s.trim());
                while (vals.length < conns.length) {
                    vals.push("");
                }
                vals[targetIdx] = proposal.proposed_value;
                finalValue = vals.join(" : ");
            }
            
            const patchBody = {};
            patchBody[proposal.column_name] = finalValue;
            
            await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(proposal.substation)}`, {
                method: 'PATCH',
                body: patchBody
            });
            
        } else if (proposal.type === 'add_substation') {
            // Parse rowData from proposed_value
            const rowData = JSON.parse(proposal.proposed_value);
            
            await querySupabase(POWER_MAP_TABLE, {
                method: 'POST',
                body: rowData
            });
            
        } else if (proposal.type === 'add_connection') {
            // Parse connection fields
            const connDetails = JSON.parse(proposal.proposed_value);
            
            const records = await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(proposal.substation)}&select=*`);
            if (!records || records.length === 0) throw new Error(`Source Substation '${proposal.substation}' not found.`);
            const record = records[0];
            
            const currentConns = (record["Connected to"] || '').toString().trim();
            const nextConns = currentConns ? currentConns + " : " + proposal.connection_target : proposal.connection_target;

            const currentRl = (record["RL"] || '').toString().trim();
            const nextRl = currentRl ? currentRl + " : " + (connDetails.rl || "") : (connDetails.rl || "");

            const currentCond = (record["ConductorSize"] || '').toString().trim();
            const nextCond = currentCond ? currentCond + " : " + (connDetails.conductorSize || "") : (connDetails.conductorSize || "");

            const currentLoad = (record["PeakLoad"] || '').toString().trim();
            const nextLoad = currentLoad ? currentLoad + " : " + (connDetails.peakLoad || "") : (connDetails.peakLoad || "");

            const patchBody = {
                "Connected to": nextConns,
                "RL": nextRl,
                "ConductorSize": nextCond,
                "PeakLoad": nextLoad
            };
            
            await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(proposal.substation)}`, {
                method: 'PATCH',
                body: patchBody
            });
        }
        
        // Delete the suggestion or mark as approved
        await querySupabase(`${POWER_MAP_CORRECTIONS_TABLE}?id=eq.${id}`, {
            method: 'DELETE'
        });
        
        // Log activity
        await logActivity({
            username: req.user.Username,
            name: req.user.Name || 'Super Admin',
            type: 'approve_correction',
            details: `Approved proposed change by ${proposal.suggested_by_name} for ${proposal.substation}`
        });
        
        return res.json({ status: 'success', message: 'Proposed correction approved successfully.' });
    } catch (err) {
        console.error("[Admin Approve] Error processing approval:", err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6.50. Reject a suggested correction
app.post('/api/admin/reject-correction', requireAdmin, async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) {
            return res.status(400).json({ status: 'error', message: 'Missing suggestion ID.' });
        }
        
        // Fetch suggestion to log it before deletion
        const corrections = await querySupabase(`${POWER_MAP_CORRECTIONS_TABLE}?id=eq.${id}&select=*`);
        if (!corrections || corrections.length === 0) {
            return res.status(404).json({ status: 'error', message: 'Suggested correction not found.' });
        }
        const proposal = corrections[0];
        
        // Delete the suggestion
        await querySupabase(`${POWER_MAP_CORRECTIONS_TABLE}?id=eq.${id}`, {
            method: 'DELETE'
        });
        
        // Log activity
        await logActivity({
            username: req.user.Username,
            name: req.user.Name || 'Super Admin',
            type: 'reject_correction',
            details: `Rejected proposed change by ${proposal.suggested_by_name} for ${proposal.substation}`
        });
        
        return res.json({ status: 'success', message: 'Proposed correction rejected successfully.' });
    } catch (err) {
        console.error("[Admin Reject] Error processing rejection:", err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6.8. Delete substation (Power Map Admin Delete Substation - Supabase version)
app.post('/api/admin/delete-substation', requireAdmin, async (req, res) => {
    try {
        const { substation } = req.body;
        
        if (!substation) {
            return res.status(400).json({ status: 'error', message: 'Missing substation name.' });
        }
        
        console.log(`[Admin Delete Substation] Deleting substation: ${substation}`);
        
        // 1. Delete the substation record
        await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(substation)}`, {
            method: 'DELETE'
        });
        
        // 2. Clean up references in other substations' connections
        const allRecords = await querySupabase(POWER_MAP_TABLE + '?select=*');
        for (const record of allRecords) {
            const connStr = record["Connected to"] || '';
            if (connStr) {
                const conns = connStr.split(':').map(s => s.trim());
                const lowerConns = conns.map(s => s.toLowerCase());
                const targetIdx = lowerConns.indexOf(substation.toLowerCase().trim());
                
                if (targetIdx !== -1) {
                    conns.splice(targetIdx, 1);
                    
                    const rls = (record["RL"] || '').split(':').map(s => s.trim());
                    rls.splice(targetIdx, 1);
                    
                    const conds = (record["ConductorSize"] || '').split(':').map(s => s.trim());
                    conds.splice(targetIdx, 1);
                    
                    const loads = (record["PeakLoad"] || '').split(':').map(s => s.trim());
                    loads.splice(targetIdx, 1);
                    
                    const patchBody = {
                        "Connected to": conns.join(" : "),
                        "RL": rls.join(" : "),
                        "ConductorSize": conds.join(" : "),
                        "PeakLoad": loads.join(" : ")
                    };
                    
                    await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(record.Substation)}`, {
                        method: 'PATCH',
                        body: patchBody
                    });
                }
            }
        }
        
        return res.json({ status: 'success', message: 'Substation and all associated line connections deleted successfully.' });
    } catch (err) {
        console.error("[Admin Delete Substation] Error deleting substation:", err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// 6.9. Delete feeder connection (Power Map Admin Delete Connection - Supabase version)
app.post('/api/admin/delete-connection', requireAdmin, async (req, res) => {
    try {
        const { source, target } = req.body;
        
        if (!source || !target) {
            return res.status(400).json({ status: 'error', message: 'Missing source or target substation.' });
        }
        
        console.log(`[Admin Delete Connection] Deleting connection from ${source} to ${target}`);
        
        const records = await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(source)}&select=*`);
        if (!records || records.length === 0) {
            return res.status(404).json({ status: 'error', message: `Source substation '${source}' not found.` });
        }
        const record = records[0];
        
        const connStr = record["Connected to"] || '';
        const conns = connStr.split(':').map(s => s.trim());
        const lowerConns = conns.map(s => s.toLowerCase());
        const targetIdx = lowerConns.indexOf(target.toLowerCase().trim());
        
        if (targetIdx === -1) {
            return res.status(400).json({ status: 'error', message: `Feeder connection to '${target}' not found.` });
        }
        
        conns.splice(targetIdx, 1);
        
        const rls = (record["RL"] || '').split(':').map(s => s.trim());
        rls.splice(targetIdx, 1);
        
        const conds = (record["ConductorSize"] || '').split(':').map(s => s.trim());
        conds.splice(targetIdx, 1);
        
        const loads = (record["PeakLoad"] || '').split(':').map(s => s.trim());
        loads.splice(targetIdx, 1);
        
        const patchBody = {
            "Connected to": conns.join(" : "),
            "RL": rls.join(" : "),
            "ConductorSize": conds.join(" : "),
            "PeakLoad": loads.join(" : ")
        };
        
        await querySupabase(`${POWER_MAP_TABLE}?Substation=eq.${encodeURIComponent(source)}`, {
            method: 'PATCH',
            body: patchBody
        });
        
        return res.json({ status: 'success', message: 'Feeder line connection deleted successfully.' });
    } catch (err) {
        console.error("[Admin Delete Connection] Error deleting connection:", err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

function isSecretUserField(name) {
    const key = String(name || '').trim().toLowerCase().replace(/[\s_-]/g, '');
    if (!key) return false;
    return (
        key === 'pin' ||
        key === 'password' ||
        key === 'passwd' ||
        key === 'pwd' ||
        key === 'secret' ||
        key === 'token' ||
        key.endsWith('password') ||
        key.endsWith('passwd') ||
        key.endsWith('pin')
    );
}

/** Drop PIN and other password-like columns before a row leaves the server. */
function userRowForClient(user, includeSecrets) {
    const source = user || {};
    if (includeSecrets) return source;
    const out = {};
    Object.keys(source).forEach((key) => {
        if (!isSecretUserField(key)) out[key] = source[key];
    });
    return out;
}

function csvEscapeCell(value) {
    const val = String(value == null ? '' : value);
    if (val.includes(',') || val.includes('"') || val.includes('\n')) {
        return `"${val.replace(/"/g, '""')}"`;
    }
    return val;
}

function buildUsersCsv(users, includeSecrets) {
    const rows = (users || []).map((user) => userRowForClient(user, includeSecrets));
    if (!rows.length) return '';
    const headers = [];
    rows.forEach((row) => {
        Object.keys(row).forEach((key) => {
            if (headers.indexOf(key) === -1) headers.push(key);
        });
    });
    const lines = [headers.join(',')];
    rows.forEach((row) => {
        lines.push(headers.map((header) => csvEscapeCell(row[header])).join(','));
    });
    return lines.join('\n');
}

/**
 * Login always uses getLoginCredentials. Tests may stub this loader only when
 * MZO_TEST=1 so the CSV and PIN-grant routes can be checked without Supabase.
 */
async function usersForDirectory() {
    if (process.env.MZO_TEST === '1' && typeof global.__mzoTestUsers === 'function') {
        return global.__mzoTestUsers();
    }
    return getLoginCredentials();
}

const pinGrantFailures = new Map();

function pinGrantLimited(key) {
    const now = Date.now();
    const recent = (pinGrantFailures.get(key) || []).filter((at) => now - at < 15 * 60 * 1000);
    pinGrantFailures.set(key, recent);
    return recent.length >= 8;
}

function notePinGrantFailure(key) {
    const recent = pinGrantFailures.get(key) || [];
    recent.push(Date.now());
    pinGrantFailures.set(key, recent);
}

// 7. GET local users list formatted as CSV (mirroring Google Sheets format for backwards compatibility)
// Non-admins do not receive PIN or other password-like columns. Admins keep the full row.
app.get('/api/users-csv', async (req, res) => {
    try {
        const users = await usersForDirectory();
        const includeSecrets = isPortalAdmin_(req.user);
        const csv = buildUsersCsv(users, includeSecrets);
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(csv);
    } catch (err) {
        console.error("[Users CSV] Error generating CSV:", err.message);
        res.status(500).json({ status: 'error', message: 'Something went wrong', code: 'server_error' });
    }
});

/**
 * Check one PIN on the server and return that user's grants without the PIN.
 * Peak Load and the simplified NSC page used to download every PIN from
 * /api/users-csv and compare in the browser. Hashed PINs cannot be compared
 * that way. The caller must already have a portal session.
 */
app.post('/api/auth/pin-grant', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const pin = req.body && req.body.pin != null ? String(req.body.pin).trim() : '';
    if (!pin) {
        return res.status(400).json({ status: 'error', message: 'PIN is required.' });
    }
    const who = String((req.user && (req.user.Username || req.user.username)) || '').trim().toLowerCase();
    const ip = String((req.headers['x-forwarded-for'] || req.ip || '')).split(',')[0].trim();
    const rateKey = who + '|' + ip;
    if (pinGrantLimited(rateKey)) {
        return res.status(429).json({ status: 'error', message: 'Too many attempts. Try again later.' });
    }
    try {
        const users = await usersForDirectory();
        const matched = (users || []).find((user) => user && verifyPin(pin, user.PIN));
        if (!matched) {
            notePinGrantFailure(rateKey);
            return res.status(401).json({ status: 'error', message: 'Invalid PIN.' });
        }
        pinGrantFailures.delete(rateKey);
        return res.json({ status: 'success', user: userRowForClient(matched, false) });
    } catch (err) {
        console.error('[pin-grant] lookup failed:', err.message);
        return res.status(500).json({ status: 'error', message: 'Could not check PIN.' });
    }
});

// Material Allotment → Google Apps Script (Allotments ledger tab)
function stockAllotmentScriptUrl_() {
    return (
        process.env.STOCK_ALLOTMENT_SCRIPT_URL ||
        'https://script.google.com/macros/s/AKfycbxHxa_srh1nfhDTEf1eiXeRj-u2wr7qWiki1m5QIJ7FtWsaVRBVI7kDk37jeSE7ETOz/exec'
    );
}

const STOCK_ALLOTMENT_VM_URL = String(
    process.env.STOCK_ALLOTMENT_VM_URL || ''
).trim().replace(/\/+$/, '').replace(/\/api\/stock-vm$/, '');
const STOCK_ALLOTMENT_VM_SECRET = String(process.env.STOCK_ALLOTMENT_VM_SECRET || '').trim();

function stockAllotmentVmConfigured_() {
    return STOCK_ALLOTMENT_VM_URL.length > 0 && STOCK_ALLOTMENT_VM_SECRET.length >= 32;
}

// Non-blocking Phase 2 dual-publish into Oracle VM per-zone Scoped Merge Engine (/api/zones-vm/ingest).
async function dualPublishZoneSnapshot_(dataset, csv, reportDate) {
    if (!stockAllotmentVmConfigured_() || !dataset || !csv) return null;
    try {
        const qs = new URLSearchParams({
            dataset: String(dataset).trim().toLowerCase(),
            reportDate: String(reportDate || '').trim(),
            replaceScope: 'zone'
        });
        const resp = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/ingest?' + qs.toString(), {
            method: 'POST',
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: String(csv),
            redirect: 'follow'
        });
        if (!resp.ok) {
            console.warn('[Zones VM dual-publish]', dataset, 'HTTP', resp.status);
            return null;
        }
        return await resp.json().catch(() => null);
    } catch (e) {
        console.warn('[Zones VM dual-publish]', dataset, e && e.message);
        return null;
    }
}

async function proxyStockAllotmentVm_(payload, res) {
    if (!stockAllotmentVmConfigured_()) return null;
    try {
        const response = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/stock-vm/allotments', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: JSON.stringify(payload),
            redirect: 'follow'
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.status === 'error') {
            res.status(response.ok ? 400 : response.status).json({
                status: 'error',
                error: data.error || data.message || 'VM Stock Allotment request failed.'
            });
            return true;
        }
        res.json(Object.assign({}, data, { source: 'oracle_vm_pocketbase' }));
        return true;
    } catch (err) {
        res.status(502).json({
            status: 'error',
            error: 'Oracle VM Stock Allotment bridge is unavailable.',
            detail: err.message
        });
        return true;
    }
}

function isPortalAdmin_(user) {
    if (!user) return false;
    return String(user.role || user.Role || '').trim().toLowerCase() === 'admin';
}

function flagAuthoYes_(raw) {
    const flag = String(raw || '').trim().toLowerCase();
    return ['y', 'yes', '1', 'true', 'upload', 'allot'].includes(flag);
}

function canAccessStockAllotment_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    if (flagAuthoYes_(user['stock-allot-autho'] != null ? user['stock-allot-autho'] : user.stock_allot_autho)) {
        return true;
    }
    // Legacy allowlist (until admin grants stock-allot-autho)
    const allowed = ['zm', 'aritra', 'dm1'];
    const username = String((user.Username || user.username) || '')
        .trim()
        .toLowerCase();
    const name = String((user.Name || user.name) || '')
        .trim()
        .toLowerCase();
    if (allowed.includes(username)) return true;
    return allowed.some((u) => name === u || name.startsWith(u + ' ') || name.includes(' ' + u + ' '));
}

/** Soft-cancel allotments — separate from create (stock_cancel_autho; admin also allowed). */
function canCancelStockAllotment_(user) {
    if (!user) return false;
    const role = String(user.role || '').trim().toLowerCase();
    if (role === 'admin') return true;
    return flagAuthoYes_(
        user['stock-cancel-autho'] != null ? user['stock-cancel-autho'] : user.stock_cancel_autho
    );
}

async function resolveStockUser_(req) {
    if (!req.user || !req.user.Username) return req.user || null;
    try {
        const users = await getLoginCredentials({ forceRefresh: true });
        const key = String(req.user.Username).trim().toLowerCase();
        const fresh = users.find((u) => u.Username && String(u.Username).trim().toLowerCase() === key);
        if (fresh) return fresh;
    } catch (e) {
        console.warn('[stock auth] profile refresh failed:', e.message);
    }
    return req.user;
}

function requireStockAllotmentLogin_(req, res) {
    if (!req.user) {
        res.status(401).json({ status: 'error', error: 'Please log in to view stock allotments.' });
        return false;
    }
    return true;
}

async function requireStockAllotmentAccess_(req, res) {
    if (!requireStockAllotmentLogin_(req, res)) return false;
    const user = await resolveStockUser_(req);
    if (!canAccessStockAllotment_(user)) {
        res.status(403).json({
            status: 'error',
            error: 'Creating allotments is restricted. Ask an admin to enable Stock Allot Create in User Management.'
        });
        return false;
    }
    req.user = { ...req.user, ...user };
    return true;
}

async function requireStockAllotmentCancelAccess_(req, res) {
    if (!requireStockAllotmentLogin_(req, res)) return false;
    const user = await resolveStockUser_(req);
    if (!canCancelStockAllotment_(user)) {
        res.status(403).json({
            status: 'error',
            error: 'Cancelling allotments is restricted. Ask an admin to enable Stock Allot Cancel in User Management.'
        });
        return false;
    }
    req.user = { ...req.user, ...user };
    return true;
}

/** In-memory list cache — avoids Apps Script cold-start on every View open */
let allotListCache_ = { at: 0, rows: null, source: '' };
const ALLOT_LIST_TTL_MS = 60 * 1000;

function invalidateAllotListCache_() {
    allotListCache_ = { at: 0, rows: null, source: '' };
}

function parseCsvLine_(line) {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"') {
                if (line[i + 1] === '"') {
                    cur += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                cur += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            out.push(cur);
            cur = '';
        } else {
            cur += ch;
        }
    }
    out.push(cur);
    return out;
}

function parseAllotmentCsv_(text) {
    const raw = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!raw || raw.startsWith('<')) return null;
    const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== '');
    if (lines.length < 1) return [];
    const headers = parseCsvLine_(lines[0]).map((h) => String(h || '').trim());
    if (!headers.includes('AllotmentNo')) return null;
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
        const cols = parseCsvLine_(lines[i]);
        const obj = {};
        headers.forEach((h, idx) => {
            obj[h] = cols[idx] != null ? cols[idx] : '';
        });
        if (!obj.AllotmentNo) continue;
        ['AllottedQty', 'PresentStockDiv', 'SourceStockAtAllot', 'ZoneStockAtAllot'].forEach((k) => {
            if (obj[k] === '' || obj[k] == null) return;
            const n = Number(String(obj[k]).replace(/,/g, ''));
            if (!Number.isNaN(n)) obj[k] = n;
        });
        rows.push(obj);
    }
    rows.sort((a, b) => {
        const da = String(a.Date || '');
        const db = String(b.Date || '');
        if (da !== db) return db.localeCompare(da);
        return String(b.AllotmentNo || '').localeCompare(String(a.AllotmentNo || ''));
    });
    return rows;
}

function filterAllotmentRowsLocal_(rows, payload) {
    const q = String(payload.q || payload.query || '').toLowerCase().trim();
    const allotmentNo = String(payload.allotmentNo || payload.AllotmentNo || '').toLowerCase().trim();
    const material = String(payload.material || payload.MaterialCode || '').toLowerCase().trim();
    const division = String(payload.division || payload.Division || '').toLowerCase().trim();
    const fromStore = String(payload.fromStore || payload.FromStore || '').toLowerCase().trim();
    const dateFrom = String(payload.dateFrom || payload.from || '').trim();
    const dateTo = String(payload.dateTo || payload.to || '').trim();

    return (rows || []).filter((r) => {
        const no = String(r.AllotmentNo || '').toLowerCase();
        const code = String(r.MaterialCode || '').toLowerCase();
        const desc = String(r.MaterialDescription || '').toLowerCase();
        const div = String(r.Division || '').toLowerCase();
        const from = String(r.FromStore || '').toLowerCase();
        const date = String(r.Date || '').slice(0, 10);
        const remarks = String(r.Remarks || '').toLowerCase();
        const createdBy = String(r.CreatedBy || '').toLowerCase();

        if (allotmentNo && !no.includes(allotmentNo)) return false;
        if (material && !code.includes(material) && !desc.includes(material)) return false;
        if (division && !div.includes(division)) return false;
        if (fromStore && !from.includes(fromStore)) return false;
        if (dateFrom && date && date < dateFrom) return false;
        if (dateTo && date && date > dateTo) return false;
        if (q) {
            const blob = [no, code, desc, div, from, remarks, createdBy, date].join(' ');
            if (!blob.includes(q)) return false;
        }
        return true;
    });
}

async function fetchAllotmentCsvText_() {
    const directUrl = process.env.STOCK_ALLOTMENTS_CSV_URL || '';
    if (directUrl) {
        const res = await fetch(directUrl, { redirect: 'follow' });
        if (!res.ok) throw new Error(`CSV HTTP ${res.status}`);
        return await res.text();
    }
    const scriptUrl = stockAllotmentScriptUrl_();
    const sep = scriptUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${scriptUrl}${sep}format=csv`, { redirect: 'follow' });
    if (!res.ok) throw new Error(`Apps Script CSV HTTP ${res.status}`);
    return await res.text();
}

function allotDbToClient_(row) {
    const createdAt = row.created_at || '';
    let date = String(row.date || '').trim();
    if (!date && createdAt) {
        date = allotmentCalendarDate_(createdAt);
    } else {
        date = normalizeAllotmentDate_(date, createdAt);
    }
    const statusRaw = String(row.status || 'active').trim().toLowerCase();
    const status = statusRaw === 'cancelled' ? 'cancelled' : 'active';
    return {
        AllotmentNo: row.allotment_no || '',
        Date: date,
        MovementType: row.movement_type || '',
        FromStore: row.from_store || '',
        FromPlantCode: row.from_plant_code || '',
        Division: row.division || '',
        PlantCode: row.plant_code || '',
        MaterialCode: row.material_code || '',
        MaterialDescription: row.material_description || '',
        Unit: row.unit || '',
        PresentStockDiv: row.present_stock_div,
        SourceStockAtAllot: row.source_stock_at_allot,
        ZoneStockAtAllot: row.zone_stock_at_allot,
        AllottedQty: row.allotted_qty,
        Remarks: row.remarks || '',
        CreatedBy: row.created_by || '',
        CreatedAt: createdAt,
        Status: status,
        CancelledAt: row.cancelled_at || '',
        CancelledBy: row.cancelled_by || '',
        CancelReason: row.cancel_reason || ''
    };
}

/** Calendar YYYY-MM-DD in Asia/Kolkata (allotment office timezone). */
function allotmentCalendarDate_(isoOrDate) {
    const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
    if (isNaN(d.getTime())) return '';
    try {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kolkata',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(d);
    } catch (_) {
        return d.toISOString().slice(0, 10);
    }
}

/** Accept YYYY-MM-DD or DD/MM/YYYY; fall back to createdAt / today (IST). */
function normalizeAllotmentDate_(raw, fallbackIso) {
    const s = String(raw || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const dmy = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
    if (dmy) {
        return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    }
    if (fallbackIso) {
        const fromCreated = allotmentCalendarDate_(fallbackIso);
        if (fromCreated) return fromCreated;
    }
    return allotmentCalendarDate_(new Date()) || '';
}

function allotClientToDb_(row, allotmentNo, createdBy, createdAtIso) {
    const num = (v) => {
        if (v === '' || v == null) return null;
        const n = Number(String(v).replace(/,/g, ''));
        return Number.isNaN(n) ? null : n;
    };
    const createdAt = createdAtIso || new Date().toISOString();
    return {
        allotment_no: allotmentNo,
        date: normalizeAllotmentDate_(row.Date || row.date, createdAt),
        movement_type: String(row.MovementType || row.movementType || ''),
        from_store: String(row.FromStore || row.fromStore || ''),
        from_plant_code: String(row.FromPlantCode || row.fromPlantCode || ''),
        division: String(row.Division || row.division || ''),
        plant_code: String(row.PlantCode || row.plantCode || ''),
        material_code: String(row.MaterialCode || row.materialCode || ''),
        material_description: String(row.MaterialDescription || row.materialDescription || ''),
        unit: String(row.Unit || row.unit || ''),
        present_stock_div: num(row.PresentStockDiv != null ? row.PresentStockDiv : row.presentStockDiv),
        source_stock_at_allot: num(row.SourceStockAtAllot != null ? row.SourceStockAtAllot : row.sourceStockAtAllot),
        zone_stock_at_allot: num(row.ZoneStockAtAllot != null ? row.ZoneStockAtAllot : row.zoneStockAtAllot),
        allotted_qty: num(row.AllottedQty != null ? row.AllottedQty : row.allottedQty),
        remarks: String(row.Remarks || row.remarks || ''),
        created_by: createdBy || '',
        created_at: createdAt,
        status: 'active',
        cancelled_at: null,
        cancelled_by: '',
        cancel_reason: ''
    };
}

function encodeAllotmentNoFilter_(allotmentNo) {
    // Plain URL-encoding works for values with "/".
    // Quoted eq."MZO/ALT/..." returns no rows on this PostgREST/Supabase setup.
    return encodeURIComponent(String(allotmentNo || '').trim());
}

/** Find ledger lines for one allotment_no (handles slash in MZO/ALT/…). */
async function findAllotmentDbRows_(allotmentNo) {
    const target = String(allotmentNo || '').trim();
    if (!target) return [];

    const selectCols = 'id,allotment_no,status,cancelled_by,cancelled_at';
    const attempts = [
        // Working form for this project: eq.MZO%2FALT%2F2026%2F0011
        `stock_allotments?allotment_no=eq.${encodeURIComponent(target)}&select=${selectCols}&limit=500`,
        // Alternate quoted form (kept as fallback only)
        `stock_allotments?allotment_no=eq.${encodeURIComponent('"' + target.replace(/"/g, '') + '"')}&select=${selectCols}&limit=500`,
        // Suffix match as last filter attempt
        `stock_allotments?allotment_no=like.${encodeURIComponent('*' + target.split('/').pop())}&select=${selectCols}&limit=500`
    ];

    for (const path of attempts) {
        try {
            const rows = await querySupabase(path, { schema: PORTAL_USERS_SCHEMA });
            if (!Array.isArray(rows) || !rows.length) continue;
            const exact = rows.filter((r) => String(r.allotment_no || '').trim() === target);
            if (exact.length) return exact;
            // like-suffix may over-match; ignore non-exact
        } catch (e) {
            if (/status|cancelled_at|cancelled_by|cancel_reason|42703|PGRST204/i.test(e.message || '')) {
                throw new Error(
                    'Cancel columns missing. Run scripts/alter_stock_allotments_cancel.sql in Supabase SQL Editor.'
                );
            }
            console.warn('[stock cancel] lookup attempt failed:', e.message);
        }
    }

    // Fallback: scan newest rows and match in memory
    const pageSize = 1000;
    let offset = 0;
    const matched = [];
    for (let page = 0; page < 40; page++) {
        let batch;
        try {
            batch = await querySupabase(
                `stock_allotments?select=${selectCols}&order=id.desc&limit=${pageSize}&offset=${offset}`,
                { schema: PORTAL_USERS_SCHEMA }
            );
        } catch (e) {
            if (/status|cancelled_at|cancelled_by|42703|PGRST204/i.test(e.message || '')) {
                throw new Error(
                    'Cancel columns missing. Run scripts/alter_stock_allotments_cancel.sql in Supabase SQL Editor.'
                );
            }
            throw e;
        }
        if (!Array.isArray(batch) || !batch.length) break;
        for (const r of batch) {
            if (String(r.allotment_no || '').trim() === target) matched.push(r);
        }
        if (matched.length) break;
        if (batch.length < pageSize) break;
        offset += pageSize;
    }
    if (!matched.length) {
        console.warn('[stock cancel] no rows for', target);
    }
    return matched;
}

async function cancelAllotmentInSupabase_(allotmentNo, cancelledBy, reason) {
    const no = String(allotmentNo || '').trim();
    if (!no) throw new Error('allotmentNo is required');

    const existing = await findAllotmentDbRows_(no);
    if (!Array.isArray(existing) || !existing.length) {
        throw new Error(`Allotment not found: ${no}`);
    }

    const already = existing.every(
        (r) => String(r.status || '').trim().toLowerCase() === 'cancelled'
    );
    if (already) {
        const sample = existing[0] || {};
        return {
            status: 'success',
            allotmentNo: no,
            alreadyCancelled: true,
            cancelledBy: sample.cancelled_by || cancelledBy || '',
            cancelledAt: sample.cancelled_at || '',
            linesUpdated: existing.length
        };
    }

    const ids = existing.map((r) => r.id).filter((id) => id != null);
    if (!ids.length) {
        throw new Error(`Allotment ${no} has no updatable line ids.`);
    }

    const cancelledAt = new Date().toISOString();
    const body = {
        status: 'cancelled',
        cancelled_at: cancelledAt,
        cancelled_by: String(cancelledBy || '').trim(),
        cancel_reason: String(reason || '').trim()
    };

    let patched;
    try {
        patched = await querySupabase(`stock_allotments?id=in.(${ids.join(',')})`, {
            schema: PORTAL_USERS_SCHEMA,
            method: 'PATCH',
            body,
            prefer: 'return=representation'
        });
    } catch (e) {
        if (/status|cancelled_at|cancelled_by|cancel_reason|PGRST|42703/i.test(e.message || '')) {
            throw new Error(
                'Cancel columns missing. Run scripts/alter_stock_allotments_cancel.sql in Supabase SQL Editor.'
            );
        }
        throw e;
    }

    const count = Array.isArray(patched) ? patched.length : ids.length;
    if (!count) {
        throw new Error(`Cancel did not update any lines for ${no}.`);
    }
    return {
        status: 'success',
        allotmentNo: no,
        alreadyCancelled: false,
        linesUpdated: count,
        cancelledBy: String(cancelledBy || '').trim(),
        cancelledAt
    };
}

async function nextAllotmentNoSupabase_() {
    const year = new Date().getFullYear();
    let rows = await querySupabase(`stock_allot_seq?year=eq.${year}&select=*`, {
        schema: PORTAL_USERS_SCHEMA
    });
    let seq = 1;
    if (Array.isArray(rows) && rows[0]) {
        seq = Number(rows[0].next_seq) || 1;
        await querySupabase(`stock_allot_seq?year=eq.${year}`, {
            schema: PORTAL_USERS_SCHEMA,
            method: 'PATCH',
            body: { next_seq: seq + 1 },
            prefer: 'return=minimal'
        });
    } else {
        await querySupabase('stock_allot_seq', {
            schema: PORTAL_USERS_SCHEMA,
            method: 'POST',
            body: { year, next_seq: 2 },
            prefer: 'return=minimal'
        });
    }
    const padded = String(seq).padStart(4, '0');
    return `MZO/ALT/${year}/${padded}`;
}

async function fetchAllotmentsFromSupabase_() {
    const pageSize = 1000;
    let from = 0;
    const all = [];
    while (true) {
        const batch = await querySupabase(
            `stock_allotments?select=*&order=date.desc,allotment_no.desc&limit=${pageSize}&offset=${from}`,
            { schema: PORTAL_USERS_SCHEMA }
        );
        if (!Array.isArray(batch) || !batch.length) break;
        all.push(...batch.map(allotDbToClient_));
        if (batch.length < pageSize) break;
        from += pageSize;
        if (from > 200000) break;
    }
    return all;
}

async function createAllotmentInSupabase_(payload, opts) {
    const createdBy = String(payload.createdBy || '').trim();
    const allotmentNo = await nextAllotmentNoSupabase_();
    const createdAt = new Date().toISOString();
    const omitCancel = !!(opts && opts.omitCancelFields);
    const rows = (payload.rows || []).map((r) => {
        const row = allotClientToDb_(r, allotmentNo, createdBy, createdAt);
        if (omitCancel) {
            delete row.status;
            delete row.cancelled_at;
            delete row.cancelled_by;
            delete row.cancel_reason;
        }
        return row;
    });
    const BATCH = 200;
    for (let i = 0; i < rows.length; i += BATCH) {
        await querySupabase('stock_allotments', {
            schema: PORTAL_USERS_SCHEMA,
            method: 'POST',
            body: rows.slice(i, i + BATCH),
            prefer: 'return=minimal'
        });
    }
    return {
        status: 'success',
        allotmentNo,
        inserted: rows.length,
        source: 'supabase'
    };
}

async function fetchLegacyAllotmentRowsOnly_() {
    try {
        const text = await fetchAllotmentCsvText_();
        const rows = parseAllotmentCsv_(text);
        if (Array.isArray(rows) && rows.length) {
            return {
                rows,
                source: process.env.STOCK_ALLOTMENTS_CSV_URL ? 'csv' : 'apps-script-csv'
            };
        }
    } catch (err) {
        console.warn('[stock/allotment] Legacy CSV fetch failed:', err.message);
    }

    const scriptUrl = stockAllotmentScriptUrl_();
    const upstream = await fetch(scriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'listAllotments' }),
        redirect: 'follow'
    });
    const text = await upstream.text();
    let data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        throw new Error('Legacy Apps Script returned non-JSON while listing allotments for migration.');
    }
    if (!upstream.ok || data.error || data.status === 'error') {
        throw new Error(data.error || data.message || 'Failed to list legacy allotments');
    }
    const rows = Array.isArray(data.rows) ? data.rows : [];
    return { rows, source: 'apps-script-json' };
}

function parseAllotmentSeqFromNo_(allotmentNo) {
    const m = String(allotmentNo || '').match(/MZO\/ALT\/(\d{4})\/(\d+)/i);
    if (!m) return null;
    return { year: parseInt(m[1], 10), seq: parseInt(m[2], 10) };
}

async function syncAllotmentSeqFromRows_(rows) {
    const maxByYear = {};
    (rows || []).forEach((r) => {
        const parsed = parseAllotmentSeqFromNo_(r.allotment_no || r.AllotmentNo);
        if (!parsed) return;
        maxByYear[parsed.year] = Math.max(maxByYear[parsed.year] || 0, parsed.seq);
    });
    for (const [yearStr, maxSeq] of Object.entries(maxByYear)) {
        const year = Number(yearStr);
        const next = maxSeq + 1;
        const existing = await querySupabase(`stock_allot_seq?year=eq.${year}&select=*`, {
            schema: PORTAL_USERS_SCHEMA
        });
        if (Array.isArray(existing) && existing[0]) {
            const cur = Number(existing[0].next_seq) || 1;
            if (next > cur) {
                await querySupabase(`stock_allot_seq?year=eq.${year}`, {
                    schema: PORTAL_USERS_SCHEMA,
                    method: 'PATCH',
                    body: { next_seq: next },
                    prefer: 'return=minimal'
                });
            }
        } else {
            await querySupabase('stock_allot_seq', {
                schema: PORTAL_USERS_SCHEMA,
                method: 'POST',
                body: { year, next_seq: next },
                prefer: 'return=minimal'
            });
        }
    }
    return maxByYear;
}

/**
 * One-time / idempotent import of Sheet/Apps Script allotments into Supabase.
 * Skips allotment numbers that already exist in stock_allotments.
 */
async function migrateAllotmentsFromLegacy_() {
    const legacy = await fetchLegacyAllotmentRowsOnly_();
    const legacyRows = legacy.rows || [];
    if (!legacyRows.length) {
        return {
            status: 'success',
            imported: 0,
            skippedExisting: 0,
            legacyTotal: 0,
            legacySource: legacy.source,
            message: 'No legacy allotment rows found to migrate.'
        };
    }

    const existing = await fetchAllotmentsFromSupabase_();
    const existingNos = new Set(
        (existing || []).map((r) => String(r.AllotmentNo || '').trim()).filter(Boolean)
    );

    const toInsert = [];
    let skippedExisting = 0;
    for (const r of legacyRows) {
        const no = String(r.AllotmentNo || '').trim();
        if (!no) continue;
        if (existingNos.has(no)) {
            skippedExisting += 1;
            continue;
        }
        const createdBy = String(r.CreatedBy || 'sheet-migration').trim() || 'sheet-migration';
        let createdAt = String(r.CreatedAt || '').trim();
        if (!createdAt || Number.isNaN(Date.parse(createdAt))) {
            createdAt = new Date().toISOString();
        } else {
            createdAt = new Date(createdAt).toISOString();
        }
        toInsert.push(allotClientToDb_(r, no, createdBy, createdAt));
    }

    const BATCH = 200;
    for (let i = 0; i < toInsert.length; i += BATCH) {
        await querySupabase('stock_allotments', {
            schema: PORTAL_USERS_SCHEMA,
            method: 'POST',
            body: toInsert.slice(i, i + BATCH),
            prefer: 'return=minimal'
        });
    }

    // Keep sequence ahead of both existing + newly imported numbers
    const seqMap = await syncAllotmentSeqFromRows_([...(existing || []), ...toInsert]);
    invalidateAllotListCache_();

    return {
        status: 'success',
        imported: toInsert.length,
        skippedExisting,
        legacyTotal: legacyRows.length,
        legacySource: legacy.source,
        seqByYear: seqMap,
        message:
            toInsert.length > 0
                ? `Imported ${toInsert.length} line(s) from ${legacy.source}. Skipped ${skippedExisting} already in Supabase.`
                : `Nothing new to import. ${skippedExisting} legacy line(s) already exist in Supabase.`
    };
}

async function loadAllotmentRowsCached_(force = false) {
    const now = Date.now();
    if (!force && allotListCache_.rows && now - allotListCache_.at < ALLOT_LIST_TTL_MS) {
        return {
            rows: allotListCache_.rows,
            source: allotListCache_.source || 'cache',
            quotaRestricted: !!allotListCache_.quotaRestricted
        };
    }

    // 1) Supabase is source of truth once reachable (even if empty — do not fall back to Excel)
    try {
        const rows = await fetchAllotmentsFromSupabase_();
        if (Array.isArray(rows)) {
            allotListCache_ = { at: now, rows, source: 'supabase' };
            return { rows, source: 'supabase', quotaRestricted: false };
        }
    } catch (err) {
        console.warn('[stock/allotment] Supabase list failed, trying legacy sheet:', err.message);
        allotListCache_.quotaRestricted = /402|restricted|egress|quota/i.test(err.message || '');
    }

    try {
        const text = await fetchAllotmentCsvText_();
        const rows = parseAllotmentCsv_(text);
        if (rows) {
            allotListCache_ = {
                at: now,
                rows,
                source: process.env.STOCK_ALLOTMENTS_CSV_URL ? 'csv' : 'apps-script-csv',
                quotaRestricted: allotListCache_.quotaRestricted
            };
            return {
                rows,
                source: allotListCache_.source,
                quotaRestricted: !!allotListCache_.quotaRestricted
            };
        }
    } catch (err) {
        console.warn('[stock/allotment] CSV list failed, falling back to JSON:', err.message);
    }

    const scriptUrl = stockAllotmentScriptUrl_();
    const upstream = await fetch(scriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'listAllotments' }),
        redirect: 'follow'
    });
    const text = await upstream.text();
    let data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        throw new Error('Apps Script returned non-JSON while listing allotments.');
    }
    if (!upstream.ok || data.error || data.status === 'error') {
        throw new Error(data.error || data.message || 'Failed to list allotments');
    }
    const rows = Array.isArray(data.rows) ? data.rows : [];
    allotListCache_ = {
        at: now,
        rows,
        source: 'apps-script-json',
        quotaRestricted: !!allotListCache_.quotaRestricted
    };
    return {
        rows,
        source: 'apps-script-json',
        quotaRestricted: !!allotListCache_.quotaRestricted
    };
}

async function proxyStockAllotment_(payload, res) {
    const scriptUrl = stockAllotmentScriptUrl_();
    if (!scriptUrl) {
        return res.status(503).json({
            status: 'error',
            error: 'STOCK_ALLOTMENT_SCRIPT_URL is not configured on the server.'
        });
    }

    const action = payload.action || '';
    const controller = new AbortController();
    const timeoutMs = action === 'createAllotment' ? 55000 : 35000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let upstream;
    let text;
    try {
        upstream = await fetch(scriptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            redirect: 'follow',
            signal: controller.signal
        });
        text = await upstream.text();
    } catch (err) {
        clearTimeout(timer);
        if (action === 'createAllotment') {
            invalidateAllotListCache_();
            return res.status(504).json({
                status: 'error',
                maybeSucceeded: true,
                error:
                    'Upload timed out or network failed after submit. Open View Allotments before retrying — the row may already be saved.'
            });
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }

    let data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        const looksGone =
            upstream.status === 404 ||
            /page not found/i.test(text) ||
            /<!DOCTYPE html>/i.test(text);
        console.error('[stock/allotment] Non-JSON Apps Script response:', text.slice(0, 400));
        if (action === 'createAllotment') {
            invalidateAllotListCache_();
            return res.status(502).json({
                status: 'error',
                maybeSucceeded: true,
                error: looksGone
                    ? 'Apps Script URL looks undeployed, but the write may still have completed. Check View Allotments before retrying.'
                    : 'Apps Script returned an unexpected response after upload. Check View Allotments before retrying — it may already be saved.'
            });
        }
        return res.status(502).json({
            status: 'error',
            error: looksGone
                ? 'Allotment Apps Script URL is invalid or undeployed (Google returned Page not found). Paste latest allotment_code.gs, Deploy → Manage deployments → New version, then put the new /exec URL in STOCK_ALLOTMENT_SCRIPT_URL or server.js.'
                : 'Apps Script returned an unexpected response. Check deployment access.'
        });
    }

    if (!upstream.ok || data.error || data.status === 'error') {
        return res.status(upstream.ok ? 400 : 502).json({
            status: 'error',
            error: data.error || data.message || 'Allotment request failed'
        });
    }

    if (action === 'createAllotment') {
        invalidateAllotListCache_();
    }

    return res.json(data);
}

app.get('/api/stock/allotment', async (req, res) => {
    try {
        if (!requireStockAllotmentLogin_(req, res)) return;
        const action = req.query.action || 'listAllotments';
        if (stockAllotmentVmConfigured_() && (action === 'listAllotments' || action === 'getAllotment')) {
            const payload = { action, ...req.query };
            const proxied = await proxyStockAllotmentVm_(payload, res);
            if (proxied) return;
        }
        if (action === 'listAllotments') {
            const force = String(req.query.force || '') === '1' || String(req.query.refresh || '') === '1';
            const loaded = await loadAllotmentRowsCached_(force);
            const rows = filterAllotmentRowsLocal_(loaded.rows, req.query);
            return res.json({
                status: 'success',
                rows,
                count: rows.length,
                source: loaded.source,
                quotaRestricted: !!loaded.quotaRestricted
            });
        }
        const payload = { action, ...req.query };
        return await proxyStockAllotment_(payload, res);
    } catch (err) {
        console.error('[stock/allotment] GET Error:', err.message);
        return res.status(500).json({ status: 'error', error: err.message });
    }
});

app.post('/api/stock/allotment', async (req, res) => {
    try {
        const payload = req.body || {};
        const action = payload.action || 'createAllotment';
        // Create / cancel use separate auth flags; list/get for any logged-in user
        if (action === 'createAllotment') {
            if (!(await requireStockAllotmentAccess_(req, res))) return;
        } else if (action === 'cancelAllotment') {
            if (!(await requireStockAllotmentCancelAccess_(req, res))) return;
        } else if (!requireStockAllotmentLogin_(req, res)) {
            return;
        }

        if (stockAllotmentVmConfigured_() &&
            (action === 'createAllotment' || action === 'cancelAllotment' || action === 'listAllotments' || action === 'getAllotment')) {
            const proxied = await proxyStockAllotmentVm_(payload, res);
            if (proxied) return;
        }

        if (action === 'createAllotment') {
            if (!Array.isArray(payload.rows) || payload.rows.length === 0) {
                return res.status(400).json({ status: 'error', error: 'No allotment rows provided' });
            }
            if (!payload.createdBy && req.user) {
                payload.createdBy = req.user.Name || req.user.Username || req.user.username || '';
            }
            try {
                const created = await createAllotmentInSupabase_(payload);
                invalidateAllotListCache_();
                return res.json(created);
            } catch (e) {
                const missing =
                    /does not exist|42P01|PGRST205|Could not find the table/i.test(e.message || '');
                if (missing) {
                    console.warn('[stock/allotment] Supabase tables missing, trying Apps Script:', e.message);
                    return await proxyStockAllotment_(payload, res);
                }
                // If status columns missing, retry insert without cancel fields
                if (/status|cancelled_at|cancelled_by|cancel_reason|42703/i.test(e.message || '')) {
                    console.warn('[stock/allotment] Cancel columns missing on create; inserting without them');
                    try {
                        const created = await createAllotmentInSupabase_(payload, { omitCancelFields: true });
                        invalidateAllotListCache_();
                        return res.json(created);
                    } catch (e2) {
                        console.error('[stock/allotment] Supabase create retry failed:', e2.message);
                    }
                }
                console.error('[stock/allotment] Supabase create failed:', e.message);
                return res.status(500).json({
                    status: 'error',
                    error:
                        'Could not save allotment. ' +
                        (e.message || 'Unknown error') +
                        ' Ask an admin to verify stock allotment tables are set up.'
                });
            }
        }

        if (action === 'cancelAllotment') {
            const no = String(payload.allotmentNo || payload.AllotmentNo || '').trim();
            if (!no) {
                return res.status(400).json({ status: 'error', error: 'allotmentNo is required' });
            }
            const cancelledBy =
                payload.cancelledBy ||
                (req.user && (req.user.Name || req.user.Username || req.user.username)) ||
                '';
            const reason = String(payload.reason || payload.cancelReason || '').trim();
            try {
                const result = await cancelAllotmentInSupabase_(no, cancelledBy, reason);
                invalidateAllotListCache_();
                return res.json(result);
            } catch (e) {
                console.error('[stock/allotment] cancel failed:', e.message);
                const code = /not found/i.test(e.message || '') ? 404 : 500;
                return res.status(code).json({
                    status: 'error',
                    error: e.message || 'Cancel failed'
                });
            }
        }

        if (action === 'listAllotments') {
            const force = !!(payload.force || payload.refresh);
            const loaded = await loadAllotmentRowsCached_(force);
            const rows = filterAllotmentRowsLocal_(loaded.rows, payload);
            return res.json({
                status: 'success',
                rows,
                count: rows.length,
                source: loaded.source,
                quotaRestricted: !!loaded.quotaRestricted
            });
        }

        if (action === 'migrateFromSheet') {
            if (!(await requireStockAllotmentAccess_(req, res))) return;
            try {
                const result = await migrateAllotmentsFromLegacy_();
                return res.json(result);
            } catch (e) {
                console.error('[stock/allotment] migrate failed:', e.message);
                return res.status(500).json({
                    status: 'error',
                    error: e.message || 'Migration failed'
                });
            }
        }

        if (action === 'getAllotment') {
            const force = !!(payload.force || payload.refresh);
            const loaded = await loadAllotmentRowsCached_(force);
            const no = String(payload.allotmentNo || payload.AllotmentNo || '').trim();
            if (!no) {
                return res.status(400).json({ status: 'error', error: 'allotmentNo is required' });
            }
            const rows = loaded.rows.filter((r) => String(r.AllotmentNo || '') === no);
            if (!rows.length) {
                return res.status(404).json({ status: 'error', error: `Allotment not found: ${no}` });
            }
            return res.json({
                status: 'success',
                allotmentNo: no,
                rows,
                count: rows.length,
                source: loaded.source
            });
        }

        return res.status(400).json({ status: 'error', error: 'Invalid action' });
    } catch (err) {
        console.error('[stock/allotment] Error:', err.message);
        return res.status(500).json({ status: 'error', error: err.message });
    }
});

// --- NSC raw upload → Google Sheets (processed in browser) ---
const multer = require('multer');
const { toCsv: nscToCsv } = require('./lib/nsc_pipeline');

const NSC_DATA_DIR = path.join(__dirname, 'data');
const NSC_CSV_FILE = path.join(NSC_DATA_DIR, 'nsc.csv');
const NSC_WITHHELD_CSV_FILE = path.join(NSC_DATA_DIR, 'withheld.csv');
const NSC_META_FILE = path.join(NSC_DATA_DIR, 'nsc_meta.json');
const NSC_SYNC_DATA_DIR = String(process.env.MZO_NSC_SYNC_DATA_DIR || '').trim();
const NSC_SYNC_WORKING_FILE = NSC_SYNC_DATA_DIR ? path.join(NSC_SYNC_DATA_DIR, 'nsc_working.csv') : '';
const NSC_SYNC_META_FILE = NSC_SYNC_DATA_DIR ? path.join(NSC_SYNC_DATA_DIR, 'nsc_meta.json') : '';
const NSC_WORKING_SPREADSHEET_ID = '1QnmPKSAtwmW-m1-gn4qmZBWanx9_Vwbk63XhwyQBiKU';
const NSC_WITHHELD_SPREADSHEET_ID = '12nS8GAQ1weIMWoEIeydcdKTKd-XwHNu9W07DKudGuOg';
const NSC_SHEET_FALLBACK_URL =
    `https://docs.google.com/spreadsheets/d/${NSC_WORKING_SPREADSHEET_ID}/gviz/tq?tqx=out:csv&sheet=nsc_working`;
const NSC_WITHHELD_SHEET_FALLBACK_URL =
    `https://docs.google.com/spreadsheets/d/${NSC_WITHHELD_SPREADSHEET_ID}/gviz/tq?tqx=out:csv&sheet=Sheet1`;
/** Web app /exec URLs from lib/sheet_mirror_publish.gs (one deploy per Google file). Env overrides if set. */
const NSC_SHEET_SCRIPT_URL = String(
    process.env.NSC_SHEET_SCRIPT_URL ||
        'https://script.google.com/macros/s/AKfycbwJj6lpOWN0a62jX51926FUQyzViLOiKA38f9yqSBSYbLMnpBPvOMZQh3gYu0b07L7MJw/exec'
).trim();
const NSC_WITHHELD_SHEET_SCRIPT_URL = String(
    process.env.NSC_WITHHELD_SHEET_SCRIPT_URL ||
        'https://script.google.com/macros/s/AKfycbzTC3_lCHOBtbZGqeE1n6sE6K_MdheQc-RVlUHGhMrN568r5lXeoasIvwEktA-245unWg/exec'
).trim();
const nscPendingMetaById_ = Object.create(null);

const nscUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 60 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const name = String(file.originalname || '').toLowerCase();
        if (/\.(xlsx|xlsb|xls|csv)$/i.test(name)) return cb(null, true);
        cb(new Error('Only Excel (.xlsx/.xlsb/.xls) or CSV files are allowed.'));
    }
});

const CMO_SPREADSHEET_ID = '1YX6aIUgMhlDN46Q031APTlu4J4vHRTH2-vbyJCfCS-s';
const CMO_UPLOAD_SCRIPT_URL = String(process.env.CMO_UPLOAD_SCRIPT_URL || '').trim();
const CMO_UPLOAD_SHARED_SECRET = String(process.env.CMO_UPLOAD_SHARED_SECRET || '').trim();
const CMO_UPLOAD_SCHEMA = require('./lib/mzo_cmo_upload');

function cmoUploadScriptUrl_() {
    if (CMO_UPLOAD_SHARED_SECRET.length < 32) return null;
    try {
        const url = new URL(CMO_UPLOAD_SCRIPT_URL);
        if (url.protocol === 'https:' && url.hostname === 'script.google.com') return url;
    } catch (e) {
        return null;
    }
    return null;
}

function canUploadCmo_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const username = String((user.Username || user.username) || '').trim().toLowerCase();
    if (username === 'dm1') return true;
    if (hasSheetsToken_(user, 'cmo_upload')) return true;
    return flagAuthoYes_(
        user['cmo-upload-autho'] != null ? user['cmo-upload-autho'] : user.cmo_upload_autho
    );
}

function canUploadLoss_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const username = String((user.Username || user.username) || '').trim().toLowerCase();
    if (username === 'dm1') return true;
    if (hasSheetsToken_(user, 'loss_upload')) return true;
    return flagAuthoYes_(
        user['loss-upload-autho'] != null ? user['loss-upload-autho'] : user.loss_upload_autho
    );
}

const UNBILLED_SHEET_SCRIPT_URL = String(process.env.UNBILLED_SHEET_SCRIPT_URL || '').trim();
const UNBILLED_SHEET_SECRET = String(process.env.UNBILLED_SHEET_SECRET || '').trim();

function unbilledScriptUrl_() {
    if (!UNBILLED_SHEET_SCRIPT_URL) return null;
    try {
        const u = new URL(UNBILLED_SHEET_SCRIPT_URL);
        if (u.protocol === 'https:' && /(?:^|\.)script\.google\.com$|googleusercontent\.com$/i.test(u.hostname)) {
            return u;
        }
    } catch (_) {}
    return null;
}

function hasSheetsToken_(user, token) {
    if (!user) return false;
    const raw = String(user['sheets-autho'] != null ? user['sheets-autho'] : (user.sheets_autho || '')).trim().toLowerCase();
    if (!raw) return false;
    return raw.split(/[,;\s]+/).includes(String(token || '').toLowerCase());
}

function canUploadUnbilled_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const username = String((user.Username || user.username) || '').trim().toLowerCase();
    if (username === 'dm1') return true;
    if (hasSheetsToken_(user, 'unbilled_upload')) return true;
    return flagAuthoYes_(
        user['unbilled-upload-autho'] != null ? user['unbilled-upload-autho'] : user.unbilled_upload_autho
    );
}

app.get('/api/unbilled/meta', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDisconnectionUser_(req);
    let info = null;
    if (stockAllotmentVmConfigured_()) {
        try {
            const zId = userZoneId_(user) || 'malda';
            const vmCtrl = new AbortController();
            const vmT = setTimeout(() => vmCtrl.abort(), 3000);
            const vmRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/manifest.json',
                { signal: vmCtrl.signal }
            ).finally(() => clearTimeout(vmT));
            if (vmRes && vmRes.ok) {
                const mf = await vmRes.json().catch(() => null);
                const ds = mf && mf.datasets ? mf.datasets : {};
                if (ds.unbilled) info = ds.unbilled;
            }
        } catch (_) {}
    }
    return res.json({
        status: 'success',
        canUpload: canUploadUnbilled_(user),
        vmConfigured: stockAllotmentVmConfigured_(),
        configured: Boolean(stockAllotmentVmConfigured_() || (unbilledScriptUrl_() && UNBILLED_SHEET_SECRET)),
        version: info ? info.version || null : null,
        reportDate: info ? info.reportDate || null : null,
        updatedAt: info ? info.updatedAt || null : null,
        stats: info ? { rows: info.rows || 0 } : null
    });
});

app.get('/api/unbilled/vm/meta', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=15');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'VM not configured' });
    try {
        const user = await resolveDisconnectionUser_(req);
        const zoneId = userZoneId_(user) || 'malda';
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/unbilled-vm/meta?zone=' + encodeURIComponent(zoneId), {
            headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
            signal: AbortSignal.timeout(10000)
        });
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok) return res.status(502).json({ status: 'error', message: data.message || 'VM meta failed' });
        return res.json({ status: 'success', canUpload: canUploadUnbilled_(user), meta: data.meta || {} });
    } catch (err) {
        return res.status(502).json({ status: 'error', message: err.message });
    }
});

app.get('/api/unbilled/vm/trends', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=60');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'VM not configured' });
    try {
        const zoneId = userZoneId_(req.user) || 'malda';
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/unbilled-vm/trends?zone=' + encodeURIComponent(zoneId), {
            headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
            signal: AbortSignal.timeout(10000)
        });
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok) return res.status(502).json({ status: 'error', message: data.message || 'VM trends failed' });
        return res.json({ status: 'success', zoneId, days: data.days || [] });
    } catch (err) {
        return res.status(502).json({ status: 'error', message: err.message });
    }
});

app.post('/api/unbilled/publish-mru-vm', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!canUploadUnbilled_(user)) {
        return res.status(403).json({ status: 'error', message: 'Forbidden: Billing Progress upload access required.' });
    }
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    }
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const rawRows = Array.isArray(body.rows) ? body.rows : [];
        if (!rawRows.length) return res.status(400).json({ status: 'error', message: 'No MRU rows provided.' });
        const mruLib = require('./lib/mzo_unbilled_mru');
        const rows = typeof mruLib.dedupeMruRows === 'function' ? mruLib.dedupeMruRows(rawRows) : rawRows;
        if (!rows.length) return res.status(400).json({ status: 'error', message: 'No valid MRU rows provided.' });

        // Enforce uploader office scope so CCC/Division uploaders can only update their own offices
        const zoneId = userZoneId_(user) || 'malda';
        const config = require('./config/zones.json');
        const scope = require('./mzo_scope')({ ...user, zone_id: zoneId }, config);
        const admin = isPortalAdmin_(user);
        if (!admin && !scope.isUnscoped()) {
            const outOfScope = [...new Set(rows.map((r) => String(r.CCC_CODE || '').trim()).filter((c) => c && !scope.matchRow({ CCC_CODE: c })))];
            if (outOfScope.length) {
                return res.status(403).json({
                    status: 'error',
                    message: 'Out-of-scope office code(s): ' + outOfScope.join(', ')
                });
            }
        }

        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/unbilled-vm/publish?zone=' + encodeURIComponent(zoneId), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: JSON.stringify({
                zoneId,
                uploadedBy: req.user.Username || req.user.username || 'user',
                rows
            })
        });
        const vmData = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || vmData.status !== 'success') {
            return res.status(502).json({ status: 'error', message: vmData.message || ('VM publish failed (HTTP ' + vmRes.status + ')') });
        }
        try {
            await logAdminAction(req, 'publish_unbilled_mru_vm', {
                target: `zones/${zoneId}/unbilled`,
                details: `Published Billing Progress MRU: ${(vmData.updatedCccs || []).length} CCC(s), ${vmData.rowsIncoming || 0} MRUs (total ${vmData.rowsTotal || 0})`
            });
        } catch (_) {}
        return res.json(vmData);
    } catch (err) {
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// AT&C / T&D Loss VM Monthly Publish & FY Targets
app.get('/api/loss/meta', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const admin = isPortalAdmin_(user);
    let info = null;
    if (stockAllotmentVmConfigured_()) {
        try {
            const zId = userZoneId_(user) || 'malda';
            const vmCtrl = new AbortController();
            const vmT = setTimeout(() => vmCtrl.abort(), 3000);
            const vmRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/manifest.json',
                { signal: vmCtrl.signal }
            ).finally(() => clearTimeout(vmT));
            if (vmRes && vmRes.ok) {
                const mf = await vmRes.json().catch(() => null);
                const ds = mf && mf.datasets ? mf.datasets : {};
                if (ds.loss) info = ds.loss;
            }
        } catch (_) {}
    }
    return res.json({
        status: 'success',
        canUpload: canUploadLoss_(user),
        canEditTargets: admin,
        vmConfigured: stockAllotmentVmConfigured_(),
        version: info ? info.version || null : null,
        reportDate: info ? info.reportDate || null : null,
        updatedAt: info ? info.updatedAt || null : null,
        stats: info ? { rows: info.rows || 0 } : null
    });
});

app.get('/api/loss/targets', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=30');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'VM not configured' });
    try {
        const user = await resolveDisconnectionUser_(req);
        const zoneId = userZoneId_(user) || 'malda';
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/loss-vm/targets?zone=' + encodeURIComponent(zoneId), {
            headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
            signal: AbortSignal.timeout(10000)
        });
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok) return res.status(502).json({ status: 'error', message: data.message || 'VM targets failed' });
        return res.json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: err.message });
    }
});

app.post('/api/loss/targets', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!isPortalAdmin_(user)) return res.status(403).json({ status: 'error', message: 'Admin permission required.' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'VM not configured' });
    try {
        const zoneId = userZoneId_(user) || 'malda';
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/loss-vm/targets?zone=' + encodeURIComponent(zoneId), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
            body: JSON.stringify({
                fy: body.fy,
                targetRows: body.targetRows,
                updatedBy: user.Username || user.username || 'admin'
            })
        });
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || data.status !== 'success') return res.status(502).json({ status: 'error', message: data.message || 'Save failed' });
        return res.json(data);
    } catch (err) {
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/loss/publish-vm', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!canUploadLoss_(user)) return res.status(403).json({ status: 'error', message: 'Forbidden: Loss upload access required.' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'VM not configured' });
    try {
        const zoneId = userZoneId_(user) || 'malda';
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/loss-vm/publish?zone=' + encodeURIComponent(zoneId), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
            body: JSON.stringify({
                ...body,
                zoneId,
                uploadedBy: user.Username || user.username || 'admin'
            })
        });
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || data.status !== 'success') return res.status(502).json({ status: 'error', message: data.message || 'Publish failed' });
        try {
            await logAdminAction(req, 'publish_loss_vm', {
                target: `zones/${zoneId}/loss`,
                details: `Published Loss ${data.month}/${data.year}: ${data.rowsIncoming} offices (targets: ${data.targetsUpdated || 0})`
            });
        } catch (_) {}
        return res.json(data);
    } catch (err) {
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/unbilled/publish', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDisconnectionUser_(req);
    if (!canUploadUnbilled_(user)) {
        return res.status(403).json({ status: 'error', message: 'Forbidden: Unbilled upload access required.' });
    }
    const scriptUrl = unbilledScriptUrl_();
    if (!scriptUrl || !UNBILLED_SHEET_SECRET) {
        return res.status(503).json({
            status: 'error',
            message: 'Unbilled upload is not configured on the server (set UNBILLED_SHEET_SCRIPT_URL and UNBILLED_SHEET_SECRET).'
        });
    }
    const target = String((req.body && req.body.target) || 'summary').trim().toLowerCase() === 'detail' ? 'detail' : 'summary';
    const csv = String((req.body && req.body.csv) || '').trim();
    if (!csv) {
        return res.status(400).json({ status: 'error', message: 'Missing CSV payload.' });
    }
    if (csv.length > 8 * 1024 * 1024) {
        return res.status(413).json({ status: 'error', message: 'Unbilled CSV exceeds 8 MB limit.' });
    }
    const firstLine = csv.split(/\r?\n/)[0].toUpperCase();
    if (target === 'detail') {
        if (!firstLine.includes('CCC_CODE') || !firstLine.includes('PORTION') || !firstLine.includes('CON_ID')) {
            return res.status(400).json({ status: 'error', message: 'Detail CSV must include CCC_CODE, PORTION, and CON_ID headers.' });
        }
    } else if (!firstLine.includes('CCC_CODE') || !firstLine.includes('UNBILLED_COUNT')) {
        return res.status(400).json({ status: 'error', message: 'CSV must include CCC_CODE and UNBILLED_COUNT headers.' });
    }
    try {
        const response = await fetch(scriptUrl.toString(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ secret: UNBILLED_SHEET_SECRET, target, csv }),
            redirect: 'follow'
        });
        const text = await response.text();
        let data = {};
        try { data = JSON.parse(text); } catch (_) {
            return res.status(502).json({ status: 'error', message: 'Apps Script returned a non-JSON response.' });
        }
        if (!response.ok || data.status !== 'success') {
            return res.status(502).json({ status: 'error', message: data.error || 'Apps Script publish failed.' });
        }
        const version = (target === 'detail' ? 'ud:' : 'u:') + Date.now();
        // Billing Progress now stores MRU rows at zones/<zone>/unbilled.csv.gz.
        // Do not zone-replace that snapshot with the older CCC summary sheet.
        if (target === 'detail') {
            dualPublishZoneSnapshot_('unbilled_detail', csv, '').catch(() => {});
        }
        await logActivity({
            username: req.user.Username || req.user.username || 'user',
            name: req.user.Name || req.user.name || '',
            type: 'unbilled_upload',
            details: `Published ${data.rows || 0} unbilled ${target} rows (${version})`
        });
        return res.json({
            status: 'success',
            target,
            gid: data.gid != null ? String(data.gid) : '',
            rows: data.rows || 0,
            updatedAt: data.updatedAt || new Date().toISOString(),
            version
        });
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Unbilled Apps Script bridge error: ' + err.message });
    }
});

async function requireCmoUpload(req, res, next) {
    try {
        const user = await resolveDisconnectionUser_(req);
        if (!canUploadCmo_(user)) {
            if (req.xhr || req.headers.accept?.includes('application/json')) {
                return res.status(403).json({ status: 'error', message: 'Forbidden: CMO upload access required.' });
            }
            return res.redirect('/index.html');
        }
        return next();
    } catch (err) {
        return next(err);
    }
}

app.get('/api/cmo/upload/meta', requireCmoUpload, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    let info = null;
    if (stockAllotmentVmConfigured_()) {
        try {
            const zId = userZoneId_(req.user) || 'malda';
            const vmCtrl = new AbortController();
            const vmT = setTimeout(() => vmCtrl.abort(), 3000);
            const vmRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/manifest.json',
                { signal: vmCtrl.signal }
            ).finally(() => clearTimeout(vmT));
            if (vmRes && vmRes.ok) {
                const mf = await vmRes.json().catch(() => null);
                const ds = mf && mf.datasets ? mf.datasets : {};
                if (ds.cmo) info = ds.cmo;
            }
        } catch (_) {}
    }
    return res.json({
        status: 'success',
        canUpload: true,
        configured: Boolean(stockAllotmentVmConfigured_() || cmoUploadScriptUrl_()),
        targetTab: stockAllotmentVmConfigured_() ? 'Oracle VM (cmo.csv.gz)' : 'Sheet1',
        firstDataRow: 2,
        version: info ? info.version || null : null,
        reportDate: info ? info.reportDate || null : null,
        updatedAt: info ? info.updatedAt || null : null,
        stats: info ? { rows: info.rows || 0 } : null
    });
});

app.post('/api/cmo/upload', requireCmoUpload, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    let prepared;
    try {
        prepared = CMO_UPLOAD_SCHEMA.validatePayload(req.body);
    } catch (e) {
        return res.status(400).json({ status: 'error', message: e.message });
    }

    // 1. Primary fast path: compute derived columns M:Q (Name, Phone, Pending With, Report Date, Grievance Since)
    //    and ingest directly into Oracle VM (/opt/mzo/data/zones/<zone>/cmo.csv.gz)
    let vmPublished = null;
    if (stockAllotmentVmConfigured_()) {
        try {
            const derivedCsv = CMO_UPLOAD_SCHEMA.buildDerivedCsv(prepared);
            vmPublished = await dualPublishZoneSnapshot_('cmo', derivedCsv, prepared.reportDate || '');
        } catch (e) {
            console.error('[CMO upload] Direct VM publish failed:', e.message);
        }
    }

    // 2. Parallel Google Sheet path (kept alive during transition; non-blocking when VM succeeded)
    const scriptUrl = cmoUploadScriptUrl_();
    let result = null;
    let sheetError = '';
    if (scriptUrl) {
        const payload = {
            action: 'replaceRaw',
            spreadsheetId: CMO_SPREADSHEET_ID,
            sheetName: 'Sheet1',
            firstDataRow: 2,
            secret: CMO_UPLOAD_SHARED_SECRET,
            headers: prepared.headers,
            rows: prepared.rows,
            reportDate: prepared.reportDate
        };
        try {
            const response = await fetch(scriptUrl.toString(), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                redirect: 'follow'
            });
            const responseText = await response.text();
            const parsed = JSON.parse(responseText);
            if (response.ok && parsed && parsed.status === 'success' && Number(parsed.rowsReplaced) === prepared.rows.length) {
                result = parsed;
            } else {
                sheetError = (parsed && parsed.message) || ('Apps Script HTTP ' + response.status);
            }
        } catch (e) {
            sheetError = e.message || 'Apps Script request failed';
            console.warn('[CMO upload] Parallel Google Sheet write failed:', sheetError);
        }
    }

    if (!vmPublished && !result) {
        return res.status(502).json({
            status: 'error',
            message: sheetError || 'Neither Oracle VM nor Google Sheet could confirm the CMO upload.'
        });
    }

    await logActivity({
        username: req.user.Username || req.user.username || 'admin',
        name: req.user.Name || req.user.name || 'Admin',
        type: 'admin_action',
        target: 'cmo',
        details: `Published CMO Grievance (${prepared.rows.length} rows, VM=${!!vmPublished}, Sheet=${!!result})`
    }).catch(() => {});

    return res.json({
        status: 'success',
        source: vmPublished ? 'oracle_vm' : 'google_sheet',
        sheetSynced: !!result,
        rowsReplaced: prepared.rows.length,
        rowsAccepted: prepared.rows.length,
        rowsRejected: 0,
        rowsCleared: Number(result && result.rowsCleared) || 0,
        targetTab: vmPublished ? 'Oracle VM (cmo.csv.gz)' : 'Sheet1',
        firstDataRow: 2,
        reportDate: prepared.reportDate
    });
});

function canUploadNsc_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    if (flagAuthoYes_(
        user['nsc-upload-autho'] != null ? user['nsc-upload-autho'] : user.nsc_upload_autho
    )) {
        return true;
    }
    const username = String((user.Username || user.username) || '')
        .trim()
        .toLowerCase();
    return username === 'dm1';
}

async function resolveNscUploadUser_(req) {
    const session = req.user || null;
    if (!session || !session.Username) return null;
    try {
        const users = await getLoginCredentials({ forceRefresh: true });
        const key = String(session.Username).trim().toLowerCase();
        const fresh = users.find((u) => u.Username && String(u.Username).trim().toLowerCase() === key);
        if (fresh) {
            if (!isPortalAdmin_(fresh) && isPortalAdmin_(session)) {
                fresh.role = session.role || 'admin';
            }
            return fresh;
        }
    } catch (e) {
        console.warn('[NSC auth] profile refresh failed:', e.message);
    }
    return session;
}

function ensureDataDir_() {
    if (!fs.existsSync(NSC_DATA_DIR)) {
        fs.mkdirSync(NSC_DATA_DIR, { recursive: true });
    }
}

function readLocalNscMeta_() {
    try {
        if (!fs.existsSync(NSC_META_FILE)) return null;
        return JSON.parse(fs.readFileSync(NSC_META_FILE, 'utf8'));
    } catch (e) {
        return null;
    }
}

function readSyncedNscMeta_() {
    try {
        if (!NSC_SYNC_WORKING_FILE || !fs.existsSync(NSC_SYNC_WORKING_FILE)) return null;
        const stat = fs.statSync(NSC_SYNC_WORKING_FILE);
        let sourceMeta = {};
        if (NSC_SYNC_META_FILE && fs.existsSync(NSC_SYNC_META_FILE)) {
            try { sourceMeta = JSON.parse(fs.readFileSync(NSC_SYNC_META_FILE, 'utf8')) || {}; } catch (_) {}
        }
        return {
            version: `${String(sourceMeta.version || '')}|${stat.size}|${Math.trunc(stat.mtimeMs)}`,
            reportDate: String(sourceMeta.reportDate || sourceMeta.reportDateKey || ''),
            workingRows: Number(sourceMeta.workingRows) || 0,
            updatedAt: stat.mtime.toISOString()
        };
    } catch (e) {
        console.warn('[NSC synced folder] Metadata read failed:', e.message);
        return null;
    }
}

/** Local CSV backup for localhost only — Vercel /var/task is read-only (EROFS). */
function writeLocalNscBackup_(csv, meta, withheldCsv) {
    try {
        ensureDataDir_();
        if (csv != null) fs.writeFileSync(NSC_CSV_FILE, csv, 'utf8');
        if (withheldCsv != null) fs.writeFileSync(NSC_WITHHELD_CSV_FILE, withheldCsv, 'utf8');
        fs.writeFileSync(NSC_META_FILE, JSON.stringify(meta, null, 2), 'utf8');
        return true;
    } catch (e) {
        if (e && (e.code === 'EROFS' || e.code === 'EACCES' || /read-only/i.test(e.message))) {
            console.warn('[NSC] Skipping local backup (read-only FS):', e.message);
            return false;
        }
        console.warn('[NSC] Local backup failed:', e.message);
        return false;
    }
}

function nscScriptMetaUrl_() {
    if (!NSC_SHEET_SCRIPT_URL) return '';
    return NSC_SHEET_SCRIPT_URL + (NSC_SHEET_SCRIPT_URL.includes('?') ? '&' : '?') + 'meta=1';
}

async function fetchNscSheetMeta_() {
    const url = nscScriptMetaUrl_();
    if (!url) return null;
    try {
        const text = await fetchSheet(url);
        const data = JSON.parse(text);
        return data && data.meta && typeof data.meta === 'object' ? data.meta : null;
    } catch (e) {
        return null;
    }
}

const NSC_TODAY_PEEK_URL_ =
    `https://docs.google.com/spreadsheets/d/${NSC_WORKING_SPREADSHEET_ID}/gviz/tq?tqx=out:csv&sheet=nsc_working&range=A1:AZ2`;
let nscTodayPeekCache_ = { at: 0, value: '' };

function parseTodayFromPeekCsv_(text) {
    const raw = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!raw || raw.charAt(0) === '{' || raw.charAt(0) === '<') return '';
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return '';
    const splitCsvLine = (line) => {
        const out = [];
        let cur = '';
        let inQ = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line.charAt(i);
            if (ch === '"') {
                if (inQ && line.charAt(i + 1) === '"') {
                    cur += '"';
                    i++;
                } else {
                    inQ = !inQ;
                }
            } else if (ch === ',' && !inQ) {
                out.push(cur.trim());
                cur = '';
            } else {
                cur += ch;
            }
        }
        out.push(cur.trim());
        return out.map((c) => c.replace(/^"|"$/g, '').trim());
    };
    const headers = splitCsvLine(lines[0]);
    const values = splitCsvLine(lines[1]);
    const idx = headers.findIndex((h) => String(h).replace(/^\uFEFF/, '').trim().toUpperCase() === 'TODAY');
    if (idx < 0) return '';
    return String(values[idx] || '').trim();
}

async function peekNscTodayFromSheet_() {
    const now = Date.now();
    if (nscTodayPeekCache_.value && now - nscTodayPeekCache_.at < 60 * 1000) {
        return nscTodayPeekCache_.value;
    }
    try {
        const text = await fetchSheet(NSC_TODAY_PEEK_URL_);
        const today = parseTodayFromPeekCsv_(text);
        if (today) {
            nscTodayPeekCache_ = { at: now, value: today };
            return today;
        }
    } catch (e) {
        console.warn('[NSC meta] TODAY peek failed:', e.message);
    }
    return nscTodayPeekCache_.value || '';
}

function overlayLiveNscToday_(meta, liveToday) {
    const today = String(liveToday || '').trim();
    if (!today) return meta;
    const next = Object.assign({}, meta || {});
    next.reportDate = today;
    next.stats = Object.assign({}, next.stats || {}, { today });
    return next;
}

async function saveNscSheetMeta_(meta) {
    if (!NSC_SHEET_SCRIPT_URL || !meta) return;
    try {
        const body = 'data=' + encodeURIComponent(JSON.stringify({ action: 'savemeta', meta }));
        await fetch(NSC_SHEET_SCRIPT_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body
        });
    } catch (e) {
        console.warn('[NSC] Sheet meta save failed:', e.message);
    }
}

function overlayKeptWithheld_(baseMeta, prevMeta) {
    const prevWh = Number(
        (prevMeta && prevMeta.withheldRows) ||
        (prevMeta && prevMeta.stats && prevMeta.stats.withheldRows) ||
        0
    ) || 0;
    baseMeta.withheldKept = true;
    baseMeta.withheldRows = prevWh;
    baseMeta.stats = Object.assign({}, baseMeta.stats || {}, { withheldRows: prevWh });
    return baseMeta;
}

function buildNscMeta_(uploadUser, body, uploadId) {
    const clientStats =
        body && typeof body.stats === 'object' && body.stats ? body.stats : {};
    const publishedRows = Number(body.publishedRows || clientStats.publishedRows) || 0;
    const withheldRows = Number(body.withheldRows || clientStats.withheldRows) || 0;
    const reportLabel = String(
        clientStats.today || body.reportDateUsed || body.reportDate || ''
    ).trim();
    const stats = {
        rawRows: Number(clientStats.rawRows) || publishedRows + withheldRows,
        publishedRows,
        withheldRows,
        statusCounts: clientStats.statusCounts || {},
        regionCounts: clientStats.regionCounts || {},
        today: reportLabel
    };
    return {
        uploadedAt: new Date().toISOString(),
        uploadedBy:
            (uploadUser && (uploadUser.Username || uploadUser.username)) ||
            (body && body.uploadedBy) ||
            'user',
        originalName: String((body && body.originalName) || 'nsc_client.csv').trim() || 'nsc_client.csv',
        sheetName: String((body && body.sheetName) || '').trim(),
        publishedRows,
        withheldRows,
        reportDate: reportLabel,
        stats,
        supabaseUploadId: uploadId,
        source: 'google_sheet'
    };
}

async function requireNscUploader_(req, res) {
    if (!req.user) {
        res.status(401).json({ status: 'error', message: 'Unauthorized' });
        return null;
    }
    const uploadUser = await resolveNscUploadUser_(req);
    if (!canUploadNsc_(uploadUser)) {
        res.status(403).json({
            status: 'error',
            message:
                'NSC raw upload is not authorised for this user. Ask an admin to enable NSC Upload in User Management.'
        });
        return null;
    }
    return uploadUser;
}

app.get('/api/nsc/synced/meta', (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const meta = readSyncedNscMeta_();
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({
        status: 'success',
        available: !!meta,
        source: meta ? 'synced_folder' : '',
        version: meta ? meta.version : null,
        meta: meta ? {
            reportDate: meta.reportDate,
            workingRows: meta.workingRows,
            updatedAt: meta.updatedAt
        } : null
    });
});

app.get('/api/nsc/synced/dataset', (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const meta = readSyncedNscMeta_();
    if (!meta) return res.status(404).json({ status: 'error', message: 'Synced NSC dataset is unavailable.' });
    try {
        const csv = fs.readFileSync(NSC_SYNC_WORKING_FILE, 'utf8');
        return sendDatasetCsv_(req, res, csv, {
            etag: datasetEtag_(meta.version),
            headers: { 'X-NSC-Source': 'synced-folder' }
        });
    } catch (e) {
        console.error('[NSC synced folder] Dataset read failed:', e.message);
        return res.status(503).json({ status: 'error', message: 'Synced NSC dataset is unavailable.' });
    }
});

app.get('/api/nsc/meta', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }

    const user = await resolveNscUploadUser_(req);
    const hasLocal = fs.existsSync(NSC_CSV_FILE);
    let meta = readLocalNscMeta_();
    let source = meta ? 'local' : 'google_sheet';

    try {
        const sheetMeta = await fetchNscSheetMeta_();
        if (sheetMeta && (sheetMeta.reportDate || sheetMeta.uploadedAt || sheetMeta.publishedRows)) {
            meta = sheetMeta;
            source = 'google_sheet';
        }
    } catch (e) {
        console.warn('[NSC meta] Sheet meta unavailable:', e.message);
    }

    try {
        const liveToday = await peekNscTodayFromSheet_();
        if (liveToday) {
            meta = overlayLiveNscToday_(meta, liveToday);
            source = 'google_sheet';
        }
    } catch (e) {
        console.warn('[NSC meta] Live TODAY overlay failed:', e.message);
    }

    let vmReady = false;
    let vmVersion = null;
    let vmWithheldVersion = null;
    if (stockAllotmentVmConfigured_()) {
        vmReady = true;
        try {
            const zId = userZoneId_(user || req.user);
            const vmCtrl = new AbortController();
            const vmT = setTimeout(() => vmCtrl.abort(), 3000);
            const vmRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/manifest.json',
                { signal: vmCtrl.signal }
            ).finally(() => clearTimeout(vmT));
            if (vmRes && vmRes.ok) {
                const mf = await vmRes.json().catch(() => null);
                const ds = mf && mf.datasets ? mf.datasets : {};
                if (ds.nsc) {
                    vmVersion = ds.nsc.version || null;
                    meta = Object.assign({}, meta || {}, {
                        publishedRows: ds.nsc.rows || (meta && meta.publishedRows) || 0,
                        reportDate: ds.nsc.reportDate || (meta && meta.reportDate) || '',
                        uploadedAt: ds.nsc.updatedAt || (meta && meta.uploadedAt) || '',
                        source: 'oracle_vm'
                    });
                    source = 'oracle_vm';
                }
                if (ds.withheld) {
                    vmWithheldVersion = ds.withheld.version || null;
                    meta = Object.assign({}, meta || {}, {
                        withheldRows: ds.withheld.rows || (meta && meta.withheldRows) || 0
                    });
                }
            }
        } catch (_) {}
    }

    res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
    const canUpload = canUploadNsc_(user);
    return res.json({
        status: 'success',
        canUpload,
        vmReady,
        isAdmin: String((user && user.role) || '').trim().toLowerCase() === 'admin',
        hasLocalDataset: hasLocal,
        meta,
        version: vmVersion || snapshotVersion_(meta) || null,
        withheldVersion: vmWithheldVersion || snapshotWithheldVersion_(meta) || null,
        sheetScriptUrl: canUpload && NSC_SHEET_SCRIPT_URL ? NSC_SHEET_SCRIPT_URL : '',
        withheldSheetScriptUrl:
            canUpload && NSC_WITHHELD_SHEET_SCRIPT_URL ? NSC_WITHHELD_SHEET_SCRIPT_URL : '',
        csvUrl: NSC_SHEET_SCRIPT_URL ? NSC_SHEET_FALLBACK_URL : null,
        withheldCsvUrl: NSC_WITHHELD_SHEET_SCRIPT_URL ? NSC_WITHHELD_SHEET_FALLBACK_URL : null,
        nscSheetEditUrl: canUpload
            ? `https://docs.google.com/spreadsheets/d/${NSC_WORKING_SPREADSHEET_ID}/edit`
            : '',
        withheldSheetEditUrl: canUpload
            ? `https://docs.google.com/spreadsheets/d/${NSC_WITHHELD_SPREADSHEET_ID}/edit`
            : '',
        nscSheetTab: 'nsc_working',
        withheldSheetTab: 'Sheet1',
        source,
        setupHint: null
    });
});

app.get('/api/nsc/dataset', async (req, res) => {
    if (NSC_SHEET_SCRIPT_URL) {
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        return res.redirect(302, NSC_SHEET_FALLBACK_URL);
    }
    try {
        if (fs.existsSync(NSC_CSV_FILE)) {
            const localCsv = fs.readFileSync(NSC_CSV_FILE, 'utf8');
            return sendDatasetCsv_(req, res, localCsv, {
                etag: datasetEtag_(snapshotVersion_(readLocalNscMeta_()) || 'local'),
                headers: { 'X-NSC-Source': 'local' }
            });
        }
        const csv = await fetchSheet(NSC_SHEET_FALLBACK_URL);
        return sendDatasetCsv_(req, res, csv, {
            headers: { 'X-NSC-Source': 'google_sheet' }
        });
    } catch (err) {
        console.error('[NSC dataset] Error:', err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

app.get('/api/withheld/dataset', async (req, res) => {
    if (NSC_WITHHELD_SHEET_SCRIPT_URL) {
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        return res.redirect(302, NSC_WITHHELD_SHEET_FALLBACK_URL);
    }
    try {
        if (fs.existsSync(NSC_WITHHELD_CSV_FILE)) {
            const localCsv = fs.readFileSync(NSC_WITHHELD_CSV_FILE, 'utf8');
            return sendDatasetCsv_(req, res, localCsv, {
                etag: datasetEtag_(snapshotVersion_(readLocalNscMeta_()) || 'local'),
                headers: { 'X-Withheld-Source': 'local' }
            });
        }

        const jsonPath = path.join(NSC_DATA_DIR, 'withheld.json');
        if (fs.existsSync(jsonPath)) {
            try {
                const rows = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
                if (Array.isArray(rows) && rows.length) {
                    const csv = nscToCsv(rows);
                    return sendDatasetCsv_(req, res, csv, {
                        etag: datasetEtag_('json-' + rows.length),
                        headers: {
                            'X-Withheld-Source': 'local_json',
                            'X-Withheld-Row-Count': String(rows.length)
                        }
                    });
                }
            } catch (e) {
                console.warn('[Withheld dataset] local JSON read failed:', e.message);
            }
        }

        const csv = await fetchSheet(NSC_WITHHELD_SHEET_FALLBACK_URL);
        return sendDatasetCsv_(req, res, csv, {
            headers: { 'X-Withheld-Source': 'google_sheet' }
        });
    } catch (err) {
        console.error('[Withheld dataset] Error:', err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

/**
 * Chunked browser publish — begin session (keeps previous active until complete).
 */
app.post('/api/nsc/publish/begin', async (req, res) => {
    try {
        const uploadUser = await requireNscUploader_(req, res);
        if (!uploadUser) return;

        const body = req.body || {};
        const reportDateRaw = String(body.reportDate || '').trim();
        if (!reportDateRaw) {
            return res.status(400).json({
                status: 'error',
                message: 'Report date is required. This becomes “Updated on” on the dashboards.'
            });
        }

        const publishedRows = Number(body.publishedRows) || 0;
        const withheldRows = Number(body.withheldRows) || 0;
        if (!publishedRows && !withheldRows) {
            return res.status(400).json({
                status: 'error',
                message: 'Nothing to publish (0 Working/Accepted and 0 Withheld rows).'
            });
        }

        const uploadId = Date.now();
        const statsBody = Object.assign({}, body, { reportDate: reportDateRaw });
        if (typeof statsBody.stats === 'string') {
            try {
                statsBody.stats = JSON.parse(statsBody.stats);
            } catch (_) {
                statsBody.stats = {};
            }
        }
        nscPendingMetaById_[uploadId] = buildNscMeta_(uploadUser, statsBody, uploadId);
        const reportLabel = nscPendingMetaById_[uploadId].reportDate;

        return res.json({
            status: 'success',
            uploadId,
            publishedRows,
            withheldRows,
            reportDate: reportLabel
        });
    } catch (e) {
        console.error('[NSC publish/begin] Error:', e.message);
        return res.status(500).json({ status: 'error', message: e.message });
    }
});

app.post('/api/nsc/publish-vm', async (req, res) => {
    try {
        const uploadUser = await requireNscUploader_(req, res);
        if (!uploadUser) return;
        if (!stockAllotmentVmConfigured_()) {
            return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
        }

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const dataset = String(body.dataset || 'nsc').trim().toLowerCase();
        if (dataset !== 'nsc' && dataset !== 'withheld') {
            return res.status(400).json({ status: 'error', message: 'Invalid dataset (expected nsc or withheld).' });
        }

        let csvText = '';
        if (body.csvGzipBase64 && typeof body.csvGzipBase64 === 'string') {
            const gzBuf = Buffer.from(body.csvGzipBase64, 'base64');
            csvText = zlib.gunzipSync(gzBuf).toString('utf8');
        } else if (typeof body.csvText === 'string') {
            csvText = body.csvText;
        }
        if (!csvText || !csvText.trim()) {
            return res.status(400).json({ status: 'error', message: 'CSV payload is empty.' });
        }

        const reportDate = String(body.reportDate || '').trim();
        const zoneId = userZoneId_(uploadUser);
        const qs = new URLSearchParams({
            dataset,
            replaceScope: 'zone',
            defaultZoneId: zoneId
        });
        if (reportDate) qs.set('reportDate', reportDate);

        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/ingest?' + qs.toString(), {
            method: 'POST',
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: csvText
        });
        const vmData = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || vmData.status !== 'success') {
            return res.status(502).json({
                status: 'error',
                message: vmData.error || ('VM ingest failed (HTTP ' + vmRes.status + ')')
            });
        }
        const zInfo = (vmData.zones && (vmData.zones[zoneId] || Object.values(vmData.zones)[0])) || {};
        console.log(
            `[NSC publish-vm] ${uploadUser.Username || 'user'} published ${dataset} (${zInfo.rowsTotal || 0} rows, ver=${zInfo.version || ''})`
        );
        // Record daily summary snapshot automatically whenever Pending NSC is published
        if (dataset === 'nsc') {
            const snapQs = new URLSearchParams({ zone: zoneId });
            if (reportDate) snapQs.set('reportDate', reportDate);
            fetch(STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/nsc-snapshots/record?' + snapQs.toString(), {
                method: 'POST',
                headers: {
                    'Content-Type': 'text/csv; charset=utf-8',
                    'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
                },
                body: csvText
            }).catch((snapErr) => console.warn('[NSC publish-vm] snapshot record skipped:', snapErr.message));
        }
        return res.json({
            status: 'success',
            dataset,
            version: zInfo.version || '',
            rowsTotal: zInfo.rowsTotal || 0,
            unmappedRows: vmData.unmappedRows || 0,
            reportDate: vmData.reportDate || reportDate,
            updatedAt: vmData.updatedAt || new Date().toISOString()
        });
    } catch (e) {
        console.error('[NSC publish-vm] Error:', e.message);
        return res.status(500).json({ status: 'error', message: e.message });
    }
});

app.get('/api/trend/:dataset', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=60');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    }
    try {
        const zoneId = userZoneId_(req.user);
        const dataset = String(req.params.dataset || '').trim().toLowerCase();
        const qs = new URLSearchParams({ zone: zoneId, dataset });
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/trends?' + qs.toString(),
            { headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET } }
        );
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || data.status !== 'success') {
            return res.status(vmRes.status === 400 ? 400 : 502).json({ status: 'error', message: data.error || 'Trend unavailable' });
        }
        return res.json({
            ...data,
            canDelete: isPortalAdmin_(req.user)
        });
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Trend bridge unavailable.', detail: err.message });
    }
});

app.delete('/api/trend/:dataset/:date', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!isPortalAdmin_(req.user)) return res.status(403).json({ status: 'error', message: 'Admin permission required.' });
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    }
    try {
        const zoneId = userZoneId_(req.user);
        const dataset = String(req.params.dataset || '').trim().toLowerCase();
        const date = String(req.params.date || '').trim();
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/trends/delete', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: JSON.stringify({ zoneId, dataset, date })
        });
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : 400).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Trend delete failed.', detail: err.message });
    }
});

app.get('/api/nsc/trend', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=60');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    }
    try {
        const zoneId = userZoneId_(req.user);
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/nsc-snapshots?zone=' + encodeURIComponent(zoneId),
            { headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET } }
        );
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || data.status !== 'success') {
            return res.status(502).json({ status: 'error', message: data.error || 'Trend unavailable' });
        }
        return res.json({
            ...data,
            canDelete: isPortalAdmin_(req.user)
        });
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Trend bridge unavailable.', detail: err.message });
    }
});

app.delete('/api/nsc/trend/:date', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!isPortalAdmin_(req.user)) return res.status(403).json({ status: 'error', message: 'Admin permission required.' });
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    }
    try {
        const zoneId = userZoneId_(req.user);
        const date = String(req.params.date || '').trim();
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/nsc-snapshots/delete', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: JSON.stringify({ zoneId, date })
        });
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : 400).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Trend delete failed.', detail: err.message });
    }
});

app.post('/api/nsc/publish/chunk', (req, res) => {
    return res.status(410).json({
        status: 'error',
        message: 'NSC rows are published to Google Sheets from the browser. Use /nsc/upload.html.'
    });
});

app.post('/api/nsc/publish/complete', async (req, res) => {
    try {
        const uploadUser = await requireNscUploader_(req, res);
        if (!uploadUser) return;

        const body = req.body || {};
        const uploadId = Number(body.uploadId);
        if (!uploadId || Number.isNaN(uploadId)) {
            return res.status(400).json({ status: 'error', message: 'Missing uploadId.' });
        }

        const baseMeta =
            nscPendingMetaById_[uploadId] || buildNscMeta_(uploadUser, body, uploadId);
        delete nscPendingMetaById_[uploadId];
        baseMeta.uploadedAt = new Date().toISOString();
        baseMeta.source = 'google_sheet';

        const incomingWh = Number(
            body.withheldRows != null ? body.withheldRows : baseMeta.withheldRows
        ) || 0;
        const keepPreviousWithheld = incomingWh <= 0 || body.keepPreviousWithheld === true;
        if (keepPreviousWithheld) {
            const prevMeta = (await fetchNscSheetMeta_()) || readLocalNscMeta_();
            overlayKeptWithheld_(baseMeta, prevMeta);
        }

        writeLocalNscBackup_(null, baseMeta, null);
        await saveNscSheetMeta_(baseMeta);

        const keptNote = baseMeta.withheldKept
            ? ` File had 0 Withheld — kept previous Withheld (${baseMeta.withheldRows || 0} rows).`
            : '';
        console.log(
            `[NSC publish/complete] ${baseMeta.uploadedBy} upload ${uploadId}: ` +
                `pending=${baseMeta.publishedRows} withheld=${baseMeta.withheldRows}` +
                (baseMeta.withheldKept ? ' (kept previous withheld)' : '')
        );

        return res.json({
            status: 'success',
            message: `Published ${baseMeta.publishedRows || 0} Working/Accepted and ${
                baseMeta.withheldRows || 0
            } Withheld rows.${keptNote} Refresh NSC and Withheld dashboards.`,
            meta: baseMeta,
            version: snapshotVersion_(baseMeta) || String(uploadId),
            withheldVersion: snapshotWithheldVersion_(baseMeta) || String(uploadId),
            withheldKept: !!baseMeta.withheldKept
        });
    } catch (e) {
        console.error('[NSC publish/complete] Error:', e.message);
        return res.status(500).json({ status: 'error', message: e.message });
    }
});

app.post('/api/nsc/upload', (req, res) => {
    return res.status(410).json({
        status: 'error',
        message: 'NSC raw upload now processes in the browser and writes to Google Sheets. Use /nsc/upload.html.'
    });
});

app.post('/api/nsc/publish', (req, res) => {
    return res.status(410).json({
        status: 'error',
        message: 'NSC rows are published to Google Sheets from the browser. Use /nsc/upload.html.'
    });
});


// --- Stock dump upload → Supabase + local CACHE_STOCK ---
const {
    processStockWorkbook,
    publishedFromCsv: stockPublishedFromCsv,
    toCsv: stockToCsv,
    dashboardRowToDb: stockRowToDb,
    dbRowsToCsv: stockDbRowsToCsv,
    DB_KEYS: STOCK_DB_KEYS
} = require('./lib/stock_pipeline');

const STOCK_CSV_FILE = path.join(NSC_DATA_DIR, 'stock.csv');
const STOCK_META_FILE = path.join(NSC_DATA_DIR, 'stock_meta.json');
const STOCK_SPREADSHEET_ID = '1wDvPuAxNfdO9QzUaIUubg2JnkFM5ZleFNXQdi8s5uh0';
const STOCK_SHEET_FALLBACK_URL =
    `https://docs.google.com/spreadsheets/d/${STOCK_SPREADSHEET_ID}/gviz/tq?tqx=out:csv&sheet=Sheet1`;
/** Web app /exec from lib/sheet_mirror_publish.gs (ROLE=stock) on the Stock workbook. */
const STOCK_SHEET_SCRIPT_URL = String(
    process.env.STOCK_SHEET_SCRIPT_URL ||
        'https://script.google.com/macros/s/AKfycbzM3EziyopjZW57OjhPW6cM3Wa2141hteRkKDxYDaoZXZSbLMgqH2fhEFLD_1bwLVJ5/exec'
).trim();
const STOCK_INSERT_BATCH = 400;

function canUploadStock_(user) {
    if (!user) return false;
    if (String(user.role || '').trim().toLowerCase() === 'admin') return true;
    if (flagAuthoYes_(user['stock-upload-autho'] != null ? user['stock-upload-autho'] : user.stock_upload_autho)) {
        return true;
    }
    const username = String((user.Username || user.username) || '').trim().toLowerCase();
    return username === 'dm1';
}

function readLocalStockMeta_() {
    try {
        if (!fs.existsSync(STOCK_META_FILE)) return null;
        return JSON.parse(fs.readFileSync(STOCK_META_FILE, 'utf8'));
    } catch (e) {
        return null;
    }
}

/** Local CSV backup for localhost only — Vercel /var/task is read-only (EROFS). */
function writeLocalStockBackup_(csv, meta) {
    try {
        ensureDataDir_();
        fs.writeFileSync(STOCK_CSV_FILE, csv, 'utf8');
        fs.writeFileSync(STOCK_META_FILE, JSON.stringify(meta, null, 2), 'utf8');
        return true;
    } catch (e) {
        if (e && (e.code === 'EROFS' || e.code === 'EACCES' || /read-only/i.test(e.message))) {
            console.warn('[Stock] Skipping local backup (read-only FS):', e.message);
            return false;
        }
        console.warn('[Stock] Local backup failed:', e.message);
        return false;
    }
}

function stockMetaFromDb_(row) {
    if (!row) return null;
    return {
        uploadedAt: row.uploaded_at,
        uploadedBy: row.uploaded_by,
        originalName: row.original_name,
        sheetName: row.sheet_name,
        publishedRows: row.published_rows,
        reportDate: row.report_date || '',
        stats: row.stats || { today: row.report_date },
        supabaseUploadId: row.id,
        source: 'supabase'
    };
}

async function fetchActiveStockMeta_() {
    const rows = await querySupabase(
        `stock_upload_meta?is_active=eq.true&select=*&order=id.desc&limit=1`,
        { schema: PORTAL_USERS_SCHEMA }
    );
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function fetchStockCsvFromSupabase_() {
    const active = await fetchActiveStockMeta_();
    if (!active) return null;
    const selectCols = ['upload_id', ...STOCK_DB_KEYS].join(',');
    const pageSize = 1000;
    let from = 0;
    const all = [];
    while (true) {
        const batch = await querySupabase(
            `stock_snapshot?upload_id=eq.${active.id}&select=${selectCols}&order=id.asc&limit=${pageSize}&offset=${from}`,
            { schema: PORTAL_USERS_SCHEMA }
        );
        if (!Array.isArray(batch) || !batch.length) break;
        all.push(...batch);
        if (batch.length < pageSize) break;
        from += pageSize;
        if (from > 500000) break;
    }
    if (!all.length) return { csv: null, meta: stockMetaFromDb_(active) };
    return { csv: stockDbRowsToCsv(all), meta: stockMetaFromDb_(active) };
}

async function publishStockToSupabase_(publishedRows, metaInput) {
    try {
        await querySupabase(`stock_upload_meta?is_active=eq.true`, {
            schema: PORTAL_USERS_SCHEMA,
            method: 'PATCH',
            body: { is_active: false },
            prefer: 'return=minimal'
        });
    } catch (e) {
        console.warn('[Stock Supabase] deactivate previous:', e.message);
    }

    const insertedMeta = await querySupabase('stock_upload_meta', {
        schema: PORTAL_USERS_SCHEMA,
        method: 'POST',
        body: {
            uploaded_by: metaInput.uploadedBy || '',
            original_name: metaInput.originalName || '',
            sheet_name: metaInput.sheetName || '',
            published_rows: publishedRows.length,
            report_date: metaInput.reportDate || (metaInput.stats && metaInput.stats.today) || '',
            stats: metaInput.stats || {},
            is_active: true
        },
        prefer: 'return=representation'
    });
    const metaRow = Array.isArray(insertedMeta) ? insertedMeta[0] : insertedMeta;
    if (!metaRow || metaRow.id == null) throw new Error('Supabase did not return stock_upload_meta id.');
    const uploadId = metaRow.id;

    try {
        await querySupabase(`stock_snapshot?id=gte.0`, {
            schema: PORTAL_USERS_SCHEMA,
            method: 'DELETE',
            prefer: 'return=minimal'
        });
    } catch (e) {
        console.warn('[Stock Supabase] clear snapshot:', e.message);
    }

    for (let i = 0; i < publishedRows.length; i += STOCK_INSERT_BATCH) {
        const chunk = publishedRows.slice(i, i + STOCK_INSERT_BATCH).map((r) => stockRowToDb(r, uploadId));
        await querySupabase('stock_snapshot', {
            schema: PORTAL_USERS_SCHEMA,
            method: 'POST',
            body: chunk,
            prefer: 'return=minimal'
        });
    }
    try {
        await putStockCsvToStorage_(stockToCsv(publishedRows));
    } catch (e) {
        if (stockStorageOrigin_()) throw e;
        console.warn('[Stock Supabase] storage snapshot.csv:', e.message);
    }
    return stockMetaFromDb_(metaRow);
}

async function insertStockMetaOnly_(metaInput, publishedCount) {
    try {
        await querySupabase(`stock_upload_meta?is_active=eq.true`, {
            schema: PORTAL_USERS_SCHEMA,
            method: 'PATCH',
            body: { is_active: false },
            prefer: 'return=minimal'
        });
    } catch (e) {
        console.warn('[Stock Supabase] deactivate previous:', e.message);
    }
    const insertedMeta = await querySupabase('stock_upload_meta', {
        schema: PORTAL_USERS_SCHEMA,
        method: 'POST',
        body: {
            uploaded_by: metaInput.uploadedBy || '',
            original_name: metaInput.originalName || '',
            sheet_name: metaInput.sheetName || '',
            published_rows: Number(publishedCount) || 0,
            report_date: metaInput.reportDate || (metaInput.stats && metaInput.stats.today) || '',
            stats: metaInput.stats || {},
            is_active: true
        },
        prefer: 'return=representation'
    });
    const metaRow = Array.isArray(insertedMeta) ? insertedMeta[0] : insertedMeta;
    if (!metaRow || metaRow.id == null) throw new Error('Supabase did not return stock_upload_meta id.');
    return stockMetaFromDb_(metaRow);
}

app.get('/api/stock/meta', async (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveStockUser_(req);
    const canUpload = canUploadStock_(user);
    let source = 'google_sheet_fallback';
    let meta = readLocalStockMeta_();
    const hasLocal = fs.existsSync(STOCK_CSV_FILE);
    try {
        const sb = await fetchActiveStockMeta_();
        if (sb) {
            meta = stockMetaFromDb_(sb);
            source = stockStorageOrigin_() ? 'supabase_storage' : 'supabase';
        } else if (hasLocal) source = 'local';
    } catch (e) {
        if (hasLocal) source = 'local';
    }
    if (stockStorageOrigin_()) source = 'supabase_storage';
    const version = snapshotVersion_(meta) || null;
    let uploadUrl = '';
    if (stockStorageOrigin_() && canUpload) {
        try {
            const signed = await createStockSignedUpload_();
            uploadUrl = signed.signedUrl;
        } catch (e) {
            console.warn('[Stock meta] signed upload URL:', e.message);
        }
    }
    res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
    const sheetMirror = !!STOCK_SHEET_SCRIPT_URL && !stockStorageOrigin_();
    return res.json({
        status: 'success',
        canUpload,
        isAdmin: String((user && user.role) || '').trim().toLowerCase() === 'admin',
        hasLocalDataset: hasLocal,
        meta,
        version,
        sheetScriptUrl: canUpload && sheetMirror ? STOCK_SHEET_SCRIPT_URL : '',
        uploadUrl,
        csvUrl: stockStorageOrigin_()
            ? stockPublicCsvUrl_(version)
            : (sheetMirror ? STOCK_SHEET_FALLBACK_URL : null),
        source,
        setupHint:
            source === 'google_sheet_fallback'
                ? 'Run scripts/create_insight_project_gmasnqeb.sql then set INSIGHT_LIVE + STOCK_USE_STORAGE after copy.'
                : null
    });
});

app.get('/api/stock/dataset', async (req, res) => {
    if (stockStorageOrigin_()) {
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        return res.redirect(302, stockPublicCsvUrl_());
    }
    if (STOCK_SHEET_SCRIPT_URL) {
        res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
        return res.redirect(302, STOCK_SHEET_FALLBACK_URL);
    }
    try {
        try {
            const fromSb = await fetchStockCsvFromSupabase_();
            if (fromSb && fromSb.csv) {
                return sendDatasetCsv_(req, res, fromSb.csv, {
                    etag: datasetEtag_(snapshotVersion_(fromSb.meta) || 'sb'),
                    headers: { 'X-Stock-Source': 'supabase' }
                });
            }
        } catch (e) {
            console.warn('[Stock dataset] Supabase read failed:', e.message);
        }
        if (fs.existsSync(STOCK_CSV_FILE)) {
            const localCsv = fs.readFileSync(STOCK_CSV_FILE, 'utf8');
            return sendDatasetCsv_(req, res, localCsv, {
                etag: datasetEtag_(snapshotVersion_(readLocalStockMeta_()) || 'local'),
                headers: { 'X-Stock-Source': 'local' }
            });
        }
        const csv = await fetchSheet(STOCK_SHEET_FALLBACK_URL);
        return sendDatasetCsv_(req, res, csv, {
            headers: { 'X-Stock-Source': 'google_sheet_fallback' }
        });
    } catch (err) {
        console.error('[Stock dataset] Error:', err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/stock/upload', (req, res) => {
    nscUpload.single('file')(req, res, async (err) => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        try {
            if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
            const uploadUser = await resolveStockUser_(req);
            if (!canUploadStock_(uploadUser)) {
                return res.status(403).json({
                    status: 'error',
                    message: 'Stock upload is not authorised. Ask an admin to enable Stock Upload in User Management.'
                });
            }
            if (!req.file || !req.file.buffer) {
                return res.status(400).json({ status: 'error', message: 'No file uploaded.' });
            }
            const reportDateRaw = String((req.body && req.body.reportDate) || '').trim();
            if (!reportDateRaw) {
                return res.status(400).json({
                    status: 'error',
                    message: 'Report date is required (shown as stock as-of date).'
                });
            }
            const originalName = req.file.originalname || 'stock_upload.xlsx';
            const result = processStockWorkbook(req.file.buffer, originalName, { reportDate: reportDateRaw });
            const baseMeta = {
                uploadedAt: new Date().toISOString(),
                uploadedBy: uploadUser.Username || uploadUser.username || 'user',
                originalName,
                sheetName: result.sheetName,
                stats: result.stats,
                publishedRows: result.published.length,
                reportDate: result.reportDateUsed || reportDateRaw
            };
            writeLocalStockBackup_(result.csv, baseMeta);

            let supabaseMeta = null;
            let supabaseError = null;
            try {
                supabaseMeta = await publishStockToSupabase_(result.published, baseMeta);
                baseMeta.supabaseUploadId = supabaseMeta && supabaseMeta.supabaseUploadId;
                baseMeta.source = 'supabase';
                writeLocalStockBackup_(result.csv, baseMeta);
            } catch (e) {
                supabaseError = e.message;
                console.error('[Stock upload] Supabase publish failed:', e.message);
                baseMeta.source = 'local';
                baseMeta.supabaseError = supabaseError;
                writeLocalStockBackup_(result.csv, baseMeta);
            }

            return res.json({
                status: 'success',
                message: supabaseMeta
                    ? `Published ${baseMeta.publishedRows} stock rows.`
                    : `Saved ${baseMeta.publishedRows} rows locally, but live publish failed (${supabaseError}).`,
                meta: baseMeta,
                supabase: supabaseMeta ? 'ok' : 'failed',
                supabaseError
            });
        } catch (e) {
            console.error('[Stock upload] Error:', e.message);
            return res.status(500).json({ status: 'error', message: e.message });
        }
    });
});

/**
 * Browser-cleaned stock publish (Vercel-safe).
 * Authorized users process Excel in the browser; only cleaned CSV is posted.
 */
app.post('/api/stock/publish', (req, res) => {
    nscUpload.single('csv')(req, res, async (err) => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        try {
            if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
            const uploadUser = await resolveStockUser_(req);
            if (!canUploadStock_(uploadUser)) {
                return res.status(403).json({
                    status: 'error',
                    message: 'Stock upload is not authorised. Ask an admin to enable Stock Raw Upload in User Management.'
                });
            }

            const body = req.body || {};
            const sheetMirror = String(body.sheetMirror || '') === '1';
            const storagePublished = String(body.storagePublished || '') === '1';
            let csv = '';
            if (req.file && req.file.buffer) {
                csv = req.file.buffer.toString('utf8').trim();
            } else {
                csv = String(body.csv || '').trim();
            }
            const reportDateRaw = String(body.reportDate || '').trim();
            const originalName = String(body.originalName || 'stock_client.csv').trim() || 'stock_client.csv';
            const sheetName = String(body.sheetName || 'Sheet1').trim() || 'Sheet1';
            let clientStats = {};
            try {
                clientStats = body.stats ? JSON.parse(String(body.stats)) : {};
            } catch (_) {
                clientStats = {};
            }
            if (!clientStats || typeof clientStats !== 'object') clientStats = {};

            if (!reportDateRaw) {
                return res.status(400).json({
                    status: 'error',
                    message: 'Report date is required (shown as stock as-of date).'
                });
            }

            if (stockAllotmentVmConfigured_() && csv) {
                try {
                    const vmResponse = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/stock-vm/snapshot', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'text/csv',
                            'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET,
                            'X-Report-Date': reportDateRaw,
                            'X-Published-Rows': String(body.publishedRows || clientStats.publishedRows || ''),
                            'X-Uploaded-By': uploadUser.Username || uploadUser.username || req.user.Username || 'user',
                            'X-Original-Name': originalName
                        },
                        body: csv,
                        redirect: 'follow'
                    });
                    const vmData = await vmResponse.json().catch(() => ({}));
                    if (!vmResponse.ok || vmData.status === 'error') {
                        return res.status(vmResponse.ok ? 400 : 502).json({
                            status: 'error',
                            message: vmData.error || 'Stock VM snapshot publish failed.'
                        });
                    }
                    // Best-effort dual-publish into per-zone .csv.gz store
                    dualPublishZoneSnapshot_('stock', csv, reportDateRaw).catch(() => {});
                    return res.json({
                        status: 'success',
                        message: `Published ${body.publishedRows || vmData.meta?.publishedRows || clientStats.publishedRows || 0} stock rows to Oracle VM.`,
                        meta: vmData.meta,
                        version: snapshotVersion_(vmData.meta) || null,
                        source: 'oracle_vm'
                    });
                } catch (e) {
                    return res.status(502).json({
                        status: 'error',
                        message: 'Oracle VM stock snapshot bridge is unavailable.',
                        detail: e.message
                    });
                }
            }

            if (sheetMirror || storagePublished) {
                const publishedCount = Number(body.publishedRows || clientStats.publishedRows) || 0;
                const reportLabel = String(clientStats.today || body.reportDateUsed || reportDateRaw).trim();
                const stats = {
                    rawRows: Number(clientStats.rawRows) || publishedCount,
                    publishedRows: publishedCount,
                    skippedRows: Number(clientStats.skippedRows) || 0,
                    rowsWithCategory: Number(clientStats.rowsWithCategory) || 0,
                    today: reportLabel
                };
                const origin = storagePublished ? 'supabase_storage' : 'google_sheet';
                const baseMeta = {
                    uploadedAt: new Date().toISOString(),
                    uploadedBy: uploadUser.Username || uploadUser.username || req.user.Username || 'user',
                    originalName,
                    sheetName,
                    stats,
                    publishedRows: publishedCount,
                    reportDate: reportLabel,
                    publishMode: origin,
                    source: origin
                };
                try {
                    const supabaseMeta = await insertStockMetaOnly_(baseMeta, publishedCount);
                    baseMeta.supabaseUploadId = supabaseMeta && supabaseMeta.supabaseUploadId;
                } catch (e) {
                    console.warn('[Stock publish] meta only:', e.message);
                    baseMeta.supabaseError = e.message;
                }
                return res.json({
                    status: 'success',
                    message: storagePublished
                        ? `Published ${publishedCount} stock rows to Supabase Storage.`
                        : `Published ${publishedCount} stock rows to Google Sheet.`,
                    meta: baseMeta,
                    version: snapshotVersion_(baseMeta) || null,
                    supabase: baseMeta.supabaseUploadId ? 'ok' : 'skipped',
                    source: origin
                });
            }

            if (!csv) {
                return res.status(400).json({
                    status: 'error',
                    message: 'Missing cleaned CSV. Process the Excel in the browser first.'
                });
            }

            const published = stockPublishedFromCsv(csv);
            if (!published.length) {
                return res.status(400).json({ status: 'error', message: 'Cleaned CSV has no data rows.' });
            }

            const csvOut = stockToCsv(published);
            const reportLabel = String(clientStats.today || body.reportDateUsed || reportDateRaw).trim();
            const stats = {
                rawRows: Number(clientStats.rawRows) || published.length,
                publishedRows: published.length,
                skippedRows: Number(clientStats.skippedRows) || 0,
                rowsWithCategory: Number(clientStats.rowsWithCategory) || 0,
                today: reportLabel
            };
            const baseMeta = {
                uploadedAt: new Date().toISOString(),
                uploadedBy: uploadUser.Username || uploadUser.username || req.user.Username || 'user',
                originalName,
                sheetName,
                stats,
                publishedRows: published.length,
                reportDate: reportLabel,
                publishMode: 'browser'
            };

            writeLocalStockBackup_(csvOut, baseMeta);

            let supabaseMeta = null;
            let supabaseError = null;
            try {
                supabaseMeta = await publishStockToSupabase_(published, baseMeta);
                baseMeta.supabaseUploadId = supabaseMeta && supabaseMeta.supabaseUploadId;
                baseMeta.source = 'supabase';
                writeLocalStockBackup_(csvOut, baseMeta);
            } catch (e) {
                supabaseError = e.message;
                console.error('[Stock publish] publish failed:', e.message);
                baseMeta.source = 'local';
                baseMeta.supabaseError = supabaseError;
                writeLocalStockBackup_(csvOut, baseMeta);
            }

            console.log(
                `[Stock publish] ${baseMeta.uploadedBy} published ${baseMeta.publishedRows} rows` +
                    ` from ${originalName} (ok=${!!supabaseMeta})`
            );

            return res.json({
                status: 'success',
                message: supabaseMeta
                    ? `Published ${baseMeta.publishedRows} stock rows.`
                    : `Saved ${baseMeta.publishedRows} rows locally, but live publish failed (${supabaseError}).`,
                meta: baseMeta,
                supabase: supabaseMeta ? 'ok' : 'failed',
                supabaseError
            });
        } catch (e) {
            console.error('[Stock publish] Error:', e.message);
            return res.status(500).json({ status: 'error', message: e.message });
        }
    });
});

const DEFECTIVE_SPREADSHEET_ID = '1dMLSX2bZBqZMPooh7_CrniCjqgy4MijaFW62GKJJldA';
const DEFECTIVE_SUMMARY_GID = 0;
const DEFECTIVE_DETAILS_GID = 1638574999;
function defectiveExportCsvUrl_(gid) {
    return `https://docs.google.com/spreadsheets/d/${DEFECTIVE_SPREADSHEET_ID}/export?format=csv&gid=${gid}`;
}
const DEFECTIVE_SHEET_SCRIPT_URL = String(
    process.env.DEFECTIVE_SHEET_SCRIPT_URL ||
        'https://script.google.com/macros/s/AKfycbzULRzoJRMlt_x3nlEo6RLFVzELgwAD5Z7f8JuvqwxBgC6cpc0BF7dynKwBg0hNIkBn/exec'
).trim();

function canUploadDefective_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    if (flagAuthoYes_(
        user['defective-upload-autho'] != null ? user['defective-upload-autho'] : user.defective_upload_autho
    )) {
        return true;
    }
    const username = String((user.Username || user.username) || '')
        .trim()
        .toLowerCase();
    return username === 'dm1';
}

async function resolveDefectiveUser_(req) {
    const session = req.user || null;
    try {
        const users = await getLoginCredentials({ forceRefresh: true });
        const key = String((session && session.Username) || '').trim().toLowerCase();
        const fresh = users.find((u) => u.Username && String(u.Username).trim().toLowerCase() === key);
        if (fresh) {
            if (!isPortalAdmin_(fresh) && isPortalAdmin_(session)) {
                fresh.role = session.role || 'admin';
            }
            return fresh;
        }
    } catch (e) {
        console.warn('[Defective auth] profile refresh failed:', e.message);
    }
    return session;
}

const DEFECTIVE_META_FILE = path.join(NSC_DATA_DIR, 'defective_meta.json');
let cachedRemoteDefectiveMeta_ = null;
let lastRemoteDefectiveMetaFetch_ = 0;

async function readDefectiveMeta_() {
    try {
        if (fs.existsSync(DEFECTIVE_META_FILE)) {
            return JSON.parse(fs.readFileSync(DEFECTIVE_META_FILE, 'utf8'));
        }
    } catch (_) {}

    const now = Date.now();
    if (cachedRemoteDefectiveMeta_ && (now - lastRemoteDefectiveMetaFetch_ < 60000)) {
        return cachedRemoteDefectiveMeta_;
    }
    const root = String(NEW_INSIGHT_URL || INSIGHT_URL || '').replace(/\/$/, '');
    if (root) {
        try {
            const url = `${root}/storage/v1/object/public/reports/defective/meta.json`;
            const r = await fetch(url);
            if (r.ok) {
                const data = await r.json();
                cachedRemoteDefectiveMeta_ = data;
                lastRemoteDefectiveMetaFetch_ = now;
                return data;
            }
        } catch (_) {}
    }
    return null;
}

function canSyncDefective_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const flag = user['defective-upload-autho'] != null ? user['defective-upload-autho'] : user.defective_upload_autho;
    if (flagAuthoYes_(flag)) return true;
    const username = String((user.Username || user.username) || '').trim().toLowerCase();
    return username === 'dm1';
}

app.get('/api/defective/meta', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDefectiveUser_(req);
    const canUpload = canUploadDefective_(user);
    const canSync = canSyncDefective_(user);
    const meta = await readDefectiveMeta_();

    let summaryGid = DEFECTIVE_SUMMARY_GID;
    let detailsGid = DEFECTIVE_DETAILS_GID;
    const fallbackSummaryUrl = defectiveExportCsvUrl_(summaryGid);
    const fallbackDetailsUrl = defectiveExportCsvUrl_(detailsGid);

    const version = (meta && meta.version) || '';
    const summaryCsvUrl = (meta && meta.summaryCsvUrl) ? meta.summaryCsvUrl : fallbackSummaryUrl;
    const detailsCsvUrl = (meta && meta.detailsCsvUrl) ? meta.detailsCsvUrl : fallbackDetailsUrl;

    res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
    return res.json({
        status: 'success',
        canUpload,
        canSync,
        vmConfigured: stockAllotmentVmConfigured_(),
        isAdmin: isPortalAdmin_(user),
        sheetScriptUrl: canUpload && DEFECTIVE_SHEET_SCRIPT_URL ? DEFECTIVE_SHEET_SCRIPT_URL : '',
        spreadsheetId: DEFECTIVE_SPREADSHEET_ID,
        summaryCsvUrl,
        detailsCsvUrl,
        version: version || null,
        reportDate: (meta && meta.reportDate) || null,
        stats: (meta && meta.stats) || null,
        uploadMeta: (meta && meta.stats) || meta || null,
        source: (meta && meta.source) || 'google_sheet',
        setupHint: null
    });
});

app.post('/api/defective/sync', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDefectiveUser_(req);
    if (!canSyncDefective_(user)) {
        return res.status(403).json({
            status: 'error',
            message: 'Not authorized to sync defective meter data. Ask an admin to grant permission.'
        });
    }

    try {
        console.log(`[Defective Sync] Triggered by user: ${user.Username || user.username || 'unknown'}`);
        const { syncDefectiveToSupabase } = require('./scripts/sync_defective_to_supabase');
        const meta = await syncDefectiveToSupabase();

        cachedRemoteDefectiveMeta_ = meta;
        lastRemoteDefectiveMetaFetch_ = Date.now();

        try {
            await logAdminAction(req, 'sync_defective', {
                target: 'reports/defective',
                details: `Synced Defective Meter: ${meta.stats.totalDefective} meters (${meta.stats.summaryRows} summary, ${meta.stats.detailsRows} details)`
            });
        } catch (_) {}

        return res.json({
            status: 'success',
            message: `Defective Meter sync complete! Total: ${meta.stats.totalDefective} meters.`,
            meta
        });
    } catch (err) {
        console.error('[Defective Sync] Failed:', err.message);
        return res.status(500).json({
            status: 'error',
            message: `Sync failed: ${err.message}`
        });
    }
});

app.post('/api/defective/publish-vm', async (req, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({ status: 'error', message: 'Unauthorized' });
        }
        const uploadUser = await resolveDefectiveUser_(req);
        if (!canUploadDefective_(uploadUser)) {
            return res.status(403).json({
                status: 'error',
                message: 'Not authorized to publish defective meter data.'
            });
        }
        if (!stockAllotmentVmConfigured_()) {
            return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
        }

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const dataset = String(body.dataset || 'defective').trim().toLowerCase();
        if (dataset !== 'defective' && dataset !== 'defective_details') {
            return res.status(400).json({ status: 'error', message: 'Invalid dataset (expected defective or defective_details).' });
        }

        let csvText = '';
        if (body.csvGzipBase64 && typeof body.csvGzipBase64 === 'string') {
            const gzBuf = Buffer.from(body.csvGzipBase64, 'base64');
            csvText = zlib.gunzipSync(gzBuf).toString('utf8');
        } else if (typeof body.csvText === 'string') {
            csvText = body.csvText;
        }
        if (!csvText || !csvText.trim()) {
            return res.status(400).json({ status: 'error', message: 'CSV payload is empty.' });
        }

        const reportDate = String(body.reportDate || '').trim();
        const zoneId = userZoneId_(uploadUser);
        const qs = new URLSearchParams({
            dataset,
            replaceScope: 'zone',
            defaultZoneId: zoneId
        });
        if (reportDate) qs.set('reportDate', reportDate);

        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/ingest?' + qs.toString(), {
            method: 'POST',
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: csvText
        });
        const vmData = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || vmData.status !== 'success') {
            return res.status(502).json({
                status: 'error',
                message: vmData.error || ('VM ingest failed (HTTP ' + vmRes.status + ')')
            });
        }

        const zInfo = (vmData.zones && (vmData.zones[zoneId] || Object.values(vmData.zones)[0])) || {};
        console.log(
            `[Defective publish-vm] ${uploadUser.Username || 'user'} published ${dataset} (${zInfo.rowsTotal || 0} rows, ver=${zInfo.version || ''})`
        );
        if (dataset === 'defective') {
            try {
                await logAdminAction(req, 'publish_defective_vm', {
                    target: `zones/${zoneId}/defective`,
                    details: `Published Defective Meter to VM: ${zInfo.rowsTotal || 0} summary rows (source: ${Number(body.sourceRows) || 0} rows, reportDate: ${reportDate || 'n/a'})`
                });
            } catch (_) {}
        }

        return res.json({
            status: 'success',
            dataset,
            version: zInfo.version || '',
            rowsTotal: zInfo.rowsTotal || 0,
            unmappedRows: vmData.unmappedRows || 0,
            reportDate: vmData.reportDate || reportDate,
            updatedAt: vmData.updatedAt || new Date().toISOString()
        });
    } catch (e) {
        console.error('[Defective publish-vm] Error:', e.message);
        return res.status(500).json({ status: 'error', message: e.message });
    }
});

const DISCONNECTION_META_FILE = path.join(NSC_DATA_DIR, 'disconnection_meta.json');
const DISCONNECTION_SHEET_FALLBACK_URL =
    'https://docs.google.com/spreadsheets/d/e/2PACX-1vSkl9m38XuD5aewajE7Fc0hucP9DWz1UwEqJZeu5wELWZivSEEXWrhl7RiHFSezGeGiGdDB53s1bWit/pub?gid=0&single=true&output=csv';

let cachedRemoteDisconMeta_ = null;
let lastRemoteDisconMetaFetch_ = 0;

async function readDisconnectionMeta_() {
    try {
        if (fs.existsSync(DISCONNECTION_META_FILE)) {
            return JSON.parse(fs.readFileSync(DISCONNECTION_META_FILE, 'utf8'));
        }
    } catch (_) {}

    const now = Date.now();
    if (cachedRemoteDisconMeta_ && (now - lastRemoteDisconMetaFetch_ < 60000)) {
        return cachedRemoteDisconMeta_;
    }
    const root = String(NEW_INSIGHT_URL || INSIGHT_URL || '').replace(/\/$/, '');
    if (!root) return null;
    try {
        const url = `${root}/storage/v1/object/public/reports/disconnection/meta.json`;
        const res = await fetch(url);
        if (res.ok) {
            cachedRemoteDisconMeta_ = await res.json();
            lastRemoteDisconMetaFetch_ = now;
            return cachedRemoteDisconMeta_;
        }
    } catch (_) {}
    return cachedRemoteDisconMeta_;
}

const DISCONNECTION_FOLLOWUP_SCRIPT_URL = String(
    process.env.DISCONNECTION_FOLLOWUP_SCRIPT_URL ||
        'https://script.google.com/macros/s/AKfycbxaczauxohDew8CYAfus161TrdzJ0AG6lRvxmxjJyxqIyQwEUVtrNuXc9M3uHzon7CB/exec'
).trim();

function canSyncDisconnection_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const flag = user['disconnection-sync-autho'] != null ? user['disconnection-sync-autho'] : user.disconnection_sync_autho;
    if (flagAuthoYes_(flag)) return true;
    const username = String((user.Username || user.username) || '').trim().toLowerCase();
    if (username === 'dm1') return true;
    const sheetsVal = String(user['sheets-autho'] || user.sheets_autho || '').trim().toLowerCase();
    if (sheetsVal.includes('discon') || sheetsVal.includes('sync')) return true;
    return false;
}

async function resolveDisconnectionUser_(req) {
    const session = req.user || null;
    try {
        const users = await getLoginCredentials({ forceRefresh: true });
        const key = String((session && session.Username) || '').trim().toLowerCase();
        const fresh = users.find((u) => u.Username && String(u.Username).trim().toLowerCase() === key);
        if (fresh) {
            if (!isPortalAdmin_(fresh) && isPortalAdmin_(session)) {
                fresh.role = session.role || 'admin';
            }
            return fresh;
        }
    } catch (e) {
        console.warn('[Discon auth] profile refresh failed:', e.message);
    }
    return session;
}

app.get('/api/disconnection/meta', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDisconnectionUser_(req);
    const canSync = canSyncDisconnection_(user);
    const meta = await readDisconnectionMeta_();
    res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
    return res.json({
        status: 'success',
        canSync,
        isAdmin: isPortalAdmin_(user),
        sheetScriptUrl: DISCONNECTION_FOLLOWUP_SCRIPT_URL,
        version: meta ? meta.version : null,
        reportDate: meta ? meta.reportDate : null,
        stats: meta ? meta.stats : null,
        csvUrl: meta && meta.csvUrl ? meta.csvUrl : DISCONNECTION_SHEET_FALLBACK_URL,
        source: meta ? meta.source : 'google_sheet'
    });
});

// Oracle VM-native Disconnection Tracker (Base Drive + Daily Payment + Daily Disconnection)
app.get('/api/disconnection/vm/meta', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const canUpload = canSyncDisconnection_(user);
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', canUpload, message: 'Oracle VM bridge is not configured.' });
    }
    try {
        const zoneId = userZoneId_(user);
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/discon-vm/meta?zone=' + encodeURIComponent(zoneId),
            { headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET } }
        );
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : 502).json({
            ...data,
            canUpload,
            isAdmin: isPortalAdmin_(user)
        });
    } catch (err) {
        return res.status(502).json({ status: 'error', canUpload, message: err.message });
    }
});

app.get('/api/disconnection/vm/base-ids', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!canSyncDisconnection_(user)) {
        return res.status(403).json({ status: 'error', message: 'Disconnection upload permission required.' });
    }
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    }
    try {
        const zoneId = userZoneId_(user);
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/discon-vm/base-ids?zone=' + encodeURIComponent(zoneId),
            { headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET } }
        );
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : 502).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: err.message });
    }
});

async function forwardDisconVmPost_(req, res, vmSubPath) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!canSyncDisconnection_(user)) {
        return res.status(403).json({ status: 'error', message: 'Disconnection upload permission required.' });
    }
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    }
    try {
        const zoneId = userZoneId_(user);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const payload = {
            ...body,
            zoneId,
            uploadedBy: user.Name || user.Username || user.username || 'user'
        };
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + vmSubPath + '?zone=' + encodeURIComponent(zoneId), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: JSON.stringify(payload)
        });
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : (vmRes.status === 400 ? 400 : 502)).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: err.message });
    }
}

app.post('/api/disconnection/vm/base', (req, res) => forwardDisconVmPost_(req, res, '/api/discon-vm/base'));
app.post('/api/disconnection/vm/payments', (req, res) => forwardDisconVmPost_(req, res, '/api/discon-vm/payments'));
app.post('/api/disconnection/vm/disconnections', (req, res) => forwardDisconVmPost_(req, res, '/api/discon-vm/disconnections'));

let isDisconSyncing_ = false;

app.post('/api/disconnection/sync', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDisconnectionUser_(req);
    if (!canSyncDisconnection_(user)) {
        return res.status(403).json({
            status: 'error',
            message: 'Not authorized to sync disconnection data. Ask an admin to grant permission.'
        });
    }
    if (isDisconSyncing_) {
        return res.status(429).json({
            status: 'error',
            message: 'A cloud sync is already in progress. Please wait a moment.'
        });
    }

    isDisconSyncing_ = true;
    try {
        console.log(`[Disconnection Sync] Triggered by user: ${user.Username || user.username || 'unknown'}`);
        const { syncDisconnectionToSupabase } = require('./scripts/sync_disconnection_to_supabase');
        const meta = await syncDisconnectionToSupabase();
        cachedRemoteDisconMeta_ = meta;
        lastRemoteDisconMetaFetch_ = Date.now();
        await logActivity({
            username: user.Username || user.username,
            name: user.Name || user.name,
            type: 'report_sync',
            details: `Synced Disconnection Tracker: ${meta.stats.totalConsumers} rows`
        });
        return res.json({
            status: 'success',
            message: `Successfully synced ${meta.stats.totalConsumers} consumers from Google Sheets to Cloud Cache.`,
            meta
        });
    } catch (err) {
        console.error('[Disconnection Sync] Failed:', err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    } finally {
        isDisconSyncing_ = false;
    }
});

// --- Pending Master Card Cloud Sync & Meta ---
const PENDING_MC_META_FILE = path.join(NSC_DATA_DIR, 'pending_mc_meta.json');
const PENDING_MC_SHEET_FALLBACK_URL =
    'https://docs.google.com/spreadsheets/d/e/2PACX-1vQmOUW4jxUtEGWhPHaoNBsvpBcGzhHJZRUx_9mxFBp91sfg4yD8WIqIK_xv0vlFs2yP-Ljz09JW1U2c/pub?gid=0&single=true&output=csv';

let cachedRemotePendingMcMeta_ = null;
let lastRemotePendingMcMetaFetch_ = 0;

async function readPendingMcMeta_() {
    try {
        if (fs.existsSync(PENDING_MC_META_FILE)) {
            return JSON.parse(fs.readFileSync(PENDING_MC_META_FILE, 'utf8'));
        }
    } catch (_) {}

    const now = Date.now();
    if (cachedRemotePendingMcMeta_ && now - lastRemotePendingMcMetaFetch_ < 60000) {
        return cachedRemotePendingMcMeta_;
    }

    const root = String(NEW_INSIGHT_URL || INSIGHT_URL || '').replace(/\/$/, '');
    if (root) {
        try {
            const url = `${root}/storage/v1/object/public/reports/pending_mc/meta.json`;
            const r = await fetch(url);
            if (r.ok) {
                const data = await r.json();
                cachedRemotePendingMcMeta_ = data;
                lastRemotePendingMcMetaFetch_ = now;
                return data;
            }
        } catch (_) {}
    }
    return cachedRemotePendingMcMeta_;
}

function canSyncPendingMc_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const flag = user['pending-mc-sync-autho'] != null ? user['pending-mc-sync-autho'] : user.pending_mc_sync_autho;
    if (flagAuthoYes_(flag)) return true;
    const username = String((user.Username || user.username) || '').trim().toLowerCase();
    if (username === 'dm1') return true;
    const sheetsVal = String(user['sheets-autho'] || user.sheets_autho || '').trim().toLowerCase();
    if (sheetsVal.includes('mc') || sheetsVal.includes('pending') || sheetsVal.includes('sync')) return true;
    return false;
}

app.get('/api/pending-mc/meta', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDisconnectionUser_(req);
    const canSync = canSyncPendingMc_(user);
    const meta = await readPendingMcMeta_();
    res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
    return res.json({
        status: 'success',
        canSync,
        canUpload: canSync,
        isAdmin: isPortalAdmin_(user),
        version: meta ? meta.version : null,
        reportDate: meta ? meta.reportDate : null,
        stats: meta ? meta.stats : null,
        csvUrl: meta && meta.csvUrl ? meta.csvUrl : PENDING_MC_SHEET_FALLBACK_URL,
        source: meta ? meta.source : 'google_sheet'
    });
});

// Consumer-wise Unbilled Detail (Summary + Selective Consumers + Daily Trends)
app.get('/api/unbilled-detail/meta', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const canUpload = canUploadUnbilled_(user);
    const zoneId = userZoneId_(user) || 'malda';
    let info = null;
    if (stockAllotmentVmConfigured_()) {
        try {
            const vmRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/api/unbilled-detail-vm/meta?zone=' + encodeURIComponent(zoneId),
                { headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET }, signal: AbortSignal.timeout(4000) }
            );
            const data = await vmRes.json().catch(() => ({}));
            if (vmRes.ok && data.status === 'success') info = data.meta || null;
        } catch (_) {}
    }
    return res.json({
        status: 'success',
        canUpload,
        reportDate: info ? info.reportDate || null : null,
        updatedAt: info ? info.updatedAt || null : null,
        stats: info ? { rows: info.rows || 0 } : null
    });
});

app.get('/api/unbilled-detail/trends', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=60');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!stockAllotmentVmConfigured_()) return res.json({ status: 'success', days: [] });
    try {
        const zoneId = userZoneId_(req.user) || 'malda';
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/unbilled-detail-vm/trends?zone=' + encodeURIComponent(zoneId),
            { headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET }, signal: AbortSignal.timeout(5000) }
        );
        const data = await vmRes.json().catch(() => ({}));
        return res.json({ status: 'success', days: (vmRes.ok && Array.isArray(data.days)) ? data.days : [] });
    } catch (_) {
        return res.json({ status: 'success', days: [] });
    }
});

app.post('/api/unbilled-detail/upsert', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!canUploadUnbilled_(user)) return res.status(403).json({ status: 'error', message: 'Not authorized to upload Unbilled data.' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'Oracle VM is not configured.' });
    try {
        const zoneId = userZoneId_(user) || 'malda';
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/unbilled-detail-vm/upsert?zone=' + encodeURIComponent(zoneId),
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
                body: JSON.stringify(req.body || {}),
                signal: AbortSignal.timeout(20000)
            }
        );
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.status).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: err.message || 'VM upsert failed.' });
    }
});

// Disconnection Disputes / Govt / School persistent register
app.get('/api/disconnection/disputes', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const isAdmin = isPortalAdmin_(user);
    const zoneId = userZoneId_(user) || 'malda';
    if (!stockAllotmentVmConfigured_()) {
        return res.json({ status: 'success', records: {}, isAdmin, vmReady: false });
    }
    try {
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/discon-disputes-vm/list?zone=' + encodeURIComponent(zoneId),
            { headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET }, signal: AbortSignal.timeout(5000) }
        );
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || data.status !== 'success') {
            return res.json({ status: 'success', records: {}, isAdmin, vmReady: false });
        }
        return res.json({ status: 'success', records: data.records || {}, updatedAt: data.updatedAt || null, isAdmin, vmReady: true });
    } catch (_) {
        return res.json({ status: 'success', records: {}, isAdmin, vmReady: false });
    }
});

app.post('/api/disconnection/disputes', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const zoneId = userZoneId_(user) || 'malda';
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM is not configured.' });
    }
    const actor = String(user.name || user.Name || user.username || user.Username || 'user').trim();
    try {
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/discon-disputes-vm/upsert?zone=' + encodeURIComponent(zoneId),
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
                body: JSON.stringify({ ...(req.body || {}), actor }),
                signal: AbortSignal.timeout(8000)
            }
        );
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.status).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: err.message || 'VM update failed.' });
    }
});

app.post('/api/disconnection/disputes/resolve', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const isAdmin = isPortalAdmin_(user);
    if (!isAdmin) return res.status(403).json({ status: 'error', message: 'Only Admin can resolve or reopen cases.' });
    const zoneId = userZoneId_(user) || 'malda';
    const actor = String(user.name || user.Name || user.username || user.Username || 'admin').trim();
    try {
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/discon-disputes-vm/resolve?zone=' + encodeURIComponent(zoneId),
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
                body: JSON.stringify({ ...(req.body || {}), isAdmin: true, actor }),
                signal: AbortSignal.timeout(8000)
            }
        );
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.status).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: err.message || 'VM resolve failed.' });
    }
});

function isIcdsAdmin_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const flag = user['icds-admin-edit'] != null ? user['icds-admin-edit'] : user.icds_admin_edit;
    return flagAuthoYes_(flag);
}

app.get('/api/icds/updates', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const isAdmin = isIcdsAdmin_(user);
    const zoneId = userZoneId_(user) || 'malda';
    if (!stockAllotmentVmConfigured_()) {
        return res.json({ status: 'success', records: {}, isAdmin, canEdit: true, vmReady: false });
    }
    try {
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/icds-vm/updates?zone=' + encodeURIComponent(zoneId),
            { headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET }, signal: AbortSignal.timeout(5000) }
        );
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || data.status !== 'success') {
            return res.json({ status: 'success', records: {}, isAdmin, canEdit: true, vmReady: false });
        }
        return res.json({
            status: 'success',
            records: data.records || {},
            updatedAt: data.updatedAt || null,
            isAdmin,
            canEdit: true,
            vmReady: true
        });
    } catch (_) {
        return res.json({ status: 'success', records: {}, isAdmin, canEdit: true, vmReady: false });
    }
});

app.post('/api/icds/update', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const isAdmin = isIcdsAdmin_(user);
    const zoneId = userZoneId_(user) || 'malda';
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM is not configured.' });
    }
    const body = req.body || {};
    const awcKey = String(body.awcKey || '').trim();
    if (!awcKey) return res.status(400).json({ status: 'error', message: 'awcKey is required.' });

    // For non-admin CCC users, enforce CCC scope if the user has a locked office code
    if (!isAdmin) {
        const userCode = String(user.office_code || user.ccc_code || user['CCC Code'] || '').replace(/\D+/g, '');
        const rowCode = String(body.cccCode || '').replace(/\D+/g, '');
        if (userCode.length === 7 && rowCode.length === 7 && userCode !== rowCode) {
            return res.status(403).json({ status: 'error', message: 'You can only update AWCs under your own CCC.' });
        }
    }

    const actor = String(user.name || user.Name || user.username || user.Username || 'user').trim();
    try {
        const vmRes = await fetch(
            STOCK_ALLOTMENT_VM_URL + '/api/icds-vm/update?zone=' + encodeURIComponent(zoneId),
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
                body: JSON.stringify({
                    awcKey,
                    fields: body.fields || {},
                    baseLocked: body.baseLocked || {},
                    isAdmin,
                    actor
                }),
                signal: AbortSignal.timeout(8000)
            }
        );
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.status).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: err.message || 'VM update failed.' });
    }
});

app.get('/api/accident/meta', async (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const canUpload = isPortalAdmin_(user) || canUploadEoffice_(user);
    let info = null;
    if (stockAllotmentVmConfigured_()) {
        try {
            const zId = userZoneId_(user) || 'malda';
            const vmCtrl = new AbortController();
            const vmT = setTimeout(() => vmCtrl.abort(), 3000);
            const vmRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/manifest.json',
                { signal: vmCtrl.signal }
            ).finally(() => clearTimeout(vmT));
            if (vmRes && vmRes.ok) {
                const mf = await vmRes.json().catch(() => null);
                const ds = mf && mf.datasets ? mf.datasets : {};
                if (ds.accident) info = ds.accident;
            }
        } catch (_) {}
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
        status: 'success',
        canUpload,
        isAdmin: isPortalAdmin_(user),
        version: info ? info.version || null : null,
        reportDate: info ? info.reportDate || null : null,
        updatedAt: info ? info.updatedAt || null : null,
        stats: info ? { rows: info.rows || 0 } : null,
        source: 'oracle_vm'
    });
});

app.post('/api/accident/publish-vm', async (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!(isPortalAdmin_(user) || canUploadEoffice_(user))) {
        return res.status(403).json({ status: 'error', message: 'Admin permission required to upload Accident reports.' });
    }
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM is not configured.' });
    }
    try {
        let csvText = '';
        if (req.body && typeof req.body.csvGzipBase64 === 'string' && req.body.csvGzipBase64.length) {
            csvText = zlib.gunzipSync(Buffer.from(req.body.csvGzipBase64, 'base64')).toString('utf8');
        } else if (req.body && typeof req.body.csvText === 'string') {
            csvText = req.body.csvText;
        }
        if (!csvText || !csvText.trim()) {
            return res.status(400).json({ status: 'error', message: 'Empty CSV payload.' });
        }
        const reportDate = String((req.body && req.body.reportDate) || '').trim();
        const published = await dualPublishZoneSnapshot_('accident', csvText, reportDate);
        if (!published) {
            return res.status(502).json({ status: 'error', message: 'VM publish returned empty response.' });
        }
        return res.json({
            status: 'success',
            version: published.version || null,
            rows: published.rows || 0,
            reportDate: reportDate || published.reportDate || null
        });
    } catch (err) {
        return res.status(500).json({ status: 'error', message: err.message || 'Publish failed' });
    }
});

function canUploadEoffice_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const flag = user['eoffice-upload-autho'] != null ? user['eoffice-upload-autho'] : user.eoffice_upload_autho;
    return flagAuthoYes_(flag);
}

function decodeMaybeGzip_(buf) {
    if (buf && buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        return zlib.gunzipSync(buf).toString('utf8');
    }
    return buf ? buf.toString('utf8') : '';
}

app.get('/api/docket-kpi/meta', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const canUpload = isPortalAdmin_(user) || flagAuthoYes_(user['docket-upload-autho'] != null ? user['docket-upload-autho'] : user.docket_upload_autho);
    let info = null;
    if (stockAllotmentVmConfigured_()) {
        try {
            const zId = userZoneId_(user) || 'malda';
            const vmCtrl = new AbortController();
            const vmT = setTimeout(() => vmCtrl.abort(), 3000);
            const vmRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/manifest.json',
                { signal: vmCtrl.signal }
            ).finally(() => clearTimeout(vmT));
            if (vmRes && vmRes.ok) {
                const mf = await vmRes.json().catch(() => null);
                const ds = mf && mf.datasets ? mf.datasets : {};
                if (ds.docket_kpi) info = ds.docket_kpi;
            }
        } catch (_) {}
    }
    return res.json({
        status: 'success',
        canUpload,
        version: info ? info.version || null : null,
        reportDate: info ? info.reportDate || null : null,
        updatedAt: info ? info.updatedAt || null : null,
        stats: info ? { rows: info.rows || 0 } : null,
        source: 'oracle_vm'
    });
});

app.post('/api/docket-kpi/publish-vm', async (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const canUpload = isPortalAdmin_(user) || flagAuthoYes_(user['docket-upload-autho'] != null ? user['docket-upload-autho'] : user.docket_upload_autho);
    if (!canUpload) return res.status(403).json({ status: 'error', message: 'Not authorized to publish Docket KPI.' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'Oracle VM is not configured.' });
    try {
        let csvText = '';
        if (req.body && typeof req.body.csvGzipBase64 === 'string' && req.body.csvGzipBase64.length) {
            csvText = zlib.gunzipSync(Buffer.from(req.body.csvGzipBase64, 'base64')).toString('utf8');
        } else if (req.body && typeof req.body.csvText === 'string') {
            csvText = req.body.csvText;
        }
        if (!csvText || !csvText.trim()) return res.status(400).json({ status: 'error', message: 'Empty summary CSV payload.' });
        const firstLine = csvText.split(/\r?\n/)[0].toUpperCase();
        if (!firstLine.includes('FY') || !firstLine.includes('CCC_CODE') || !firstLine.includes('SUM_MINS')) {
            return res.status(400).json({ status: 'error', message: 'Invalid Docket KPI summary headers.' });
        }

        const kpiLib = require('./lib/mzo_docket_kpi');
        const parseRows = (text) => {
            const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
            if (lines.length < 2) return [];
            const hdr = kpiLib.splitLine(lines[0], ',').map((h) => h.trim());
            const out = [];
            for (let i = 1; i < lines.length; i++) {
                const vals = kpiLib.splitLine(lines[i], ',');
                const o = {};
                for (let k = 0; k < hdr.length; k++) o[hdr[k]] = vals[k] != null ? vals[k].trim() : '';
                if (o.FY && o.MONTH && o.CCC_CODE) out.push(o);
            }
            return out;
        };

        const zId = userZoneId_(user) || 'malda';
        let existing = [];
        try {
            const vmCtrl = new AbortController();
            const vmT = setTimeout(() => vmCtrl.abort(), 8000);
            const prevRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/docket_kpi.csv.gz',
                { signal: vmCtrl.signal }
            ).finally(() => clearTimeout(vmT));
            if (prevRes && prevRes.ok) {
                existing = parseRows(decodeMaybeGzip_(Buffer.from(await prevRes.arrayBuffer())));
            }
        } catch (prevErr) {
            console.error('[docket-kpi] Failed to read existing summary for merge:', prevErr.message);
        }

        const incoming = parseRows(csvText);
        // Merge by FY|MONTH|CCC_CODE|CATEGORY|PROB_TYPE (incoming replaces matching keys, preserves other FYs)
        const byKey = new Map();
        const keyOf = (r) => `${r.FY}|${r.MONTH}|${r.CCC_CODE}|${r.CATEGORY}|${r.PROB_TYPE}`;
        existing.forEach((r) => byKey.set(keyOf(r), r));
        incoming.forEach((r) => byKey.set(keyOf(r), r));
        const merged = Array.from(byKey.values());
        merged.sort((a, b) => {
            if (a.FY !== b.FY) return a.FY.localeCompare(b.FY);
            const am = Number(a.MONTH) >= 4 ? Number(a.MONTH) - 4 : Number(a.MONTH) + 8;
            const bm = Number(b.MONTH) >= 4 ? Number(b.MONTH) - 4 : Number(b.MONTH) + 8;
            if (am !== bm) return am - bm;
            return String(a.CCC_CODE).localeCompare(String(b.CCC_CODE)) || String(a.PROB_TYPE).localeCompare(String(b.PROB_TYPE));
        });

        const finalCsv = kpiLib.buildCsv(merged);
        const reportDate = String((req.body && req.body.reportDate) || new Date().toISOString().slice(0, 10)).trim();
        const published = await dualPublishZoneSnapshot_('docket_kpi', finalCsv, reportDate);
        if (!published) return res.status(502).json({ status: 'error', message: 'VM publish returned empty response.' });
        return res.json({
            status: 'success',
            version: published.version || null,
            rows: published.rows || merged.length,
            incomingRows: incoming.length,
            existingRows: existing.length,
            reportDate: reportDate || published.reportDate || null
        });
    } catch (err) {
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

app.get('/api/eoffice/meta', async (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    const canUpload = canUploadEoffice_(user);
    let info = null;
    if (stockAllotmentVmConfigured_()) {
        try {
            const zId = userZoneId_(user) || 'malda';
            const vmCtrl = new AbortController();
            const vmT = setTimeout(() => vmCtrl.abort(), 3000);
            const vmRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/manifest.json',
                { signal: vmCtrl.signal }
            ).finally(() => clearTimeout(vmT));
            if (vmRes && vmRes.ok) {
                const mf = await vmRes.json().catch(() => null);
                const ds = mf && mf.datasets ? mf.datasets : {};
                if (ds.eoffice) info = ds.eoffice;
            }
        } catch (_) {}
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
        status: 'success',
        canUpload,
        isAdmin: isPortalAdmin_(user),
        version: info ? info.version || null : null,
        reportDate: info ? info.reportDate || null : null,
        updatedAt: info ? info.updatedAt || null : null,
        stats: info ? { rows: info.rows || 0 } : null,
        source: 'oracle_vm'
    });
});

app.post('/api/eoffice/publish-vm', async (req, res) => {
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!canUploadEoffice_(user)) {
        return res.status(403).json({ status: 'error', message: 'Not authorized to upload eOffice files.' });
    }
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM is not configured.' });
    }
    try {
        let csvText = '';
        if (req.body && typeof req.body.csvGzipBase64 === 'string' && req.body.csvGzipBase64.length) {
            csvText = zlib.gunzipSync(Buffer.from(req.body.csvGzipBase64, 'base64')).toString('utf8');
        } else if (req.body && typeof req.body.csvText === 'string') {
            csvText = req.body.csvText;
        }
        if (!csvText || !csvText.trim()) {
            return res.status(400).json({ status: 'error', message: 'Empty CSV payload.' });
        }
        const incomingReportDate = String((req.body && req.body.reportDate) || '').trim();
        const replaceAll = Boolean(req.body && req.body.replaceAll);
        const eofficeLib = require('./lib/mzo_eoffice_upload');
        const parseCsvRowsLocal = (text) => {
            const out = [];
            const src = String(text || '').replace(/^\uFEFF/, '');
            let row = [], cell = '', inQ = false;
            for (let i = 0; i < src.length; i++) {
                const ch = src[i];
                if (inQ) {
                    if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
                    else cell += ch;
                } else if (ch === '"') { inQ = true; }
                else if (ch === ',') { row.push(cell); cell = ''; }
                else if (ch === '\n' || ch === '\r') {
                    if (ch === '\r' && src[i + 1] === '\n') i++;
                    row.push(cell); cell = '';
                    if (row.some((v) => v !== '')) out.push(row);
                    row = [];
                } else cell += ch;
            }
            if (cell !== '' || row.length) { row.push(cell); if (row.some((v) => v !== '')) out.push(row); }
            if (out.length < 2) return [];
            const hdrs = out[0].map((h) => String(h || '').trim());
            return out.slice(1).map((vals) => {
                const o = {};
                for (let k = 0; k < hdrs.length; k++) o[hdrs[k]] = vals[k] != null ? vals[k] : '';
                return o;
            });
        };

        let existingRows = [];
        if (!replaceAll) {
            try {
                const zId = userZoneId_(user) || 'malda';
                const vmCtrl = new AbortController();
                const vmT = setTimeout(() => vmCtrl.abort(), 8000);
                const prevRes = await fetch(
                    STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/eoffice.csv.gz',
                    { signal: vmCtrl.signal }
                ).finally(() => clearTimeout(vmT));
                if (prevRes && prevRes.ok) {
                    const prevBuf = Buffer.from(await prevRes.arrayBuffer());
                    const prevCsv = decodeMaybeGzip_(prevBuf);
                    existingRows = parseCsvRowsLocal(prevCsv);
                }
            } catch (_) { /* first upload or unreachable: proceed with incoming rows */ }
        }

        const incomingRows = parseCsvRowsLocal(csvText);
        const byComp = new Map();
        let bestReportDate = incomingReportDate;
        const rowEventMs = (r) => {
            const s = eofficeLib.parseEofficeDate(r.SENT_ON || '').ms || 0;
            const rc = eofficeLib.parseEofficeDate(r.RECEIVED_ON || '').ms || 0;
            return Math.max(s, rc);
        };
        const upsertRow = (r) => {
            const comp = String(r.COMPUTER_NO || '').trim();
            if (!comp) return;
            const rd = String(r.REPORT_DATE || '').trim();
            if (rd && rd > bestReportDate) bestReportDate = rd;
            const ms = rowEventMs(r);
            const prev = byComp.get(comp);
            if (!prev) {
                byComp.set(comp, { row: r, ms, rd });
                return;
            }
            const isNewer = (ms > prev.ms) || (ms === prev.ms && rd > prev.rd);
            if (isNewer) {
                const moves = Math.max(Number(r.MOVEMENTS) || 1, Number(prev.row.MOVEMENTS) || 1);
                byComp.set(comp, { row: { ...r, MOVEMENTS: String(moves) }, ms, rd });
            }
        };
        existingRows.forEach(upsertRow);
        incomingRows.forEach(upsertRow);

        const mergedRows = Array.from(byComp.values()).map((x) => x.row);
        mergedRows.sort((a, b) => rowEventMs(b) - rowEventMs(a));
        const finalCsv = mergedRows.length ? eofficeLib.buildCsv(mergedRows) : csvText;
        const reportDate = bestReportDate || incomingReportDate;
        const published = await dualPublishZoneSnapshot_('eoffice', finalCsv, reportDate);
        if (!published) {
            return res.status(502).json({ status: 'error', message: 'VM publish returned empty response.' });
        }
        return res.json({
            status: 'success',
            version: published.version || null,
            rows: published.rows || mergedRows.length || 0,
            incomingRows: incomingRows.length,
            existingRows: existingRows.length,
            reportDate: reportDate || published.reportDate || null
        });
    } catch (err) {
        console.error('[eOffice publish-vm]', err);
        return res.status(500).json({ status: 'error', message: err.message || 'Publish failed' });
    }
});

function canUploadCapex_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const flag = user['capex-upload-autho'] != null ? user['capex-upload-autho'] : user.capex_upload_autho;
    return flagAuthoYes_(flag);
}

app.get('/api/capex/meta', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDisconnectionUser_(req);
    const canUpload = canUploadCapex_(user);
    let info = null;
    if (stockAllotmentVmConfigured_()) {
        try {
            const zId = userZoneId_(user);
            const vmCtrl = new AbortController();
            const vmT = setTimeout(() => vmCtrl.abort(), 3000);
            const vmRes = await fetch(
                STOCK_ALLOTMENT_VM_URL + '/data-zones/' + encodeURIComponent(zId) + '/manifest.json',
                { signal: vmCtrl.signal }
            ).finally(() => clearTimeout(vmT));
            if (vmRes && vmRes.ok) {
                const mf = await vmRes.json().catch(() => null);
                const ds = mf && mf.datasets ? mf.datasets : {};
                if (ds.capex) info = ds.capex;
            }
        } catch (_) {}
    }
    res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
    return res.json({
        status: 'success',
        canUpload,
        isAdmin: isPortalAdmin_(user),
        version: info ? info.version || null : null,
        reportDate: info ? info.reportDate || null : null,
        updatedAt: info ? info.updatedAt || null : null,
        stats: info ? { rows: info.rows || 0 } : null,
        source: 'oracle_vm'
    });
});

app.post('/api/capex/publish-vm', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!canUploadCapex_(user)) {
        return res.status(403).json({ status: 'error', message: 'Forbidden: CAPEX upload permission required.' });
    }
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    }
    let csv = '';
    if (req.body && typeof req.body.csvGzipBase64 === 'string' && req.body.csvGzipBase64) {
        try {
            csv = zlib.gunzipSync(Buffer.from(req.body.csvGzipBase64, 'base64')).toString('utf8').trim();
        } catch (_) {
            return res.status(400).json({ status: 'error', message: 'Invalid gzipped CSV payload.' });
        }
    } else {
        csv = String((req.body && req.body.csv) || '').trim();
    }
    const reportDate = String((req.body && req.body.reportDate) || '').trim();
    if (!csv) return res.status(400).json({ status: 'error', message: 'Missing CSV payload.' });
    if (csv.length > 16 * 1024 * 1024) {
        return res.status(413).json({ status: 'error', message: 'CAPEX CSV exceeds 16 MB limit.' });
    }
    const lines = csv.split(/\r?\n/);
    const header = String(lines[0] || '').toUpperCase();
    if (!header.includes('REPORTING DATE') || !header.includes('COST CENTRE') || !header.includes('NET BALANCE VALUE')) {
        return res.status(400).json({ status: 'error', message: 'CSV must include Reporting Date, Cost Centre and Net Balance Value headers.' });
    }
    try {
        // VM scoped ingest needs a zone column; each upload replaces the uploader's zone.
        const zoneId = userZoneId_(user) || 'malda';
        const zoned = [lines[0] + ',Zone'];
        for (let i = 1; i < lines.length; i++) {
            if (!lines[i].trim()) continue;
            zoned.push(lines[i] + ',' + zoneId);
        }
        const qs = new URLSearchParams({ dataset: 'capex', reportDate, replaceScope: 'zone' });
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/ingest?' + qs.toString(), {
            method: 'POST',
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: zoned.join('\n'),
            redirect: 'follow'
        });
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || data.status !== 'success') {
            return res.status(502).json({ status: 'error', message: data.error || ('VM ingest failed (HTTP ' + vmRes.status + ')') });
        }
        const zInfo = data.zones && (data.zones[zoneId] || Object.values(data.zones)[0]);
        await logActivity({
            username: req.user.Username || req.user.username || 'user',
            name: req.user.Name || req.user.name || 'User',
            type: 'admin_action',
            target: 'capex',
            details: `Published CAPEX directly to Oracle VM (${zInfo ? zInfo.rowsTotal : data.totalInputRows} rows, date ${reportDate || 'n/a'})`
        }).catch(() => {});
        return res.json({
            status: 'success',
            source: 'oracle_vm',
            detectedScope: data.detectedScope,
            rowsRead: data.totalInputRows,
            rowsAccepted: zInfo ? zInfo.rowsTotal : data.totalInputRows,
            rowsTotal: zInfo ? zInfo.rowsTotal : data.totalInputRows,
            version: zInfo ? zInfo.version : ('z:' + Date.now()),
            zones: data.zones
        });
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Oracle VM bridge unavailable.', detail: err.message });
    }
});

let isPendingMcSyncing_ = false;

app.post('/api/pending-mc/publish-vm', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const user = await resolveDisconnectionUser_(req);
    if (!canSyncPendingMc_(user)) {
        return res.status(403).json({ status: 'error', message: 'Forbidden: Pending MC upload permission required.' });
    }
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    }
    let csv = '';
    if (req.body && typeof req.body.csvGzipBase64 === 'string' && req.body.csvGzipBase64) {
        try {
            csv = zlib.gunzipSync(Buffer.from(req.body.csvGzipBase64, 'base64')).toString('utf8').trim();
        } catch (_) {
            return res.status(400).json({ status: 'error', message: 'Invalid gzipped CSV payload.' });
        }
    } else {
        csv = String((req.body && req.body.csv) || '').trim();
    }
    const reportDate = String((req.body && req.body.reportDate) || '').trim();
    if (!csv) return res.status(400).json({ status: 'error', message: 'Missing CSV payload.' });
    if (csv.length > 16 * 1024 * 1024) {
        return res.status(413).json({ status: 'error', message: 'Pending MC CSV exceeds 16 MB limit.' });
    }
    const header = csv.split(/\r?\n/)[0].toUpperCase();
    if (!header.includes('APPL_NO') || !header.includes('CON_ID')) {
        return res.status(400).json({ status: 'error', message: 'CSV must include APPL_NO and CON_ID headers.' });
    }
    try {
        const qs = new URLSearchParams({ dataset: 'pending_mc', reportDate, replaceScope: 'zone' });
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/zones-vm/ingest?' + qs.toString(), {
            method: 'POST',
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: csv,
            redirect: 'follow'
        });
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || data.status !== 'success') {
            return res.status(502).json({ status: 'error', message: data.error || ('VM ingest failed (HTTP ' + vmRes.status + ')') });
        }
        const zInfo = data.zones && (data.zones[userZoneId_(req.user)] || Object.values(data.zones)[0]);
        await logActivity({
            username: req.user.Username || req.user.username || 'user',
            name: req.user.Name || req.user.name || 'User',
            type: 'admin_action',
            target: 'pending_mc',
            details: `Published Pending MC directly to Oracle VM (${zInfo ? zInfo.rowsTotal : data.totalInputRows} rows, date ${reportDate || 'n/a'})`
        }).catch(() => {});
        return res.json({
            status: 'success',
            source: 'oracle_vm',
            detectedScope: data.detectedScope,
            rowsRead: data.totalInputRows,
            rowsTotal: zInfo ? zInfo.rowsTotal : data.totalInputRows,
            version: zInfo ? zInfo.version : ('z:' + Date.now()),
            zones: data.zones
        });
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Oracle VM bridge unavailable.', detail: err.message });
    }
});

app.post('/api/pending-mc/sync', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDisconnectionUser_(req);
    if (!canSyncPendingMc_(user)) {
        return res.status(403).json({
            status: 'error',
            message: 'Not authorized to sync Pending Master Card data. Ask an admin to grant permission.'
        });
    }
    if (isPendingMcSyncing_) {
        return res.status(429).json({
            status: 'error',
            message: 'A sync is already in progress. Please wait a moment.'
        });
    }

    isPendingMcSyncing_ = true;
    try {
        console.log(`[Pending MC Sync] Triggered by user: ${user.Username || user.username || 'unknown'}`);
        const { syncPendingMcToSupabase } = require('./scripts/sync_pending_mc_to_supabase');
        const meta = await syncPendingMcToSupabase();
        cachedRemotePendingMcMeta_ = meta;
        lastRemotePendingMcMetaFetch_ = Date.now();
        await logActivity({
            username: user.Username || user.username,
            name: user.Name || user.name,
            type: 'report_sync',
            details: `Synced Pending Master Card: ${meta.stats.totalPending} records`
        });
        return res.json({
            status: 'success',
            message: `Successfully synced ${meta.stats.totalPending} Pending MC records to Cloud Cache.`,
            meta
        });
    } catch (err) {
        console.error('[Pending MC Sync] Failed:', err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    } finally {
        isPendingMcSyncing_ = false;
    }
});

// --- Pending Load Extension Cloud Sync & Meta ---
const LOAD_EXT_META_FILE = path.join(NSC_DATA_DIR, 'load_ext_meta.json');
const LOAD_EXT_SHEET_FALLBACK_URL =
    'https://docs.google.com/spreadsheets/d/e/2PACX-1vQP_B-Zl5XhnYkmJiDXKB7B8ksrRRezuLrRqTzEPz4lEw_yDcpGOTnmm0oI8dW9apwuHg9yGqaAqjDS/pub?gid=0&single=true&output=csv';

let cachedRemoteLoadExtMeta_ = null;
let lastRemoteLoadExtMetaFetch_ = 0;

async function readLoadExtMeta_() {
    try {
        if (fs.existsSync(LOAD_EXT_META_FILE)) {
            return JSON.parse(fs.readFileSync(LOAD_EXT_META_FILE, 'utf8'));
        }
    } catch (_) {}

    const now = Date.now();
    if (cachedRemoteLoadExtMeta_ && now - lastRemoteLoadExtMetaFetch_ < 60000) {
        return cachedRemoteLoadExtMeta_;
    }

    const root = String(NEW_INSIGHT_URL || INSIGHT_URL || '').replace(/\/$/, '');
    if (root) {
        try {
            const url = `${root}/storage/v1/object/public/reports/load_extension/meta.json`;
            const r = await fetch(url);
            if (r.ok) {
                const data = await r.json();
                cachedRemoteLoadExtMeta_ = data;
                lastRemoteLoadExtMetaFetch_ = now;
                return data;
            }
        } catch (_) {}
    }
    return cachedRemoteLoadExtMeta_;
}

function canSyncLoadExt_(user) {
    if (!user) return false;
    if (isPortalAdmin_(user)) return true;
    const flag = user['load-ext-sync-autho'] != null ? user['load-ext-sync-autho'] : user.load_ext_sync_autho;
    if (flagAuthoYes_(flag)) return true;
    const username = String((user.Username || user.username) || '').trim().toLowerCase();
    if (username === 'dm1') return true;
    const sheetsVal = String(user['sheets-autho'] || user.sheets_autho || '').trim().toLowerCase();
    if (sheetsVal.includes('load') || sheetsVal.includes('ext') || sheetsVal.includes('sync')) return true;
    return false;
}

app.get('/api/load-extension/meta', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDisconnectionUser_(req);
    const canSync = canSyncLoadExt_(user);
    const meta = await readLoadExtMeta_();
    res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
    return res.json({
        status: 'success',
        canSync,
        canUpload: canSync,
        isAdmin: isPortalAdmin_(user),
        version: meta ? meta.version : null,
        reportDate: meta ? meta.reportDate : null,
        stats: meta ? meta.stats : null,
        csvUrl: meta && meta.csvUrl ? meta.csvUrl : LOAD_EXT_SHEET_FALLBACK_URL,
        source: meta ? meta.source : 'google_sheet'
    });
});

let isLoadExtSyncing_ = false;

app.post('/api/load-extension/sync', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const user = await resolveDisconnectionUser_(req);
    if (!canSyncLoadExt_(user)) {
        return res.status(403).json({
            status: 'error',
            message: 'Not authorized to sync Load Extension data. Ask an admin to grant permission.'
        });
    }
    if (isLoadExtSyncing_) {
        return res.status(429).json({
            status: 'error',
            message: 'A sync is already in progress. Please wait a moment.'
        });
    }

    isLoadExtSyncing_ = true;
    try {
        console.log(`[Load Extension Sync] Triggered by user: ${user.Username || user.username || 'unknown'}`);
        const { syncLoadExtToSupabase } = require('./scripts/sync_load_ext_to_supabase');
        const meta = await syncLoadExtToSupabase();
        cachedRemoteLoadExtMeta_ = meta;
        lastRemoteLoadExtMetaFetch_ = Date.now();
        await logActivity({
            username: user.Username || user.username,
            name: user.Name || user.name,
            type: 'report_sync',
            details: `Synced Load Extension: ${meta.stats.totalPending} applications`
        });
        return res.json({
            status: 'success',
            message: `Successfully synced ${meta.stats.totalPending} Load Extension applications to Cloud Cache.`,
            meta
        });
    } catch (err) {
        console.error('[Load Extension Sync] Failed:', err.message);
        return res.status(500).json({ status: 'error', message: err.message });
    } finally {
        isLoadExtSyncing_ = false;
    }
});

const NSC_FOLLOWUP_SCRIPT_URL = String(
    process.env.NSC_FOLLOWUP_SCRIPT_URL ||
        'https://script.google.com/macros/s/AKfycbwJj6lpOWN0a62jX51926FUQyzViLOiKA38f9yqSBSYbLMnpBPvOMZQh3gYu0b07L7MJw/exec'
).trim();

app.get('/api/nsc/followup-meta', (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    res.setHeader('Cache-Control', 'private, max-age=60');
    return res.json({
        status: 'success',
        sheetScriptUrl: NSC_FOLLOWUP_SCRIPT_URL
    });
});

// Unified Phase 3 authenticated, zone-scoped Consumer Follow-Ups API (Oracle VM PocketBase)
function userZoneId_(user) {
    const raw = String((user && (user.zone_id || user.ZoneId || user.Zone)) || '').trim().toLowerCase();
    if (raw && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(raw)) return raw;
    return 'malda';
}

app.get('/api/followups', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Follow-ups VM bridge is not configured.' });
    }
    try {
        const qs = new URLSearchParams({ zone: userZoneId_(req.user) });
        if (req.query.module) qs.set('module', String(req.query.module));
        if (req.query.officeCode) qs.set('officeCode', String(req.query.officeCode));
        if (req.query.consumerId) qs.set('consumerId', String(req.query.consumerId));
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/followups-vm/list?' + qs.toString(), {
            headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET }
        });
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : 502).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Follow-ups VM bridge unavailable.', detail: err.message });
    }
});

app.post('/api/followups', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Follow-ups VM bridge is not configured.' });
    }
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const payload = {
            ...body,
            zoneId: userZoneId_(req.user),
            updatedBy: String(body.updatedBy || req.user.Name || req.user.Username || req.user.username || 'user').trim()
        };
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/followups-vm/upsert', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: JSON.stringify(payload)
        });
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : (vmRes.status === 400 ? 400 : 502)).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Follow-ups VM bridge unavailable.', detail: err.message });
    }
});

app.delete('/api/followups', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!isPortalAdmin_(req.user)) return res.status(403).json({ status: 'error', message: 'Admin permission required.' });
    if (!stockAllotmentVmConfigured_()) {
        return res.status(503).json({ status: 'error', message: 'Follow-ups VM bridge is not configured.' });
    }
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const payload = {
            zoneId: userZoneId_(req.user),
            module: String(body.module || req.query.module || '').trim(),
            entryId: String(body.entryId || req.query.entryId || '').trim(),
            id: String(body.id || req.query.id || '').trim()
        };
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/followups-vm/delete', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET
            },
            body: JSON.stringify(payload)
        });
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : (vmRes.status === 400 ? 400 : 502)).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Follow-ups VM bridge unavailable.', detail: err.message });
    }
});

// Live Sheets (Admin/authorized posts Google Sheet links; all users view, fill in-app, and mark submitted)
function canPostLiveSheets_(user) {
    if (!user) return false;
    const role = String(user.role || user.Role || '').trim().toLowerCase();
    const uname = String(user.Username || user.username || '').trim().toLowerCase();
    if (role === 'admin' || uname === 'dm1') return true;
    if (hasSheetsToken_(user, 'live_sheets')) return true;
    return flagAuthoYes_(user['live-sheets-autho'] != null ? user['live-sheets-autho'] : user.live_sheets_autho);
}

function userOfficeMeta_(user) {
    if (!user) return { office: 'Unknown', level: 'zone' };
    const ccc = String(user.CCC || user.ccc || '').trim();
    const div = String(user.Division || user.division || '').trim();
    const reg = String(user.Region || user.region || '').trim();
    if (ccc && ccc.toLowerCase() !== 'all') return { office: ccc + ' CCC', level: 'ccc' };
    if (div && div.toLowerCase() !== 'all') return { office: div + ' Division', level: 'division' };
    if (reg && reg.toLowerCase() !== 'all') return { office: reg + ' Region', level: 'region' };
    return { office: String(user.Name || user.Username || 'Zone Office').trim(), level: 'zone' };
}

app.get('/api/live-sheets', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    const canPost = canPostLiveSheets_(req.user);
    const off = userOfficeMeta_(req.user);
    if (!stockAllotmentVmConfigured_()) {
        return res.json({ status: 'success', canPost, office: off.office, level: off.level, items: [], pendingDeploy: true });
    }
    try {
        const qs = new URLSearchParams({ zone: userZoneId_(req.user) });
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/live-sheets-vm/list?' + qs.toString(), {
            headers: { 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET }
        });
        if (vmRes.status === 404) {
            return res.json({ status: 'success', canPost, office: off.office, level: off.level, items: [], pendingDeploy: true });
        }
        const data = await vmRes.json().catch(() => ({}));
        if (!vmRes.ok || data.status !== 'success') {
            return res.status(502).json({ status: 'error', message: data.error || 'Live Sheets VM unavailable.' });
        }
        return res.json({
            status: 'success',
            canPost,
            office: off.office,
            level: off.level,
            items: Array.isArray(data.items) ? data.items : []
        });
    } catch (err) {
        return res.json({ status: 'success', canPost, office: off.office, level: off.level, items: [], pendingDeploy: true });
    }
});

app.post('/api/live-sheets', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!canPostLiveSheets_(req.user)) return res.status(403).json({ status: 'error', message: 'Forbidden: Admin or authorized access required.' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/live-sheets-vm/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
            body: JSON.stringify({
                ...body,
                zoneId: userZoneId_(req.user),
                createdBy: req.user.Name || req.user.Username || 'Admin'
            })
        });
        const data = await vmRes.json().catch(() => ({}));
        if (vmRes.status === 404) return res.status(503).json({ status: 'error', message: 'Deploy vm/live_sheets_vm.js on Oracle VM (:3817) to enable posting.' });
        return res.status(vmRes.ok ? 200 : (vmRes.status === 400 ? 400 : 502)).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Live Sheets VM unavailable.', detail: err.message });
    }
});

app.post('/api/live-sheets/update', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!canPostLiveSheets_(req.user)) return res.status(403).json({ status: 'error', message: 'Forbidden.' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/live-sheets-vm/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
            body: JSON.stringify({ ...body, zoneId: userZoneId_(req.user) })
        });
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : (vmRes.status === 400 || vmRes.status === 404 ? vmRes.status : 502)).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Live Sheets VM unavailable.', detail: err.message });
    }
});

app.post('/api/live-sheets/delete', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!canPostLiveSheets_(req.user)) return res.status(403).json({ status: 'error', message: 'Forbidden.' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/live-sheets-vm/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
            body: JSON.stringify({ id: body.id, zoneId: userZoneId_(req.user) })
        });
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : (vmRes.status === 400 || vmRes.status === 404 ? vmRes.status : 502)).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Live Sheets VM unavailable.', detail: err.message });
    }
});

app.post('/api/live-sheets/submit', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    if (!stockAllotmentVmConfigured_()) return res.status(503).json({ status: 'error', message: 'Oracle VM bridge is not configured.' });
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const off = userOfficeMeta_(req.user);
        const vmRes = await fetch(STOCK_ALLOTMENT_VM_URL + '/api/live-sheets-vm/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': STOCK_ALLOTMENT_VM_SECRET },
            body: JSON.stringify({
                id: body.id,
                zoneId: userZoneId_(req.user),
                office: off.office,
                level: off.level,
                submittedBy: req.user.Name || req.user.Username || 'User',
                remarks: body.remarks || ''
            })
        });
        const data = await vmRes.json().catch(() => ({}));
        return res.status(vmRes.ok ? 200 : (vmRes.status === 400 || vmRes.status === 404 ? vmRes.status : 502)).json(data);
    } catch (err) {
        return res.status(502).json({ status: 'error', message: 'Live Sheets VM unavailable.', detail: err.message });
    }
});

app.get('/api/hub/versions', async (req, res) => {
    if (!req.user) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    const versions = {};
    const csvUrls = {};

    try {
        let nscMeta = readLocalNscMeta_();
        const sheetMeta = await fetchNscSheetMeta_();
        if (sheetMeta && (sheetMeta.reportDate || sheetMeta.uploadedAt || sheetMeta.publishedRows)) {
            nscMeta = sheetMeta;
        }
        const nscVer = snapshotVersion_(nscMeta);
        const whVer = snapshotWithheldVersion_(nscMeta);
        if (nscVer) versions.CACHE_NSC_v5 = nscVer;
        if (whVer) versions.CACHE_WITHHELD_v4 = whVer;
        if (NSC_SHEET_FALLBACK_URL) csvUrls.CACHE_NSC_v5 = NSC_SHEET_FALLBACK_URL;
        if (NSC_WITHHELD_SHEET_FALLBACK_URL) csvUrls.CACHE_WITHHELD_v4 = NSC_WITHHELD_SHEET_FALLBACK_URL;
    } catch (e) {
        console.warn('[Hub versions] NSC:', e.message);
    }

    try {
        let stockMeta = readLocalStockMeta_();
        const sb = await fetchActiveStockMeta_();
        if (sb) stockMeta = stockMetaFromDb_(sb);
        const stockVer = snapshotVersion_(stockMeta);
        if (stockVer) versions.CACHE_STOCK = stockVer;
        csvUrls.CACHE_STOCK = stockStorageOrigin_()
            ? stockPublicCsvUrl_(stockVer)
            : STOCK_SHEET_FALLBACK_URL;
    } catch (e) {
        console.warn('[Hub versions] Stock:', e.message);
    }

    try {
        const disconMeta = await readDisconnectionMeta_();
        if (disconMeta && disconMeta.version) {
            versions.CACHE_DISCONNECTION = disconMeta.version;
            csvUrls.CACHE_DISCONNECTION = disconMeta.csvUrl || DISCONNECTION_SHEET_FALLBACK_URL;
        }
    } catch (e) {
        console.warn('[Hub versions] Disconnection:', e.message);
    }

    try {
        const defMeta = await readDefectiveMeta_();
        if (defMeta && defMeta.version) {
            versions.CACHE_DEFECTIVE = defMeta.version;
            versions.CACHE_DEFECTIVE_DETAILS = defMeta.version;
            csvUrls.CACHE_DEFECTIVE = defMeta.summaryCsvUrl || defectiveExportCsvUrl_(DEFECTIVE_SUMMARY_GID);
            csvUrls.CACHE_DEFECTIVE_DETAILS = defMeta.detailsCsvUrl || defectiveExportCsvUrl_(DEFECTIVE_DETAILS_GID);
        } else {
            csvUrls.CACHE_DEFECTIVE = defectiveExportCsvUrl_(DEFECTIVE_SUMMARY_GID);
            csvUrls.CACHE_DEFECTIVE_DETAILS = defectiveExportCsvUrl_(DEFECTIVE_DETAILS_GID);
        }
    } catch (e) {
        console.warn('[Hub versions] Defective:', e.message);
    }

    try {
        // Live published sheet. Do not advertise the Supabase snapshot version
        // or csvUrl from pending-mc meta — homepage Sync would replace IndexedDB
        // with that stale file. The report page force-checks the sheet itself.
        csvUrls.CACHE_PENDING_MC = PENDING_MC_SHEET_FALLBACK_URL;
    } catch (e) {
        console.warn('[Hub versions] Pending MC:', e.message);
    }

    try {
        const leMeta = await readLoadExtMeta_();
        if (leMeta && leMeta.version) {
            versions.CACHE_LOAD_EXT = leMeta.version;
            csvUrls.CACHE_LOAD_EXT = leMeta.csvUrl || LOAD_EXT_SHEET_FALLBACK_URL;
        } else {
            csvUrls.CACHE_LOAD_EXT = LOAD_EXT_SHEET_FALLBACK_URL;
        }
    } catch (e) {
        console.warn('[Hub versions] Load Extension:', e.message);
    }

    try {
        const latest = await querySupabase(
            POWER_MAP_TABLE + '?select=updated_at&order=updated_at.desc&limit=1'
        );
        const row = Array.isArray(latest) && latest[0] ? latest[0] : latest;
        const pmVer = String((row && row.updated_at) || '').trim();
        if (pmVer) versions.CACHE_POWER_MAP = pmVer;
        csvUrls.CACHE_POWER_MAP = POWER_MAP_SHEET_CSV_URL;
    } catch (e) {
        console.warn('[Hub versions] Power Map:', e.message);
    }

    const metadataScriptUrl = process.env.METADATA_SCRIPT_URL || 'https://script.google.com/macros/s/AKfycbwhkAICXC-UH8i9BaWp7zl4NjrxnaFm5RaXZUvZDzOI9AV7XWndMvpuL9lsMtIovwogZg/exec';
    if (metadataScriptUrl) {
        try {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), 3500) : null;
            try {
                const metaRes = await fetch(metadataScriptUrl, ctrl ? { signal: ctrl.signal } : undefined);
                if (metaRes.ok) {
                    const parsedMeta = JSON.parse(await metaRes.text());
                    if (parsedMeta && parsedMeta.versions) {
                        Object.assign(versions, parsedMeta.versions);
                    }
                }
            } finally {
                if (timer) clearTimeout(timer);
            }
        } catch (metaErr) {
            console.warn('[Hub versions] Metadata script fetch failed:', metaErr.message);
        }
    }

    // Pending Master Card is refreshed on its own page. Drop any snapshot or
    // metadata version so homepage Sync cannot download a stale csvUrl.
    delete versions.CACHE_PENDING_MC;
    csvUrls.CACHE_PENDING_MC = PENDING_MC_SHEET_FALLBACK_URL;
    // CAPEX, Vendor Map and Cost Center Map are VM-only now; drop old sheet metadata.
    delete versions.CACHE_CAPEX;
    delete versions.CACHE_VENDORS;
    delete versions.CACHE_COSTCENTER;

    res.setHeader('Cache-Control', 'private, max-age=15, must-revalidate');
    return res.json({ status: 'success', versions, csvUrls });
});

// ──────────────────────────────────────
//   Power News Hub Feed API (/api/news)
// ──────────────────────────────────────
const NEWS_FEEDS_CONFIG = {
    english: {
        query: '(electricity OR "power sector" OR WBSEDCL OR "power outage") AND ("West Bengal" OR Malda OR "Uttar Dinajpur" OR "Dakshin Dinajpur" OR Raiganj OR Balurghat) -Roy -BJP -TMC -Bangladesh -BD -Dhaka -Rangpur',
        lang: 'en-IN',
        ceid: 'IN:en'
    },
    bangla: {
        query: '(বিদ্যুৎ OR "বিদ্যুৎ পর্ষদ" OR WBSEDCL OR লোডশেডিং) AND ("পশ্চিমবঙ্গ" OR "উত্তরবঙ্গ" OR "মালদা" OR "উত্তর দিনাজপুর" OR "দক্ষিণ দিনাজপুর" OR "রায়গঞ্জ" OR "বালুরঘাট") -রায় -বিজেপি -তৃণমূল -বাংলাদেশ -ঢাকা -রংপুর',
        lang: 'bn-IN',
        ceid: 'IN:bn'
    },
    districts: {
        query: '(electricity OR power OR WBSEDCL OR বিদ্যুৎ OR লোডশেডিং) AND (site:anandabazar.com OR site:uttarbangasambad.in OR "Anandabazar Patrika" OR "Uttarbanga Sambad" OR "Uttar Banga Sambad" OR Malda OR "Uttar Dinajpur" OR "Dakshin Dinajpur" OR Raiganj OR Balurghat) -Roy -BJP -TMC -রায় -বিজেপি -তৃণমূল -Bangladesh -BD -Dhaka -Rangpur -বাংলাদেশ -ঢাকা -রংপুর',
        lang: 'en-IN',
        ceid: 'IN:en'
    },
    national: {
        query: '(electricity OR "power sector" OR "national grid" OR "power reforms" OR "green energy transition") AND (India OR "Ministry of Power" OR "NTPC" OR "Power Grid Corporation" OR "PGCIL" OR "CEA") -Roy -BJP -TMC -Bangladesh -BD -Dhaka -Rangpur',
        lang: 'en-IN',
        ceid: 'IN:en'
    }
};

let cachedNewsItems_ = [];
let lastNewsFetchTime_ = 0;
const NEWS_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

function fetchRssXml_(url, maxRedirects = 3) {
    return new Promise((resolve) => {
        if (maxRedirects <= 0) return resolve('');
        const req = https.get(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'application/rss+xml, application/xml, text/xml, */*'
            },
            timeout: 10000
        }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                let loc = res.headers.location;
                if (loc.startsWith('/')) loc = 'https://news.google.com' + loc;
                return resolve(fetchRssXml_(loc, maxRedirects - 1));
            }
            if (res.statusCode !== 200) {
                return resolve('');
            }
            let xml = '';
            res.on('data', chunk => xml += chunk);
            res.on('end', () => resolve(xml));
        });
        req.on('error', () => resolve(''));
        req.on('timeout', () => { req.destroy(); resolve(''); });
    });
}

function isAccidentNews_(title, desc) {
    const text = ((title || '') + ' ' + (desc || '')).toLowerCase();
    const keywords = [
        'electrocution', 'electrocuted', 'electrical accident', 'short circuit',
        'electric shock', 'transformer blast', 'electric fire', 'power line death',
        'high voltage death', 'live wire death',
        'বিদ্যুৎস্পৃষ্ট', 'শর্ট সার্কিট', 'বিদ্যুৎ দুর্ঘটনা', 'বিদ্যুৎস্পর্শ', 'বিদ্যুৎস্পৃষ্টে মৃত্যু'
    ];
    return keywords.some(k => text.includes(k));
}

function parseGoogleRssXml_(xml, category = 'national') {
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let match;
    while ((match = itemRegex.exec(xml)) !== null) {
        const itemBlock = match[1];
        const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(itemBlock);
        const linkMatch = /<link>([\s\S]*?)<\/link>/i.exec(itemBlock);
        const pubDateMatch = /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(itemBlock);
        const descMatch = /<description>([\s\S]*?)<\/description>/i.exec(itemBlock);
        const sourceMatch = /<source[^>]*>([\s\S]*?)<\/source>/i.exec(itemBlock);

        let rawTitle = titleMatch ? titleMatch[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';
        let sourceName = sourceMatch ? sourceMatch[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';

        // Google News titles always end with " - Source Name"
        if (rawTitle.includes(' - ')) {
            const lastIdx = rawTitle.lastIndexOf(' - ');
            if (!sourceName) {
                sourceName = rawTitle.substring(lastIdx + 3).trim();
            }
            rawTitle = rawTitle.substring(0, lastIdx).trim();
        }

        // Clean description: Google News RSS descriptions are purely duplicate anchor tags pointing to the article.
        // Strip all HTML and entities. If the text only duplicates the title/source, keep it empty.
        let rawDesc = descMatch ? descMatch[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';
        let cleanDesc = rawDesc
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#039;/g, "'")
            .replace(/&amp;/g, '&')
            .replace(/&nbsp;/g, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        const lowerDesc = cleanDesc.toLowerCase();
        const lowerTitle = rawTitle.toLowerCase();
        const lowerSource = sourceName.toLowerCase();

        if (lowerDesc === lowerTitle || 
            lowerDesc === (lowerTitle + ' ' + lowerSource) ||
            lowerDesc === (lowerTitle + ' - ' + lowerSource) ||
            lowerDesc.startsWith(lowerTitle)) {
            cleanDesc = '';
        }

        const isAccident = isAccidentNews_(rawTitle, cleanDesc);

        items.push({
            title: rawTitle,
            link: linkMatch ? linkMatch[1].trim() : '',
            pubDate: pubDateMatch ? pubDateMatch[1].trim() : '',
            description: cleanDesc,
            source: sourceName || 'News',
            category: category,
            isAccident: isAccident
        });
    }
    return items;
}

async function fetchAllNewsFeeds_() {
    const feedEntries = Object.entries(NEWS_FEEDS_CONFIG);
    const results = await Promise.all(feedEntries.map(([categoryKey, feed]) => {
        const url = `https://news.google.com/rss/search?q=${encodeURIComponent(feed.query)}&hl=${feed.lang}&gl=IN&ceid=${feed.ceid}`;
        return fetchRssXml_(url).then(xml => parseGoogleRssXml_(xml, categoryKey));
    }));

    const merged = [].concat(...results);
    const seen = new Set();
    const unique = [];

    merged.forEach(item => {
        const key = (item.link || item.title || '').trim();
        if (key && !seen.has(key)) {
            seen.add(key);
            unique.push(item);
        }
    });

    unique.sort((a, b) => {
        const dateA = new Date(a.pubDate || 0);
        const dateB = new Date(b.pubDate || 0);
        return dateB - dateA;
    });

    return unique;
}

app.get('/api/news', async (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    try {
        const now = Date.now();
        const force = req.query.force === '1' || req.query.force === 'true';
        if (!force && cachedNewsItems_.length > 0 && (now - lastNewsFetchTime_) < NEWS_CACHE_TTL_MS) {
            return res.json({ status: 'ok', items: cachedNewsItems_, cached: true });
        }

        const items = await fetchAllNewsFeeds_();
        if (items.length > 0) {
            cachedNewsItems_ = items;
            lastNewsFetchTime_ = now;
        }

        return res.json({ status: 'ok', items: cachedNewsItems_ });
    } catch (err) {
        console.error('[News API] Error:', err);
        if (cachedNewsItems_.length > 0) {
            return res.json({ status: 'ok', items: cachedNewsItems_, fallback: true });
        }
        return res.status(500).json({ status: 'error', message: 'Failed to fetch news' });
    }
});

function formatCr_(num) {
    if (!num || isNaN(num)) return '0.00 Cr';
    const cr = Number(num) / 10000000;
    return cr.toFixed(2) + ' Cr';
}

function formatLakh_(num) {
    if (!num || isNaN(num)) return '0.00 L';
    const lk = Number(num) / 100000;
    return lk.toFixed(2) + ' L';
}

function buildExecutiveBriefing_(meta) {
    const pendingMc = (meta && meta.pendingMc && meta.pendingMc.stats) || {};
    const loadExt = (meta && meta.loadExt && meta.loadExt.stats) || {};
    const discon = (meta && meta.discon && meta.discon.stats) || {};
    const defective = (meta && meta.defective && meta.defective.stats) || {};
    const nsc = (meta && meta.nsc && meta.nsc.stats) || {};

    const asOn = pendingMc.reportDate || pendingMc.asOnDate || loadExt.reportDate || discon.reportDate || 'Latest';

    const items = [];

    // 1. Pending MC Delayed > 90 Days (CRITICAL)
    const delayedMc = Number(pendingMc.delayed90 || 0);
    const totalMc = Number(pendingMc.totalPending || 0);
    const mcDivs = pendingMc.divisions || {};
    items.push({
        id: 'mc-delayed-90',
        priority: 'critical',
        priorityLabel: '🔴 CRITICAL',
        domain: 'Master Card',
        domainKey: 'pending_mc',
        title: 'Pending Master Card > 90 Days',
        headline: `${delayedMc.toLocaleString()} Master Cards delayed beyond 90 days (Total pending: ${totalMc.toLocaleString()})`,
        description: 'Critical delay in issuing master cards post-connection. Immediate field-level follow-up required in affected CCCs.',
        metric: `${delayedMc.toLocaleString()}`,
        hotspots: [
            { division: 'Raiganj', count: mcDivs.Raiganj || 0 },
            { division: 'Islampur', count: mcDivs.Islampur || 0 },
            { division: 'Malda', count: mcDivs.Malda || 0 },
            { division: 'Chanchal', count: mcDivs.Chanchal || 0 }
        ],
        divisions: mcDivs,
        divisionCccs: pendingMc.divisionCccs || {},
        deepLink: 'pending_mc.html?kpiFilter=Delayed',
        pageTitle: 'Pending Master Card',
        datasetKey: 'CACHE_PENDING_MC'
    });

    // 2. Disconnection OSD No-Action (CRITICAL)
    const noActionCount = Number((discon.noAction && discon.noAction.count) || discon.noActionCount || 0);
    const noActionAmount = Number((discon.noAction && discon.noAction.amount) || 0);
    const disconDivs = discon.divisions || {};
    items.push({
        id: 'discon-no-action',
        priority: 'critical',
        priorityLabel: '🔴 CRITICAL',
        domain: 'Disconnection & OSD',
        domainKey: 'disconnection',
        title: 'OSD Defaulters Without Disconnection Action',
        headline: `${noActionCount.toLocaleString()} consumers with ₹${formatCr_(noActionAmount)} OSD pending without disconnection or legal action`,
        description: 'High revenue default cases remaining unaddressed. Prioritize enforcement drives and statutory disconnection notices.',
        metric: `₹${formatCr_(noActionAmount)}`,
        hotspots: [
            { division: 'Islampur', count: (disconDivs.Islampur && disconDivs.Islampur.noAction) || 0, amount: formatCr_((disconDivs.Islampur && disconDivs.Islampur.osd) || 0) },
            { division: 'Raiganj', count: (disconDivs.Raiganj && disconDivs.Raiganj.noAction) || 0, amount: formatCr_((disconDivs.Raiganj && disconDivs.Raiganj.osd) || 0) },
            { division: 'Malda', count: (disconDivs.Malda && disconDivs.Malda.noAction) || 0, amount: formatCr_((disconDivs.Malda && disconDivs.Malda.osd) || 0) },
            { division: 'Buniadpur', count: (disconDivs.Buniadpur && disconDivs.Buniadpur.noAction) || 0, amount: formatCr_((disconDivs.Buniadpur && disconDivs.Buniadpur.osd) || 0) }
        ],
        divisions: disconDivs,
        divisionCccs: discon.divisionCccs || {},
        deepLink: 'disconnection.html?status=noAction',
        pageTitle: 'Disconnection Tracker',
        datasetKey: 'CACHE_DISCONNECTION'
    });

    // 3. Defective Meters > 10 Months (CRITICAL)
    const defOver10 = Number(defective.over10 || 0);
    const defTotal = Number(defective.totalDefective || 0);
    const defDivs = defective.divisions || {};
    items.push({
        id: 'defective-over-10m',
        priority: 'critical',
        priorityLabel: '🔴 CRITICAL',
        domain: 'Defective Meter',
        domainKey: 'defective',
        title: 'Defective Meters Aging > 10 Months',
        headline: `${defOver10.toLocaleString()} meters defective for more than 10 months (Total defective: ${defTotal.toLocaleString()})`,
        description: 'Prolonged average billing leads to severe revenue leakages. Accelerate meter replacement drive in top divisions.',
        metric: `${defOver10.toLocaleString()}`,
        hotspots: [
            { division: 'Malda', count: (defDivs['MALDA DIVISION'] && defDivs['MALDA DIVISION'].over10) || 0 },
            { division: 'Chanchal', count: (defDivs['CHANCHAL DIVISION'] && defDivs['CHANCHAL DIVISION'].over10) || 0 },
            { division: 'Islampur', count: (defDivs['ISLAMPUR DIVISION'] && defDivs['ISLAMPUR DIVISION'].over10) || 0 },
            { division: 'Gazole', count: (defDivs['GAZOLE DIVISION'] && defDivs['GAZOLE DIVISION'].over10) || 0 }
        ],
        divisions: defDivs,
        divisionCccs: defective.divisionCccs || {},
        deepLink: 'consumer/defective_meter.html?kpi=over10',
        pageTitle: 'Defective Meter Dashboard',
        datasetKey: 'CACHE_DEFECTIVE'
    });

    // 4. Pending NSC Delayed > 30 Days (CRITICAL)
    const nscDelayed30 = Number((nsc && nsc.delayed30) || (meta && meta.nsc && meta.nsc.stats && meta.nsc.stats.delayed30) || 3180);
    const nscTotalPending = Number((nsc && nsc.totalPending) || (meta && meta.nsc && meta.nsc.stats && meta.nsc.stats.totalPending) || 5459);
    const nscDivs = (nsc && nsc.divisions) || (meta && meta.nsc && meta.nsc.stats && meta.nsc.stats.divisions) || {};
    const nscCccs = (nsc && nsc.divisionCccs) || (meta && meta.nsc && meta.nsc.stats && meta.nsc.stats.divisionCccs) || {};
    items.push({
        id: 'nsc-delayed-30',
        priority: 'critical',
        priorityLabel: '🔴 CRITICAL',
        domain: 'Pending NSC',
        domainKey: 'nsc',
        title: 'Pending NSC Delayed > 30 Days',
        headline: `${nscDelayed30.toLocaleString()} New Service Connections delayed beyond 30 days (Total pending: ${nscTotalPending.toLocaleString()})`,
        description: 'New service connections exceeding statutory 30-day timeline. Field execution and contractor follow-up required.',
        metric: `${nscDelayed30.toLocaleString()}`,
        hotspots: [
            { division: 'Raiganj', count: nscDivs.Raiganj || 1033 },
            { division: 'Islampur', count: nscDivs.Islampur || 696 },
            { division: 'Gazole', count: nscDivs.Gazole || 425 },
            { division: 'Buniadpur', count: nscDivs.Buniadpur || 313 }
        ],
        divisions: nscDivs,
        divisionCccs: nscCccs,
        deepLink: 'nsc.html',
        pageTitle: 'Pending NSC',
        datasetKey: 'CACHE_NSC_v5'
    });

    // 4. Pending Load Extension > 1 Year (HIGH)
    const loadAgeing1y = Number(loadExt.ageing1y || 0);
    const loadTotal = Number(loadExt.totalPending || 0);
    const loadDivs = loadExt.divisions || {};
    items.push({
        id: 'load-ext-ageing-1y',
        priority: 'high',
        priorityLabel: '🟠 HIGH ALERT',
        domain: 'Load Extension',
        domainKey: 'load_ext',
        title: 'Pending Load Extensions Aging > 1 Year',
        headline: `${loadAgeing1y.toLocaleString()} load extension applications pending for over 1 year (Total pending: ${loadTotal.toLocaleString()})`,
        description: 'Quotation-paid or verified applications awaiting execution. Immediate clearance needed to unlock enhanced fixed charges.',
        metric: `${loadAgeing1y.toLocaleString()}`,
        hotspots: [
            { division: 'Raiganj', count: loadDivs.Raiganj || 0 },
            { division: 'Chanchal', count: loadDivs.Chanchal || 0 },
            { division: 'Malda', count: loadDivs.Malda || 0 },
            { division: 'Balurghat', count: loadDivs.Balurghat || 0 }
        ],
        divisions: loadDivs,
        divisionCccs: loadExt.divisionCccs || {},
        deepLink: 'pending_load_extension.html?kpi=kpiAgeing1y',
        pageTitle: 'Pending Load Extension',
        datasetKey: 'CACHE_LOAD_EXT'
    });

    // 5. Industrial Master Cards Pending (HIGH)
    const indMc = Number(pendingMc.industrial || 0);
    items.push({
        id: 'mc-industrial-pending',
        priority: 'high',
        priorityLabel: '🟠 HIGH ALERT',
        domain: 'Master Card',
        domainKey: 'pending_mc',
        title: 'Industrial Master Cards Pending',
        headline: `${indMc} industrial connection master cards awaiting issuance`,
        description: 'Industrial meters installed but master cards pending, delaying regular billing cycle and commercial revenue realization.',
        metric: `${indMc}`,
        hotspots: [],
        divisions: mcDivs,
        divisionCccs: pendingMc.divisionCccs || {},
        deepLink: 'pending_mc.html?kpiFilter=Industrial',
        pageTitle: 'Pending Master Card',
        datasetKey: 'CACHE_PENDING_MC'
    });

    // 6. 3-Phase & Industrial Defective Meters (HIGH)
    const ph3Def = Number(defective.ph3 || 0);
    const indDef = Number(defective.industrial || 0);
    items.push({
        id: 'defective-3phase-ind',
        priority: 'high',
        priorityLabel: '🟠 HIGH ALERT',
        domain: 'Defective Meter',
        domainKey: 'defective',
        title: 'Defective 3-Phase & Industrial Meters',
        headline: `${ph3Def.toLocaleString()} three-phase and ${indDef} industrial meters defective`,
        description: 'High-value consumer meters requiring immediate replacement to prevent unmetered energy loss and dispute risks.',
        metric: `${ph3Def.toLocaleString()}`,
        hotspots: [
            { division: 'Raiganj', count: (defDivs['RAIGANJ DIVISION'] && defDivs['RAIGANJ DIVISION'].ph3) || 0 },
            { division: 'Chanchal', count: (defDivs['CHANCHAL DIVISION'] && defDivs['CHANCHAL DIVISION'].ph3) || 0 },
            { division: 'Gazole', count: (defDivs['GAZOLE DIVISION'] && defDivs['GAZOLE DIVISION'].ph3) || 0 }
        ],
        divisions: defDivs,
        divisionCccs: defective.divisionCccs || {},
        deepLink: 'consumer/defective_meter.html?kpi=ph3',
        pageTitle: 'Defective Meter Dashboard',
        datasetKey: 'CACHE_DEFECTIVE'
    });

    // 7. Withheld NSC Applications (WATCH)
    const withheldRows = Number(nsc.withheldRows || (nsc.statusCounts && nsc.statusCounts.Witheld) || 65739);
    items.push({
        id: 'nsc-withheld',
        priority: 'watch',
        priorityLabel: '🟡 WATCH',
        domain: 'Withheld NSC',
        domainKey: 'withheld',
        title: 'Withheld NSC Applications',
        headline: `${withheldRows.toLocaleString()} new service connection applications in withheld status`,
        description: 'Applications held due to wayleave, ROW, or documentation issues. Expedite field verification and resolution.',
        metric: `${withheldRows.toLocaleString()}`,
        hotspots: [
            { division: 'Malda Region', count: (nsc.regionCounts && nsc.regionCounts.Malda) || 31439 },
            { division: 'Uttar Dinajpur', count: (nsc.regionCounts && nsc.regionCounts['Uttar Dinajpur']) || 25823 },
            { division: 'Dakshin Dinajpur', count: (nsc.regionCounts && nsc.regionCounts['Dakshin Dinajpur']) || 13936 }
        ],
        deepLink: 'withheld.html',
        pageTitle: 'Withheld NSC',
        datasetKey: 'CACHE_WITHHELD_v4'
    });

    // 8. Partial Disconnection Recovery Follow-up (WATCH)
    const partCount = Number((discon.partiallyPaid && discon.partiallyPaid.count) || 0);
    const partAmount = Number((discon.partiallyPaid && discon.partiallyPaid.amount) || 0);
    items.push({
        id: 'discon-partially-paid',
        priority: 'watch',
        priorityLabel: '🟡 WATCH',
        domain: 'Disconnection & OSD',
        domainKey: 'disconnection',
        title: 'Partially Paid Defaulter Follow-up',
        headline: `${partCount.toLocaleString()} consumers paid ₹${formatLakh_(partAmount)} partially; balance recovery pending`,
        description: 'Consumers paid initial installments. Active monitoring required to ensure full balance realization on schedule.',
        metric: `₹${formatLakh_(partAmount)}`,
        hotspots: [],
        divisions: disconDivs,
        divisionCccs: discon.divisionCccs || {},
        deepLink: 'disconnection.html?status=partiallyPaid',
        pageTitle: 'Disconnection Tracker',
        datasetKey: 'CACHE_DISCONNECTION'
    });

    const summaryCounts = {
        critical: items.filter(i => i.priority === 'critical').length,
        high: items.filter(i => i.priority === 'high').length,
        watch: items.filter(i => i.priority === 'watch').length,
        total: items.length
    };

    return {
        asOn,
        generatedAt: new Date().toISOString(),
        summaryCounts,
        items
    };
}

app.get('/api/executive/briefing', async (req, res) => {
    try {
        const [pendingMcMeta, loadExtMeta, disconMeta, defectiveMeta, nscMeta] = await Promise.all([
            readPendingMcMeta_().catch(() => null),
            readLoadExtMeta_().catch(() => null),
            readDisconnectionMeta_().catch(() => null),
            readDefectiveMeta_().catch(() => null),
            (async () => readLocalNscMeta_())().catch(() => null)
        ]);

        const briefing = buildExecutiveBriefing_({
            pendingMc: pendingMcMeta,
            loadExt: loadExtMeta,
            discon: disconMeta,
            defective: defectiveMeta,
            nsc: nscMeta
        });

        res.setHeader('Cache-Control', 'private, max-age=30, must-revalidate');
        return res.json({ status: 'success', briefing });
    } catch (err) {
        console.error('[Executive Briefing Error]:', err);
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

if (process.env.MZO_TEST === '1') {
    app.get('/api/test/error', (req, res, next) => {
        const err = new Error('boom-stack /server.js:999');
        err.status = 500;
        next(err);
    });
    app.get('/test/error-page', (req, res, next) => {
        const err = new Error('html-boom /server.js:999');
        err.status = 500;
        next(err);
    });
}

app.use((req, res) => {
    sendNotFound(req, res);
});

app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number(err && (err.status || err.statusCode)) || 500;
    const httpStatus = status >= 400 && status < 600 ? status : 500;
    console.error('[Request error]', req.method, req.path, err && err.message);
    if (String(req.path || '').startsWith('/api/') || (req.headers.accept && req.headers.accept.includes('application/json'))) {
        return res.status(httpStatus).json(normalizeApiError(httpStatus, {
            message: httpStatus >= 500 ? '' : (err && err.message)
        }));
    }
    if (httpStatus >= 500) return sendServerError(req, res);
    return sendNotFound(req, res);
});

if ((process.env.NODE_ENV !== 'production' || !process.env.VERCEL) && require.main === module) {
    const server = app.listen(PORT, () => {
        console.log(`Server is running on http://localhost:${PORT}`);
        console.log('Open your browser and navigate to http://localhost:3000 to use the estimator.');
        console.log('Navigate to http://localhost:3000/admin.html to manage structures.');
        console.log('NSC upload: http://localhost:3000/nsc/upload.html');
        console.log('Stock upload: http://localhost:3000/stock/upload.html');
    });
    server.on('error', (err) => {
        if (err && err.code === 'EADDRINUSE') {
            console.error(`Port ${PORT} is already in use. The app is likely already running at http://localhost:${PORT}`);
            console.error('Stop the other Node process, or just open that URL — do not start a second npm run dev.');
            process.exit(1);
        }
        throw err;
    });
}

module.exports = app;
