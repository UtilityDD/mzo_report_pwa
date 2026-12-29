'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const mruParser = require('../lib/mzo_unbilled_mru');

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

function parseCsvObjects(csvText) {
  const lines = String(csvText || '').trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
  if (!headers.includes('CCC_CODE') || !headers.includes('MRU') || !headers.includes('BILLABLE_CON')) {
    return [];
  }
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln) continue;
    let vals;
    if (ln.indexOf('"') === -1) {
      vals = ln.split(',');
    } else {
      vals = [];
      let q = false, cur = '';
      for (let j = 0; j < ln.length; j++) {
        const ch = ln[j];
        if (ch === '"') {
          if (q && ln[j + 1] === '"') { cur += '"'; j++; }
          else q = !q;
        } else if (ch === ',' && !q) { vals.push(cur); cur = ''; }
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

function todayIstIso() {
  return new Date(Date.now() + 19800000).toISOString().slice(0, 10);
}

function loadExistingRows(zoneId) {
  const gzPath = path.join(ZONES_DIR(), zoneId, 'unbilled.csv.gz');
  if (!fs.existsSync(gzPath)) return [];
  try {
    const csv = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');
    return parseCsvObjects(csv);
  } catch (_) {
    return [];
  }
}

function rowCcc(row) {
  return mruParser.canonCcc(row && row.CCC_CODE, row && row.PORTION, row && row.MRU);
}

function sortMruRows(rows) {
  return rows.slice().sort((a, b) => {
    const ca = String(a.CCC_CODE || ''), cb = String(b.CCC_CODE || '');
    if (ca !== cb) return ca.localeCompare(cb);
    return String(a.MRU || '').localeCompare(String(b.MRU || ''));
  });
}

function latestReportDateIso(rows) {
  let latestDateIso = '';
  for (const r of rows) {
    const iso = mruParser.dotToIso(r.REPORT_DATE) || '';
    if (iso > latestDateIso) latestDateIso = iso;
  }
  return latestDateIso;
}

function rebuildMetaFromRows(zoneId, rows, prevMeta, uploadedBy, nowIso, incomingCccs) {
  const meta = prevMeta && typeof prevMeta === 'object' ? prevMeta : { zoneId, cccs: {} };
  if (!meta.cccs || typeof meta.cccs !== 'object') meta.cccs = {};
  const byCcc = {};
  for (const r of rows) {
    const ccc = rowCcc(r);
    if (!ccc) continue;
    if (!byCcc[ccc]) byCcc[ccc] = [];
    byCcc[ccc].push(r);
  }
  const nextCccs = {};
  for (const ccc of Object.keys(byCcc).sort()) {
    const rowsForCcc = byCcc[ccc];
    const prev = meta.cccs[ccc] || meta.cccs[rowsForCcc[0] && rowsForCcc[0].PORTION] || {};
    const incoming = incomingCccs && incomingCccs.has(ccc);
    const repDt = (rowsForCcc[0] && rowsForCcc[0].REPORT_DATE) || prev.reportDate || '';
    nextCccs[ccc] = {
      portion: (rowsForCcc[0] && rowsForCcc[0].PORTION) || prev.portion || '',
      reportDate: repDt,
      reportDateIso: mruParser.dotToIso(repDt) || prev.reportDateIso || todayIstIso(),
      mrSchedule: (rowsForCcc[0] && rowsForCcc[0].MR_SCHEDULE) || prev.mrSchedule || '',
      mruCount: rowsForCcc.length,
      billableCon: rowsForCcc.reduce((s, r) => s + (Number(r.BILLABLE_CON) || 0), 0),
      billedTotal: rowsForCcc.reduce((s, r) => s + (Number(r.BILLED_TOTAL) || 0), 0),
      unbilledTotal: rowsForCcc.reduce((s, r) => s + (Number(r.UNBILLED_TOTAL) || 0), 0),
      uploadedBy: incoming ? uploadedBy : (prev.uploadedBy || uploadedBy || ''),
      uploadedAt: incoming ? nowIso : (prev.uploadedAt || nowIso)
    };
  }
  meta.zoneId = zoneId;
  meta.cccs = nextCccs;
  meta.updatedAt = nowIso;
  meta.totalCccs = Object.keys(nextCccs).length;
  meta.totalMrus = rows.length;
  return meta;
}

function writeUnbilledSnapshot(zoneId, rows, opts) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  const nowIso = (opts && opts.nowIso) || new Date().toISOString();
  const uploadedBy = String((opts && opts.uploadedBy) || 'repair').trim();
  const incomingCccs = (opts && opts.incomingCccs) || new Set();
  const zoneDir = path.join(ZONES_DIR(), z);
  fs.mkdirSync(zoneDir, { recursive: true });

  const merged = sortMruRows(mruParser.dedupeMruRows(rows));
  const csvText = mruParser.rowsToCsv(merged);
  const gzBuf = zlib.gzipSync(Buffer.from(csvText, 'utf8'));
  const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');
  const version = 'z:' + sha256.slice(0, 16);
  writeAtomic(path.join(zoneDir, 'unbilled.csv.gz'), gzBuf);

  const metaPath = path.join(zoneDir, 'unbilled_meta.json');
  const prevMeta = readJson(metaPath, { zoneId: z, cccs: {}, updatedAt: nowIso });
  const meta = rebuildMetaFromRows(z, merged, prevMeta, uploadedBy, nowIso, incomingCccs);
  meta.version = version;
  writeAtomic(metaPath, JSON.stringify(meta, null, 2));

  const latestDateIso = latestReportDateIso(merged) || todayIstIso();
  const manifestPath = path.join(zoneDir, 'manifest.json');
  const manifest = readJson(manifestPath, { zoneId: z, updatedAt: nowIso, datasets: {} });
  if (!manifest.datasets) manifest.datasets = {};
  manifest.updatedAt = nowIso;
  manifest.datasets.unbilled = {
    file: 'unbilled.csv.gz',
    version,
    sha256,
    rows: merged.length,
    bytes: gzBuf.length,
    reportDate: latestDateIso,
    lastScope: 'ccc',
    updatedAt: nowIso
  };
  writeAtomic(manifestPath, JSON.stringify(manifest, null, 2));

  const trendDays = recordDailyTrend(zoneDir, merged, latestDateIso);
  return { merged, version, meta, latestDateIso, trendDays, sha256, gzBuf };
}

function repairStoredUnbilled(zoneId) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) return { repaired: false, rows: 0 };
  const existing = loadExistingRows(z);
  if (!existing.length) return { repaired: false, rows: 0 };
  const clean = mruParser.dedupeMruRows(existing);
  let dirty = existing.length !== clean.length;
  if (!dirty) {
    for (let i = 0; i < existing.length; i++) {
      const raw = existing[i];
      const norm = mruParser.normalizeMruRow(raw);
      if (String(raw.CCC_CODE || '').trim() !== norm.CCC_CODE || String(raw.MRU || '').trim().toUpperCase() !== norm.MRU) {
        dirty = true;
        break;
      }
    }
  }
  if (!dirty) return { repaired: false, rows: clean.length };
  const written = writeUnbilledSnapshot(z, clean, { uploadedBy: 'repair' });
  return { repaired: true, rows: written.merged.length, version: written.version };
}

function recordDailyTrend(zoneDir, allRows, dayIso) {
  const trendPath = path.join(zoneDir, 'unbilled_trends.json');
  const store = readJson(trendPath, { days: [] });
  if (!Array.isArray(store.days)) store.days = [];

  const agg = { zone: { b: 0, bd: 0, u: 0 }, regions: {}, divisions: {}, cccs: {} };
  const add = (map, key, b, bd, u) => {
    if (!key) return;
    if (!map[key]) map[key] = { b: 0, bd: 0, u: 0 };
    map[key].b += b;
    map[key].bd += bd;
    map[key].u += u;
  };

  for (const r of mruParser.dedupeMruRows(allRows)) {
    const code = rowCcc(r);
    const b = Number(r.BILLABLE_CON) || 0;
    const bd = Number(r.BILLED_TOTAL) || 0;
    const u = Number(r.UNBILLED_TOTAL) || 0;
    agg.zone.b += b;
    agg.zone.bd += bd;
    agg.zone.u += u;
    if (code.length >= 3) add(agg.regions, code.slice(0, 3), b, bd, u);
    if (code.length >= 4) add(agg.divisions, code.slice(0, 4), b, bd, u);
    if (code) add(agg.cccs, code, b, bd, u);
  }

  const entry = { date: dayIso, updatedAt: new Date().toISOString(), ...agg };
  const idx = store.days.findIndex((d) => d && d.date === dayIso);
  if (idx >= 0) store.days[idx] = entry;
  else store.days.push(entry);
  store.days.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (store.days.length > 90) store.days = store.days.slice(-90);
  writeAtomic(trendPath, JSON.stringify(store));
  return store.days.length;
}

function publishScopedMru(zoneId, payload) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  const rawIncoming = Array.isArray(payload.rows) ? payload.rows : [];
  if (!rawIncoming.length) throw Object.assign(new Error('No MRU rows provided.'), { status: 400 });

  const incomingRows = mruParser.dedupeMruRows(rawIncoming);
  if (!incomingRows.length) throw Object.assign(new Error('No valid MRU rows provided.'), { status: 400 });

  const uploadedBy = String(payload.uploadedBy || 'user').trim();
  const nowIso = new Date().toISOString();
  const zoneDir = path.join(ZONES_DIR(), z);
  fs.mkdirSync(zoneDir, { recursive: true });

  const incomingCccs = new Set();
  const incomingScopes = new Set();
  for (const r of incomingRows) {
    const c = rowCcc(r);
    const cyc = String(r.CYCLE || mruParser.detectCycle(r.MRU) || 'OTHER').trim().toUpperCase();
    if (c) {
      incomingCccs.add(c);
      incomingScopes.add(c + '|' + cyc);
    }
  }
  if (!incomingCccs.size) throw Object.assign(new Error('No valid CCC_CODE in rows.'), { status: 400 });

  // Scoped upsert by (canonical CCC, CYCLE): uploading QPR replaces only QPR for that CCC
  // and keeps its MPR rows intact (and vice versa). Legacy 2-letter Portion keys are normalized.
  const existing = mruParser.dedupeMruRows(loadExistingRows(z));
  const kept = existing.filter((r) => {
    const c = rowCcc(r);
    const cyc = String(r.CYCLE || mruParser.detectCycle(r.MRU) || 'OTHER').trim().toUpperCase();
    return !incomingScopes.has(c + '|' + cyc);
  });
  const written = writeUnbilledSnapshot(z, kept.concat(incomingRows), {
    uploadedBy,
    nowIso,
    incomingCccs
  });

  return {
    status: 'success',
    version: written.version,
    updatedCccs: [...incomingCccs].sort(),
    rowsIncoming: incomingRows.length,
    rowsTotal: written.merged.length,
    totalCccs: written.meta.totalCccs,
    reportDate: written.latestDateIso || todayIstIso(),
    trendDays: written.trendDays,
    updatedAt: nowIso
  };
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 8 * 1024 * 1024) throw Object.assign(new Error('Payload too large'), { status: 413 });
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

    if (req.method === 'GET' && pathname === '/api/unbilled-vm/meta') {
      repairStoredUnbilled(zoneId);
      const meta = readJson(path.join(zoneDir, 'unbilled_meta.json'), { zoneId, cccs: {}, totalCccs: 0, totalMrus: 0 });
      return jsonOut(res, 200, { status: 'success', meta });
    }
    if (req.method === 'GET' && pathname === '/api/unbilled-vm/trends') {
      repairStoredUnbilled(zoneId);
      const trends = readJson(path.join(zoneDir, 'unbilled_trends.json'), { days: [] });
      return jsonOut(res, 200, { status: 'success', zoneId, days: trends.days || [] });
    }
    if (req.method === 'POST' && pathname === '/api/unbilled-vm/publish') {
      const body = await readJsonBody(req);
      const out = publishScopedMru(body.zoneId || zoneId, body);
      return jsonOut(res, 200, out);
    }
    return jsonOut(res, 404, { status: 'error', message: 'Not found' });
  } catch (err) {
    return jsonOut(res, err.status || 500, { status: 'error', message: err.message || 'Server error' });
  }
}

module.exports = { handle, publishScopedMru, repairStoredUnbilled };
