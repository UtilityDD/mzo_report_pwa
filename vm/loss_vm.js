'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const lossParser = require('../lib/mzo_loss_upload');

const ZONES_DIR = () => String(process.env.MZO_ZONES_DATA_DIR || '/opt/mzo/data/zones');
const ZONE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function jsonOut(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text)
  });
  res.end(text);
}

function writeAtomic(filePath, bufOrText) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, bufOrText);
  fs.renameSync(tmp, filePath);
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function parseCsvRows(csvText) {
  const lines = String(csvText || '').trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln) continue;
    let vals;
    if (ln.indexOf('"') === -1) vals = ln.split(',');
    else {
      vals = [];
      let q = false, cur = '';
      for (let j = 0; j < ln.length; j++) {
        const ch = ln[j];
        if (ch === '"') { if (q && ln[j + 1] === '"') { cur += '"'; j++; } else q = !q; }
        else if (ch === ',' && !q) { vals.push(cur); cur = ''; }
        else cur += ch;
      }
      vals.push(cur);
    }
    if (vals.length !== headers.length) continue;
    const obj = {};
    for (let k = 0; k < headers.length; k++) obj[headers[k]] = vals[k].trim();
    out.push(obj);
  }
  return out;
}

function upsertTargets(zoneDir, fy, targetRows, updatedBy) {
  if (!fy || !Array.isArray(targetRows) || !targetRows.length) return 0;
  const tgtPath = path.join(zoneDir, 'loss_targets.json');
  const store = readJson(tgtPath, { activeFy: fy, years: {}, updatedAt: '' });
  if (!store.years || typeof store.years !== 'object') store.years = {};
  if (!store.years[fy]) store.years[fy] = {};

  let count = 0;
  const normOffice = (raw) => (typeof lossParser.normalizeOfficeName === 'function' ? lossParser.normalizeOfficeName(raw) : String(raw || '').trim());
  for (const t of targetRows) {
    const office = normOffice(t.office);
    if (!office) continue;
    const atc = Number(t.atcTarget);
    const td = t.tdTarget != null && t.tdTarget !== '' ? Number(t.tdTarget) : null;
    if (!Number.isFinite(atc)) continue;
    store.years[fy][office] = {
      atc: Math.round(atc * 100) / 100,
      td: Number.isFinite(td) ? Math.round(td * 100) / 100 : null
    };
    count++;
  }
  store.activeFy = fy;
  store.updatedAt = new Date().toISOString();
  store.updatedBy = String(updatedBy || 'admin');
  writeAtomic(tgtPath, JSON.stringify(store, null, 2));
  return count;
}

function isSummaryOffice(name) {
  const s = String(name || '').trim().toUpperCase();
  return s === 'MALDA ZONE' || /\bREGION\b/.test(s) || /\bDIV\s+TOTAL\b/.test(s);
}

function publishMonthlyLoss(zoneId, payload) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  const incoming = Array.isArray(payload.lossRows) ? payload.lossRows : [];
  if (!incoming.length) throw Object.assign(new Error('No Loss rows provided.'), { status: 400 });

  const nowIso = new Date().toISOString();
  const zoneDir = path.join(ZONES_DIR(), z);
  fs.mkdirSync(zoneDir, { recursive: true });
  const gzPath = path.join(zoneDir, 'loss.csv.gz');

  let existing = [];
  if (fs.existsSync(gzPath)) {
    try { existing = parseCsvRows(zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8')); } catch (_) {}
  }

  // Month + Office scoped upsert: deduplicate both existing & incoming by (YEAR, MONTH, CCC).
  // Never let a 1.1A (L&MV-only) summary row overwrite an existing 1.1B (L&MV+Bulk) Division/Region/Zone row.
  const formats = Array.isArray(payload.formats) ? payload.formats : [];
  const only11A = formats.includes('1.1A') && !formats.includes('1.1B');
  const keyOf = (r) => `${String(r.YEAR || '').trim()}|${String(r.MONTH || '').trim()}|${String(r.CCC || '').trim().toUpperCase()}`;
  const normOffice = (raw) => (typeof lossParser.normalizeOfficeName === 'function' ? lossParser.normalizeOfficeName(raw) : String(raw || '').trim());
  const byKey = new Map();
  for (const r of existing) {
    const nr = { ...r, CCC: normOffice(r.CCC) };
    byKey.set(keyOf(nr), nr);
  }
  for (const r of incoming) {
    const nr = { ...r, CCC: normOffice(r.CCC) };
    const k = keyOf(nr);
    if (only11A && isSummaryOffice(nr.CCC) && byKey.has(k)) {
      const prevIn = parseFloat(byKey.get(k)['CUM. INPUT (MU)']) || 0;
      const nextIn = parseFloat(nr['CUM. INPUT (MU)']) || 0;
      if (prevIn > nextIn) continue;
    }
    byKey.set(k, nr);
  }
  const merged = Array.from(byKey.values());

  // Sort chronologically (YEAR asc, MONTH asc) while keeping office order stable
  merged.sort((a, b) => {
    const ya = Number(a.YEAR) || 0, yb = Number(b.YEAR) || 0;
    if (ya !== yb) return ya - yb;
    return (Number(a.MONTH) || 0) - (Number(b.MONTH) || 0);
  });

  // Preserve latest Update On on row 0 (for lossAsOn() in loss.html & index.html)
  const updateOn = String(payload.updateOn || '').trim();
  if (updateOn && merged.length) {
    merged[0]['Update On'] = updateOn;
  }

  const csvText = lossParser.rowsToCsv(merged);
  const gzBuf = zlib.gzipSync(Buffer.from(csvText, 'utf8'));
  const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');
  const version = 'z:' + sha256.slice(0, 16);
  writeAtomic(gzPath, gzBuf);

  // Update zone manifest.json atomically
  const manifestPath = path.join(zoneDir, 'manifest.json');
  const manifest = readJson(manifestPath, { zoneId: z, updatedAt: nowIso, datasets: {} });
  if (!manifest.datasets) manifest.datasets = {};
  manifest.updatedAt = nowIso;
  manifest.datasets.loss = {
    file: 'loss.csv.gz',
    version,
    sha256,
    rows: merged.length,
    bytes: gzBuf.length,
    reportDate: updateOn || nowIso.slice(0, 10),
    lastScope: 'month',
    updatedAt: nowIso
  };
  writeAtomic(manifestPath, JSON.stringify(manifest, null, 2));

  let targetsUpdated = 0;
  if (payload.saveTargets !== false && payload.targetFy && Array.isArray(payload.targetRows) && payload.targetRows.length) {
    targetsUpdated = upsertTargets(zoneDir, String(payload.targetFy).trim(), payload.targetRows, payload.uploadedBy);
  }

  return {
    status: 'success',
    version,
    rowsIncoming: incoming.length,
    rowsTotal: merged.length,
    month: payload.month || '',
    year: payload.year || '',
    updateOn,
    targetsUpdated,
    targetFy: payload.targetFy || '',
    updatedAt: nowIso
  };
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 6 * 1024 * 1024) throw Object.assign(new Error('Payload too large'), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

async function handle(req, res, url) {
  try {
    const pathname = url.pathname;
    const zoneId = String(url.searchParams.get('zone') || 'malda').trim().toLowerCase();
    if (!ZONE_RE.test(zoneId)) return jsonOut(res, 400, { status: 'error', message: 'Invalid zone' });
    const zoneDir = path.join(ZONES_DIR(), zoneId);

    if (req.method === 'GET' && pathname === '/api/loss-vm/targets') {
      const store = readJson(path.join(zoneDir, 'loss_targets.json'), { activeFy: '', years: {} });
      return jsonOut(res, 200, { status: 'success', zoneId, ...store });
    }
    if (req.method === 'POST' && pathname === '/api/loss-vm/targets') {
      const body = await readJsonBody(req);
      const fy = String(body.fy || '').trim();
      if (!/^\d{4}-\d{2}$/.test(fy)) return jsonOut(res, 400, { status: 'error', message: 'Financial Year must be YYYY-YY (e.g. 2026-27).' });
      const updated = upsertTargets(zoneDir, fy, body.targetRows || [], body.updatedBy);
      return jsonOut(res, 200, { status: 'success', fy, updated });
    }
    if (req.method === 'POST' && pathname === '/api/loss-vm/publish') {
      const body = await readJsonBody(req);
      const out = publishMonthlyLoss(body.zoneId || zoneId, body);
      return jsonOut(res, 200, out);
    }
    return jsonOut(res, 404, { status: 'error', message: 'Not found' });
  } catch (err) {
    return jsonOut(res, err.status || 500, { status: 'error', message: err.message || 'Server error' });
  }
}

module.exports = { handle, publishMonthlyLoss };
