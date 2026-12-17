'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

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

function normConId(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/^0+/, '');
  return s || String(raw == null ? '' : raw).trim();
}

function fmtDateDot(raw) {
  const s = String(raw || '').trim();
  if (!s || s === '00000000') return '';
  let m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[3].padStart(2, '0')}.${m[2].padStart(2, '0')}.${m[1]}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if (m) return `${m[1].padStart(2, '0')}.${m[2].padStart(2, '0')}.${m[3]}`;
  return s;
}

function dateSortKey(raw) {
  const dot = fmtDateDot(raw);
  const m = dot.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function disconDir(zoneId) {
  return path.join(ZONES_DIR(), zoneId, 'disconnection');
}

function readJsonGz(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = filePath.endsWith('.gz')
      ? zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8')
      : fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function writeAtomic(filePath, bufOrText) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, bufOrText);
  fs.renameSync(tmp, filePath);
}

function writeJsonGz(filePath, obj) {
  const text = JSON.stringify(obj);
  const out = filePath.endsWith('.gz') ? zlib.gzipSync(Buffer.from(text, 'utf8')) : text;
  writeAtomic(filePath, out);
}

function loadState(zoneId) {
  const dir = disconDir(zoneId);
  const meta = readJsonGz(path.join(dir, 'meta.json'), null);
  const base = readJsonGz(path.join(dir, 'active_base.json.gz'), []);
  const payments = readJsonGz(path.join(dir, 'active_payments.json'), {});
  const discons = readJsonGz(path.join(dir, 'active_discons.json'), {});
  return { dir, meta, base, payments, discons };
}

function listPastDrives(zoneId) {
  const drivesDir = path.join(disconDir(zoneId), 'drives');
  if (!fs.existsSync(drivesDir)) return [];
  const files = fs.readdirSync(drivesDir).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 30);
  const out = [];
  for (const f of files) {
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(drivesDir, f), 'utf8')));
    } catch (_) {}
  }
  return out;
}

function computeSummary(base, payments, discons) {
  let totalOsd = 0;
  let paidCount = 0;
  let paidAmt = 0;
  let rawPaidAmt = 0;
  let disconOnlyCount = 0;
  let reconnectCount = 0;
  let pendingCount = 0;
  let pendingOsd = 0;

  for (const r of base) {
    const cid = normConId(r.conId);
    const osd = Number(r.osd) || 0;
    totalOsd += osd;
    const pay = payments[cid];
    const disc = discons[cid];
    const hasPay = !!(pay && (Number(pay.totalPaid) > 0 || pay.latestPaidDate));
    const hasDisc = !!(disc && disc.disconDate);

    if (hasPay) {
      paidCount++;
      const actualPaid = Number(pay.totalPaid) || 0;
      rawPaidAmt += actualPaid;
      // Cap summary recovery at Base OSD so post-base new bills don't inflate recovery > 100%
      paidAmt += Math.min(actualPaid, osd);
      if (hasDisc) reconnectCount++;
    } else if (hasDisc) {
      disconOnlyCount++;
    } else {
      pendingCount++;
      pendingOsd += osd;
    }
  }
  return {
    baseCount: base.length,
    totalOsd: Math.round(totalOsd * 100) / 100,
    paidCount,
    paidAmt: Math.round(paidAmt * 100) / 100,
    rawPaidAmt: Math.round(rawPaidAmt * 100) / 100,
    disconOnlyCount,
    reconnectCount,
    pendingCount,
    pendingOsd: Math.round(pendingOsd * 100) / 100
  };
}

function loadRepeatCounts(zoneId) {
  const drivesDir = path.join(disconDir(zoneId), 'drives');
  const counts = Object.create(null);
  if (!fs.existsSync(drivesDir)) return counts;
  const files = fs.readdirSync(drivesDir)
    .filter((f) => f.startsWith('pending_ids_') && f.endsWith('.json.gz'))
    .sort()
    .slice(-3);
  for (const f of files) {
    const arr = readJsonGz(path.join(drivesDir, f), []);
    if (!Array.isArray(arr)) continue;
    for (const id of arr) {
      const cid = normConId(id);
      if (cid) counts[cid] = (counts[cid] || 0) + 1;
    }
  }
  return counts;
}

function prunePendingIdFiles(drivesDir) {
  if (!fs.existsSync(drivesDir)) return;
  const files = fs.readdirSync(drivesDir)
    .filter((f) => f.startsWith('pending_ids_') && f.endsWith('.json.gz'))
    .sort();
  while (files.length > 3) {
    const oldest = files.shift();
    try { fs.unlinkSync(path.join(drivesDir, oldest)); } catch (_) {}
  }
}

function compileAndPublishCsv(zoneId, state, reportDate) {
  const { base, payments, discons, meta } = state;
  const repeatCounts = loadRepeatCounts(zoneId);
  const header = [
    'CCC_CODE', 'MRU', 'CON_ID', 'NAME', 'ADDRESS', 'NOTOSD', 'CLASS_DESC',
    'METER_NO', 'REG_MOB_NO', 'PAID DATE', 'PAID AMOUNT', 'DISCONNECTION DATE',
    'PAID/DISCON DATE', 'FINAL PAID AMOUNT', 'BILL DISPUTE', 'GOVT STAT',
    'BASE_DATE', 'RECONNECT_NEEDED', 'PAYMENT_HISTORY', 'REPEAT_COUNT'
  ];

  const lines = [header.join(',')];
  for (const r of base) {
    const cid = normConId(r.conId);
    const pay = payments[cid] || null;
    const disc = discons[cid] || null;
    const hasPay = !!(pay && (Number(pay.totalPaid) > 0 || pay.latestPaidDate));
    const hasDisc = !!(disc && disc.disconDate);

    const paidDate = hasPay ? fmtDateDot(pay.latestPaidDate) : '';
    const paidAmount = hasPay ? (Math.round((Number(pay.totalPaid) || 0) * 100) / 100).toFixed(2) : '';
    const disconDate = hasDisc ? fmtDateDot(disc.disconDate) : '';

    // Summary rule: if both paid and disconnected, use payment date & amount, and flag Reconnection Needed
    const effectiveDate = hasPay ? paidDate : (hasDisc ? disconDate : '');
    const finalPaid = hasPay ? paidAmount : '0';
    const reconnectFlag = (hasPay && hasDisc) ? 'YES' : '';
    const payHist = hasPay && Array.isArray(pay.entries) && pay.entries.length > 0
      ? pay.entries.map((e) => `${fmtDateDot(e.date)}:${Number(e.amount || 0).toFixed(2)}`).join(' | ')
      : '';

    const row = [
      r.cccCode || '',
      r.mru || '',
      cid,
      r.name || '',
      r.address || '',
      (Number(r.osd) || 0).toFixed(2),
      r.classDesc || '',
      r.meterNo || '',
      r.mobile || '',
      paidDate,
      paidAmount,
      disconDate,
      effectiveDate,
      finalPaid,
      r.billDispute || '',
      r.govtStat || '',
      fmtDateDot(r.baseDate || ''),
      reconnectFlag,
      payHist,
      String(repeatCounts[cid] || 0)
    ];
    lines.push(row.map(csvCell).join(','));
  }

  const csvText = lines.join('\n') + '\n';
  const gzBuf = zlib.gzipSync(Buffer.from(csvText, 'utf8'));
  const sha256 = crypto.createHash('sha256').update(csvText, 'utf8').digest('hex');
  const version = 'z:' + sha256.slice(0, 12);
  const nowIso = new Date().toISOString();

  const zoneDir = path.join(ZONES_DIR(), zoneId);
  fs.mkdirSync(zoneDir, { recursive: true });
  writeAtomic(path.join(zoneDir, 'disconnection.csv.gz'), gzBuf);

  // Update zone manifest.json atomically
  const manifestPath = path.join(zoneDir, 'manifest.json');
  const manifest = readJsonGz(manifestPath, { zoneId, updatedAt: nowIso, datasets: {} });
  if (!manifest.datasets) manifest.datasets = {};
  manifest.updatedAt = nowIso;
  manifest.datasets.disconnection = {
    file: 'disconnection.csv.gz',
    version,
    sha256,
    rows: base.length,
    bytes: gzBuf.length,
    reportDate: reportDate || (meta && meta.latestUpdateDate) || nowIso.slice(0, 10),
    lastScope: 'zone',
    updatedAt: nowIso
  };
  writeAtomic(manifestPath, JSON.stringify(manifest, null, 2));

  return { version, rows: base.length, bytes: gzBuf.length, csvText, updatedAt: nowIso };
}

function saveBaseDrive(zoneId, payload) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  if (!rows.length) throw Object.assign(new Error('No base rows provided.'), { status: 400 });

  const prev = loadState(z);
  let archivedDrive = null;
  if (prev.meta && prev.base && prev.base.length) {
    const prevSum = computeSummary(prev.base, prev.payments, prev.discons);
    const stamp = (prev.meta.createdAt || new Date().toISOString()).slice(0, 10);
    const archId = prev.meta.driveId || ('drive_' + Date.now());
    archivedDrive = {
      driveId: archId,
      archivedAt: new Date().toISOString(),
      createdAt: prev.meta.createdAt || '',
      createdBy: prev.meta.createdBy || '',
      baseDates: prev.meta.baseDates || {},
      filtersUsed: prev.meta.filtersUsed || {},
      summary: prevSum
    };
    writeAtomic(
      path.join(prev.dir, 'drives', `${stamp}_${archId}.json`),
      JSON.stringify(archivedDrive, null, 2)
    );
    // Save compact gzipped list of still-pending CON_IDs (keep last 3 drives only for Repeat/Chronic Defaulter badge)
    const stillPendingIds = [];
    for (const r of prev.base) {
      const cid = normConId(r.conId);
      const pay = prev.payments[cid];
      const disc = prev.discons[cid];
      const hasPay = !!(pay && (Number(pay.totalPaid) > 0 || pay.latestPaidDate));
      const hasDisc = !!(disc && disc.disconDate);
      if (!hasPay && !hasDisc && cid) stillPendingIds.push(cid);
    }
    writeJsonGz(path.join(prev.dir, 'drives', `pending_ids_${stamp}_${archId}.json.gz`), stillPendingIds);
    prunePendingIdFiles(path.join(prev.dir, 'drives'));
  }

  // Deduplicate by normalized CON_ID (keep newer baseDate if duplicate)
  const map = new Map();
  let duplicates = 0;
  for (const r of rows) {
    const cid = normConId(r.conId || r.CON_ID);
    if (!cid) continue;
    const item = {
      cccCode: String(r.cccCode || r.CCC_CODE || '').trim(),
      mru: String(r.mru || r.MRU || '').trim(),
      conId: cid,
      name: String(r.name || r.NAME || '').trim().replace(/\s+/g, ' '),
      address: String(r.address || r.ADDRESS || '').trim().replace(/\s+/g, ' '),
      osd: Math.round((Number(r.osd != null ? r.osd : r.NOTOSD) || 0) * 100) / 100,
      classDesc: String(r.classDesc || r.CLASS_DESC || '').trim(),
      meterNo: String(r.meterNo || r.METER_NO || '').trim(),
      mobile: String(r.mobile || r.REG_MOB_NO || '').trim(),
      govtStat: String(r.govtStat || r.GOVT_STAT || '').trim(),
      billDispute: String(r.billDispute || r.BILL_DISPUTE || '').trim(),
      baseDate: fmtDateDot(r.baseDate || r.UPD_DT || r.BDATE || '')
    };
    if (map.has(cid)) {
      duplicates++;
      const old = map.get(cid);
      if (dateSortKey(item.baseDate) >= dateSortKey(old.baseDate)) map.set(cid, item);
    } else {
      map.set(cid, item);
    }
  }

  const cleanBase = Array.from(map.values());
  const nowIso = new Date().toISOString();
  const driveId = 'drv_' + Date.now().toString(36);
  const baseDates = payload.baseDates && typeof payload.baseDates === 'object' ? payload.baseDates : {};
  const filtersUsed = payload.filtersUsed && typeof payload.filtersUsed === 'object' ? payload.filtersUsed : {};
  const meta = {
    driveId,
    zoneId: z,
    createdAt: nowIso,
    createdBy: String(payload.uploadedBy || 'user').trim(),
    sourceFiles: Array.isArray(payload.sourceFiles) ? payload.sourceFiles : [],
    baseDates,
    filtersUsed,
    lastPaymentAt: '',
    lastPaymentFile: '',
    lastDisconAt: '',
    lastDisconFile: '',
    latestUpdateDate: nowIso.slice(0, 10),
    duplicatesMerged: duplicates
  };

  const dir = disconDir(z);
  writeJsonGz(path.join(dir, 'active_base.json.gz'), cleanBase);
  writeJsonGz(path.join(dir, 'active_payments.json'), {});
  writeJsonGz(path.join(dir, 'active_discons.json'), {});
  meta.summary = computeSummary(cleanBase, {}, {});
  writeAtomic(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));

  const compiled = compileAndPublishCsv(z, { base: cleanBase, payments: {}, discons: {}, meta }, nowIso.slice(0, 10));
  return {
    status: 'success',
    driveId,
    archivedPrevious: !!archivedDrive,
    summary: meta.summary,
    duplicatesMerged: duplicates,
    version: compiled.version,
    bytes: compiled.bytes,
    updatedAt: compiled.updatedAt
  };
}

function applyPayments(zoneId, payload) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  const state = loadState(z);
  if (!state.base.length) throw Object.assign(new Error('No active Base Data found. Upload Base Data first.'), { status: 400 });

  const baseSet = new Set(state.base.map((r) => normConId(r.conId)));
  const mode = String(payload.mode || 'merge').toLowerCase();
  const payments = mode === 'replace' ? {} : (state.payments || {});
  const incoming = Array.isArray(payload.entries) ? payload.entries : [];

  let matchedRows = 0;
  let ignoredNotInBase = 0;
  let duplicatesSkipped = 0;
  const touchedConsumers = new Set();

  for (const e of incoming) {
    const cid = normConId(e.conId || e.CON_ID);
    if (!cid || !baseSet.has(cid)) { ignoredNotInBase++; continue; }
    const amt = Math.round((Number(e.amount != null ? e.amount : e.AMT) || 0) * 100) / 100;
    const dt = fmtDateDot(e.date || e.PAYMENT_DT || '');
    const receipt = String(e.receiptNo || e.RECEIPT_NO || '').trim();
    if (!dt && amt <= 0) continue;

    if (!payments[cid]) payments[cid] = { totalPaid: 0, latestPaidDate: '', entries: [] };
    const rec = payments[cid];
    const dedupeKey = receipt ? ('R:' + receipt) : ('D:' + dt + '|' + amt.toFixed(2));
    const exists = rec.entries.some((x) => {
      const k = x.receiptNo ? ('R:' + x.receiptNo) : ('D:' + fmtDateDot(x.date) + '|' + Number(x.amount || 0).toFixed(2));
      return k === dedupeKey;
    });
    if (exists) { duplicatesSkipped++; continue; }

    rec.entries.push({ date: dt, amount: amt, receiptNo: receipt });
    matchedRows++;
    touchedConsumers.add(cid);
  }

  // Recompute summed totals & latest payment date per consumer
  let multiPaymentConsumers = 0;
  for (const cid of Object.keys(payments)) {
    const rec = payments[cid];
    rec.entries.sort((a, b) => dateSortKey(a.date).localeCompare(dateSortKey(b.date)));
    let sum = 0;
    let latest = '';
    for (const x of rec.entries) {
      sum += Number(x.amount) || 0;
      if (dateSortKey(x.date) >= dateSortKey(latest)) latest = x.date;
    }
    rec.totalPaid = Math.round(sum * 100) / 100;
    rec.latestPaidDate = latest;
    if (rec.entries.length > 1) multiPaymentConsumers++;
  }

  const nowIso = new Date().toISOString();
  const meta = state.meta || { driveId: 'drv_legacy', zoneId: z };
  meta.lastPaymentAt = nowIso;
  meta.lastPaymentFile = String(payload.fileName || '').trim();
  meta.latestUpdateDate = nowIso.slice(0, 10);
  meta.summary = computeSummary(state.base, payments, state.discons);

  writeJsonGz(path.join(state.dir, 'active_payments.json'), payments);
  writeAtomic(path.join(state.dir, 'meta.json'), JSON.stringify(meta, null, 2));

  const compiled = compileAndPublishCsv(z, { ...state, payments, meta }, nowIso.slice(0, 10));
  return {
    status: 'success',
    mode,
    matchedRows,
    touchedConsumers: touchedConsumers.size,
    multiPaymentConsumers,
    ignoredNotInBase,
    duplicatesSkipped,
    summary: meta.summary,
    version: compiled.version,
    updatedAt: compiled.updatedAt
  };
}

function applyDisconnections(zoneId, payload) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  const state = loadState(z);
  if (!state.base.length) throw Object.assign(new Error('No active Base Data found. Upload Base Data first.'), { status: 400 });

  const baseSet = new Set(state.base.map((r) => normConId(r.conId)));
  const mode = String(payload.mode || 'merge').toLowerCase();
  const discons = mode === 'replace' ? {} : (state.discons || {});
  const incoming = Array.isArray(payload.entries) ? payload.entries : [];

  let matchedRows = 0;
  let ignoredNotInBase = 0;

  for (const e of incoming) {
    const cid = normConId(e.conId || e.CON_ID);
    const dt = fmtDateDot(e.disconDate || e.date || '');
    if (!cid || !dt) continue;
    if (!baseSet.has(cid)) { ignoredNotInBase++; continue; }
    const existing = discons[cid];
    if (!existing || dateSortKey(dt) >= dateSortKey(existing.disconDate)) {
      discons[cid] = { disconDate: dt, status: String(e.status || '').trim() };
    }
    matchedRows++;
  }

  const nowIso = new Date().toISOString();
  const meta = state.meta || { driveId: 'drv_legacy', zoneId: z };
  meta.lastDisconAt = nowIso;
  meta.lastDisconFile = String(payload.fileName || '').trim();
  meta.latestUpdateDate = nowIso.slice(0, 10);
  meta.summary = computeSummary(state.base, state.payments, discons);

  writeJsonGz(path.join(state.dir, 'active_discons.json'), discons);
  writeAtomic(path.join(state.dir, 'meta.json'), JSON.stringify(meta, null, 2));

  const compiled = compileAndPublishCsv(z, { ...state, discons, meta }, nowIso.slice(0, 10));
  return {
    status: 'success',
    mode,
    matchedRows,
    totalDisconnected: Object.keys(discons).length,
    ignoredNotInBase,
    summary: meta.summary,
    version: compiled.version,
    updatedAt: compiled.updatedAt
  };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw.trim() ? JSON.parse(raw) : {};
}

async function handle(req, res, url) {
  try {
    const p = url.pathname;
    const zoneId = String(url.searchParams.get('zone') || url.searchParams.get('zoneId') || 'malda').trim().toLowerCase();

    if (req.method === 'GET' && p === '/api/discon-vm/meta') {
      const state = loadState(zoneId);
      const summary = state.base.length ? computeSummary(state.base, state.payments, state.discons) : null;
      return jsonOut(res, 200, {
        status: 'success',
        zoneId,
        hasBase: state.base.length > 0,
        meta: state.meta ? { ...state.meta, summary } : null,
        pastDrives: listPastDrives(zoneId)
      });
    }

    if (req.method === 'GET' && p === '/api/discon-vm/base-ids') {
      const state = loadState(zoneId);
      return jsonOut(res, 200, {
        status: 'success',
        zoneId,
        count: state.base.length,
        ids: state.base.map((r) => normConId(r.conId))
      });
    }

    if (req.method === 'POST' && p === '/api/discon-vm/base') {
      const body = await readJsonBody(req);
      let rows = body.rows;
      if (!rows && typeof body.rowsGzipBase64 === 'string') {
        rows = JSON.parse(zlib.gunzipSync(Buffer.from(body.rowsGzipBase64, 'base64')).toString('utf8'));
      }
      const out = saveBaseDrive(body.zoneId || zoneId, { ...body, rows });
      return jsonOut(res, 200, out);
    }

    if (req.method === 'POST' && p === '/api/discon-vm/payments') {
      const body = await readJsonBody(req);
      let entries = body.entries;
      if (!entries && typeof body.entriesGzipBase64 === 'string') {
        entries = JSON.parse(zlib.gunzipSync(Buffer.from(body.entriesGzipBase64, 'base64')).toString('utf8'));
      }
      const out = applyPayments(body.zoneId || zoneId, { ...body, entries });
      return jsonOut(res, 200, out);
    }

    if (req.method === 'POST' && p === '/api/discon-vm/disconnections') {
      const body = await readJsonBody(req);
      let entries = body.entries;
      if (!entries && typeof body.entriesGzipBase64 === 'string') {
        entries = JSON.parse(zlib.gunzipSync(Buffer.from(body.entriesGzipBase64, 'base64')).toString('utf8'));
      }
      const out = applyDisconnections(body.zoneId || zoneId, { ...body, entries });
      return jsonOut(res, 200, out);
    }

    return jsonOut(res, 404, { status: 'error', error: 'Not found.' });
  } catch (err) {
    const status = err && err.status >= 400 && err.status < 600 ? err.status : 500;
    return jsonOut(res, status, { status: 'error', error: String(err && err.message ? err.message : err) });
  }
}

module.exports = {
  normConId,
  saveBaseDrive,
  applyPayments,
  applyDisconnections,
  loadState,
  listPastDrives,
  handle
};
