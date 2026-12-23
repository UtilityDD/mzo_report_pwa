'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const loginVm = require('./portal_login_vm');
const zoneEngine = require('./zone_snapshot_engine');
const followupsVm = require('./followups_vm');
const liveSheetsVm = require('./live_sheets_vm');
const logsVm = require('./activity_logs_vm');
const nscSnapshotsVm = require('./nsc_snapshots_vm');
const docketVm = require('./docket_vm');
const disconVm = require('./disconnection_vm');
const unbilledMruVm = require('./unbilled_mru_vm');
const lossVm = require('./loss_vm');
const icdsVm = require('./icds_vm');
const disconDisputesVm = require('./disconnection_disputes_vm');
const unbilledDetailVm = require('./unbilled_detail_vm');

const PORT = Number(process.env.PORT || 3817);
const PB_URL = String(process.env.PB_URL || 'http://127.0.0.1:8090').replace(/\/+$/, '');
const PB_EMAIL = String(process.env.PB_SUPERUSER_EMAIL || '').trim();
const PB_PASSWORD = String(process.env.PB_SUPERUSER_PASSWORD || '');
const SHARED_SECRET = String(process.env.STOCK_ALLOTMENT_VM_SHARED_SECRET || '').trim();
const SNAPSHOT_DIR = String(process.env.MZO_SNAPSHOT_DIR || '/opt/mzo/data/snapshots');
const BACKUP_DIR = String(process.env.MZO_ALLOTMENT_BACKUP_DIR || '/opt/mzo/backup');
const SNAPSHOT_FILE = path.join(SNAPSHOT_DIR, 'stock_allotments.json');
const MANIFEST_FILE = path.join(SNAPSHOT_DIR, 'manifest.json');

let pbToken = '';
let pbTokenUntil = 0;

function jsonResponse(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text)
  });
  res.end(text);
}

function authorized(req) {
  if (!SHARED_SECRET) return false;
  return req.headers['x-mzo-vm-secret'] === SHARED_SECRET;
}

async function pbAuth() {
  if (pbToken && Date.now() < pbTokenUntil) return pbToken;
  if (!PB_EMAIL || !PB_PASSWORD) throw new Error('VM PocketBase credentials are not configured.');
  const res = await fetch(PB_URL + '/api/collections/_superusers/auth-with-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identity: PB_EMAIL, password: PB_PASSWORD })
  });
  const text = await res.text();
  if (!res.ok) throw new Error('PocketBase superuser login failed: HTTP ' + res.status);
  const data = JSON.parse(text);
  pbToken = data.token || '';
  pbTokenUntil = Date.now() + 50 * 60 * 1000;
  if (!pbToken) throw new Error('PocketBase superuser login returned no token.');
  return pbToken;
}

async function pbRequest(method, apiPath, body) {
  const token = await pbAuth();
  const res = await fetch(PB_URL + apiPath, {
    method,
    headers: {
      Authorization: token,
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
  if (!res.ok) throw new Error(data.message || ('PocketBase HTTP ' + res.status));
  return data;
}

function num(value) {
  if (value === '' || value == null) return null;
  const n = Number(String(value).replace(/,/g, ''));
  return Number.isNaN(n) ? null : n;
}

function normalizeDate(raw, fallback) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (m) return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  return String(fallback || '').slice(0, 10);
}

function pbRow(row) {
  return {
    AllotmentNo: row.allotment_no || '',
    Date: normalizeDate(row.date, row.created_at),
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
    CreatedAt: row.created_at || '',
    Status: String(row.status || 'active').toLowerCase() === 'cancelled' ? 'cancelled' : 'active',
    CancelledAt: row.cancelled_at || '',
    CancelledBy: row.cancelled_by || '',
    CancelReason: row.cancel_reason || ''
  };
}

async function listAllRows() {
  const items = [];
  let page = 1;
  while (true) {
    const data = await pbRequest('GET', '/api/collections/ds_stock_allotments/records?perPage=1000&page=' + page + '&sort=-date,-allotment_no');
    const pageItems = Array.isArray(data.items) ? data.items : [];
    items.push(...pageItems);
    if (!pageItems.length || items.length >= (data.totalItems || items.length)) break;
    page++;
  }
  return items.map(pbRow);
}

async function nextAllotmentNumber() {
  const year = new Date().getFullYear();
  const data = await pbRequest('GET', '/api/collections/ds_stock_allot_seq/records?perPage=1&filter=' + encodeURIComponent('year=' + year));
  let seq = 1;
  if (Array.isArray(data.items) && data.items[0]) {
    seq = Number(data.items[0].next_seq) || 1;
    await pbRequest('PATCH', '/api/collections/ds_stock_allot_seq/records/' + data.items[0].id, {
      next_seq: seq + 1
    });
  } else {
    await pbRequest('POST', '/api/collections/ds_stock_allot_seq/records', {
      year,
      next_seq: 2
    });
  }
  return 'MZO/ALT/' + year + '/' + String(seq).padStart(4, '0');
}

async function snapshotAllotments(rows) {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const raw = JSON.stringify(rows, null, 2);
  const tmp = SNAPSHOT_FILE + '.tmp';
  fs.writeFileSync(tmp, raw, 'utf8');
  fs.renameSync(tmp, SNAPSHOT_FILE);

  const stamp = new Date().toISOString();
  const sha = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 32);
  if (fs.existsSync(MANIFEST_FILE)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
      manifest.generatedAt = stamp;
      if (manifest.datasets && manifest.datasets.stock_allotments) {
        manifest.datasets.stock_allotments.version = 'a:' + sha;
        manifest.datasets.stock_allotments.updatedAt = stamp;
      }
      const mt = MANIFEST_FILE + '.tmp';
      fs.writeFileSync(mt, JSON.stringify(manifest, null, 2), 'utf8');
      fs.renameSync(mt, MANIFEST_FILE);
    } catch (_) {}
  }

  const backup = path.join(BACKUP_DIR, 'stock-allotments-' + stamp.replace(/[:.]/g, '-') + '.json');
  fs.writeFileSync(backup, raw, 'utf8');
}

async function createAllotment(payload) {
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  if (!rows.length) throw new Error('No allotment rows provided');
  const allotmentNo = await nextAllotmentNumber();
  const createdAt = new Date().toISOString();
  const createdBy = String(payload.createdBy || 'VM').trim();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    await pbRequest('POST', '/api/collections/ds_stock_allotments/records', {
      id_2: null,
      allotment_no: allotmentNo,
      date: normalizeDate(r.Date || r.date, createdAt),
      movement_type: String(r.MovementType || r.movementType || 'Allotment'),
      from_store: String(r.FromStore || r.fromStore || ''),
      from_plant_code: String(r.FromPlantCode || r.fromPlantCode || ''),
      division: String(r.Division || r.division || ''),
      plant_code: String(r.PlantCode || r.plantCode || ''),
      material_code: String(r.MaterialCode || r.materialCode || ''),
      material_description: String(r.MaterialDescription || r.materialDescription || ''),
      unit: String(r.Unit || r.unit || ''),
      present_stock_div: num(r.PresentStockDiv != null ? r.PresentStockDiv : r.presentStockDiv),
      source_stock_at_allot: num(r.SourceStockAtAllot != null ? r.SourceStockAtAllot : r.sourceStockAtAllot),
      zone_stock_at_allot: num(r.ZoneStockAtAllot != null ? r.ZoneStockAtAllot : r.zoneStockAtAllot),
      allotted_qty: num(r.AllottedQty != null ? r.AllottedQty : r.allottedQty),
      remarks: String(r.Remarks || r.remarks || ''),
      created_by: createdBy,
      created_at: createdAt,
      status: 'active',
      cancelled_at: '',
      cancelled_by: '',
      cancel_reason: '',
      _row_key: allotmentNo + '|' + (i + 1),
      _hash: crypto.createHash('sha1').update(JSON.stringify(r)).digest('hex'),
      _synced_at: createdAt
    });
  }

  const all = await listAllRows();
  await snapshotAllotments(all);
  return { status: 'success', allotmentNo, inserted: rows.length, source: 'oracle_vm_pocketbase' };
}

async function cancelAllotment(payload) {
  const no = String(payload.allotmentNo || payload.AllotmentNo || '').trim();
  if (!no) throw new Error('allotmentNo is required');
  const res = await pbRequest('GET', '/api/collections/ds_stock_allotments/records?perPage=1000&page=1&filter=' + encodeURIComponent('allotment_no="' + no + '"'));
  const items = Array.isArray(res.items) ? res.items : [];
  if (!items.length) throw new Error('Allotment not found: ' + no);
  if (items.every((r) => String(r.status || '').toLowerCase() === 'cancelled')) {
    return { status: 'success', allotmentNo: no, alreadyCancelled: true, linesUpdated: items.length };
  }
  const cancelledAt = new Date().toISOString();
  let count = 0;
  for (const item of items) {
    await pbRequest('PATCH', '/api/collections/ds_stock_allotments/records/' + item.id, {
      status: 'cancelled',
      cancelled_at: cancelledAt,
      cancelled_by: String(payload.cancelledBy || 'VM'),
      cancel_reason: String(payload.reason || payload.cancelReason || '')
    });
    count++;
  }
  const all = await listAllRows();
  await snapshotAllotments(all);
  return { status: 'success', allotmentNo: no, alreadyCancelled: false, linesUpdated: count };
}

async function replaceStockSnapshot(payload) {
  const csv = String(payload.csv || '');
  if (!csv.trim()) throw new Error('Missing stock snapshot CSV.');
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const tmp = path.join(SNAPSHOT_DIR, 'stock_snapshot.csv.tmp');
  fs.writeFileSync(tmp, csv.replace(/^\uFEFF/, ''), 'utf8');
  fs.renameSync(tmp, path.join(SNAPSHOT_DIR, 'stock_snapshot.csv'));
  const stamp = new Date().toISOString();
  const sha = crypto.createHash('sha1').update(csv).digest('hex').slice(0, 32);
  if (fs.existsSync(MANIFEST_FILE)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
      manifest.generatedAt = stamp;
      if (manifest.datasets && manifest.datasets.stock_snapshot) {
        manifest.datasets.stock_snapshot.version = 'a:' + sha;
        manifest.datasets.stock_snapshot.updatedAt = stamp;
      }
      const mt = MANIFEST_FILE + '.tmp';
      fs.writeFileSync(mt, JSON.stringify(manifest, null, 2), 'utf8');
      fs.renameSync(mt, MANIFEST_FILE);
    } catch (_) {}
  }
  const meta = {
    uploadedAt: stamp,
    uploadedBy: String(payload.uploadedBy || 'Vercel'),
    originalName: String(payload.originalName || 'stock_snapshot.csv'),
    reportDate: String(payload.reportDate || ''),
    publishedRows: Number(payload.publishedRows) || 0,
    source: 'oracle_vm',
    status: 'success'
  };
  fs.mkdirSync(path.join(SNAPSHOT_DIR, 'stock'), { recursive: true });
  fs.writeFileSync(path.join(SNAPSHOT_DIR, 'stock_meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return { status: 'success', source: 'oracle_vm', meta };
}

async function handleApi(req, res) {
  if (req.url.split('?')[0] === '/api/zones-vm/docket/read') return docketVm.read(req, res);
  if (!authorized(req)) return jsonResponse(res, 401, { status: 'error', error: 'Unauthorized VM bridge.' });
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/login-vm/')) {
    return loginVm.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/discon-vm/')) {
    return disconVm.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/unbilled-vm/')) {
    return unbilledMruVm.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/loss-vm/')) {
    return lossVm.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/icds-vm/')) {
    return icdsVm.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/discon-disputes-vm/')) {
    return disconDisputesVm.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/unbilled-detail-vm/')) {
    return unbilledDetailVm.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/zones-vm/nsc-snapshots') || url.pathname.startsWith('/api/zones-vm/trends')) {
    return nscSnapshotsVm.handle(req, res, url);
  }
  if (url.pathname === '/api/zones-vm/docket') return docketVm.handle(req, res, jsonResponse);
  if (url.pathname.startsWith('/api/zones-vm/')) {
    if (req.method === 'POST' && url.pathname === '/api/zones-vm/ingest') {
      const ds = String(url.searchParams.get('dataset') || '').trim().toLowerCase();
      const rd = String(url.searchParams.get('reportDate') || '').trim();
      const z = String(url.searchParams.get('defaultZoneId') || 'malda').trim().toLowerCase();
      if (ds === 'docket' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(z) && docketVm.active(z)) {
        return jsonResponse(res, 200, { status: 'success', dataset: ds, skipped: 'vm_native_active' });
      }
      // Once a VM-native Disconnection Base Drive exists, never let legacy Google Sheet sync clobber it
      if (ds === 'disconnection' && url.searchParams.get('forceVm') !== '1') {
        const st = disconVm.loadState(z);
        if (st && st.base && st.base.length > 0) {
          return jsonResponse(res, 200, { status: 'success', dataset: ds, skipped: 'vm_native_active' });
        }
      }
      res.on('finish', () => {
        if (res.statusCode === 200 && nscSnapshotsVm.VALID_DATASETS.has(ds)) {
          if (ds === 'docket' && (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(z) || docketVm.active(z))) return;
          try { nscSnapshotsVm.recordSnapshotFromGz(z, ds, rd); } catch (_) {}
        }
      });
    }
    return zoneEngine.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/followups-vm/')) {
    return followupsVm.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/live-sheets-vm/')) {
    return liveSheetsVm.handle(req, res, url);
  }
  if (url.pathname.startsWith('/api/logs-vm/')) {
    return logsVm.handle(req, res, url);
  }
  if (req.method === 'GET' && url.pathname === '/api/stock-vm/allotments') {
    try {
      const rows = await listAllRows();
      return jsonResponse(res, 200, { status: 'success', rows, count: rows.length, source: 'oracle_vm_pocketbase' });
    } catch (err) {
      return jsonResponse(res, 500, { status: 'error', error: err.message });
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/stock-vm/allotments') {
    let text = '';
    for await (const chunk of req) text += chunk;
    let payload;
    try { payload = text ? JSON.parse(text) : {}; } catch (_) { return jsonResponse(res, 400, { status: 'error', error: 'Invalid JSON.' }); }
    const action = String(payload.action || '');
    try {
      if (action === 'createAllotment') return jsonResponse(res, 200, await createAllotment(payload));
      if (action === 'cancelAllotment') return jsonResponse(res, 200, await cancelAllotment(payload));
      if (action === 'listAllotments') {
        const rows = await listAllRows();
        return jsonResponse(res, 200, { status: 'success', rows, count: rows.length, source: 'oracle_vm_pocketbase' });
      }
      if (action === 'getAllotment') {
        const no = String(payload.allotmentNo || payload.AllotmentNo || '').trim();
        if (!no) return jsonResponse(res, 400, { status: 'error', error: 'allotmentNo is required' });
        const rows = await listAllRows();
        const matched = rows.filter((row) => String(row.AllotmentNo || '') === no);
        if (!matched.length) return jsonResponse(res, 404, { status: 'error', error: 'Allotment not found: ' + no });
        return jsonResponse(res, 200, { status: 'success', allotmentNo: no, rows: matched, count: matched.length, source: 'oracle_vm_pocketbase' });
      }
      return jsonResponse(res, 400, { status: 'error', error: 'Invalid action.' });
    } catch (err) {
      const message = String(err.message || 'VM Stock Allotment failed.');
      const status = /No allotment rows provided|allotmentNo is required/i.test(message) ? 400
        : /Allotment not found/i.test(message) ? 404
        : 500;
      return jsonResponse(res, status, { status: 'error', error: message });
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/stock-vm/snapshot') {
    let text = '';
    for await (const chunk of req) text += chunk;
    const payload = {
      csv: text,
      reportDate: req.headers['x-report-date'] || '',
      publishedRows: Number(req.headers['x-published-rows']) || 0,
      uploadedBy: req.headers['x-uploaded-by'] || 'Vercel',
      originalName: req.headers['x-original-name'] || 'stock_snapshot.csv'
    };
    try {
      return jsonResponse(res, 200, await replaceStockSnapshot(payload));
    } catch (err) {
      return jsonResponse(res, 500, { status: 'error', error: err.message });
    }
  }
  jsonResponse(res, 404, { status: 'error', error: 'Not found.' });
}

module.exports = { handleApi };

if (require.main === module) {
  const server = http.createServer(handleApi);
  server.listen(PORT, '127.0.0.1', () => {
    console.log('Stock VM bridge listening on 127.0.0.1:' + PORT);
  });
}
