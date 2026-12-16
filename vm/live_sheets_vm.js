'use strict';

const PB_URL = () => String(process.env.PB_URL || 'http://127.0.0.1:8090').replace(/\/+$/, '');
const PB_EMAIL = () => String(process.env.PB_SUPERUSER_EMAIL || '').trim();
const PB_PASSWORD = () => String(process.env.PB_SUPERUSER_PASSWORD || '');

const COLLECTION = 'live_sheets';
const ZONE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

let pbToken = '';
let pbTokenUntil = 0;
let collectionEnsured = false;

function jsonOut(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text)
  });
  res.end(text);
}

function escapePbFilter(v) {
  return String(v || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function pbAuth() {
  if (pbToken && Date.now() < pbTokenUntil) return pbToken;
  const email = PB_EMAIL();
  const password = PB_PASSWORD();
  if (!email || !password) throw new Error('VM PocketBase credentials are not configured.');
  const res = await fetch(PB_URL() + '/api/collections/_superusers/auth-with-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identity: email, password })
  });
  const text = await res.text();
  if (!res.ok) throw new Error('PocketBase superuser login failed: HTTP ' + res.status);
  const data = JSON.parse(text);
  pbToken = data.token || '';
  pbTokenUntil = Date.now() + 50 * 60 * 1000;
  if (!pbToken) throw new Error('PocketBase superuser login returned no token.');
  return pbToken;
}

async function pbReq(method, apiPath, body) {
  const token = await pbAuth();
  const res = await fetch(PB_URL() + apiPath, {
    method,
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error(data.message || ('PocketBase HTTP ' + res.status));
    err.status = res.status;
    throw err;
  }
  return data;
}

async function ensureCollection() {
  if (collectionEnsured) return;
  try {
    await pbReq('GET', '/api/collections/' + COLLECTION);
    collectionEnsured = true;
    return;
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  await pbReq('POST', '/api/collections', {
    name: COLLECTION,
    type: 'base',
    fields: [
      { name: 'zone_id', type: 'text', required: true },
      { name: 'title', type: 'text', required: true },
      { name: 'sheet_url', type: 'text', required: true },
      { name: 'target_scope', type: 'text' },
      { name: 'due_date', type: 'text' },
      { name: 'priority', type: 'text' },
      { name: 'instructions', type: 'text' },
      { name: 'status', type: 'text' },
      { name: 'created_by', type: 'text' },
      { name: 'created_at', type: 'text' },
      { name: 'submissions_json', type: 'text' }
    ]
  });
  collectionEnsured = true;
}

function parseSubs(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function normalizeRecord(rec) {
  return {
    id: rec.id,
    zoneId: rec.zone_id || 'malda',
    title: rec.title || '',
    sheetUrl: rec.sheet_url || '',
    targetScope: rec.target_scope || 'All Zone',
    dueDate: rec.due_date || '',
    priority: rec.priority === 'urgent' ? 'urgent' : 'normal',
    instructions: rec.instructions || '',
    status: rec.status === 'closed' ? 'closed' : 'active',
    createdBy: rec.created_by || '',
    createdAt: rec.created_at || rec.created || '',
    submissions: parseSubs(rec.submissions_json)
  };
}

function validateZone(zoneId) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Valid zoneId is required.'), { status: 400 });
  return z;
}

function validateSheetUrl(urlStr) {
  const s = String(urlStr || '').trim();
  if (!/^https:\/\/(docs\.google\.com|forms\.gle)\//i.test(s)) {
    throw Object.assign(new Error('URL must be a valid https://docs.google.com/ or https://forms.gle/ link.'), { status: 400 });
  }
  return s;
}

async function listSheets(zoneId) {
  await ensureCollection();
  const z = validateZone(zoneId);
  const qs = new URLSearchParams({
    perPage: '200',
    filter: 'zone_id="' + escapePbFilter(z) + '"',
    sort: '-created_at'
  });
  const data = await pbReq('GET', '/api/collections/' + COLLECTION + '/records?' + qs.toString());
  const batch = Array.isArray(data.items) ? data.items : [];
  return batch.map(normalizeRecord);
}

async function createSheet(payload) {
  await ensureCollection();
  const z = validateZone(payload.zoneId);
  const title = String(payload.title || '').trim();
  if (!title) throw Object.assign(new Error('Title is required.'), { status: 400 });
  const sheetUrl = validateSheetUrl(payload.sheetUrl);

  const saved = await pbReq('POST', '/api/collections/' + COLLECTION + '/records', {
    zone_id: z,
    title: title.slice(0, 160),
    sheet_url: sheetUrl,
    target_scope: String(payload.targetScope || 'All Zone').trim().slice(0, 120),
    due_date: String(payload.dueDate || '').trim().slice(0, 32),
    priority: String(payload.priority || '').toLowerCase() === 'urgent' ? 'urgent' : 'normal',
    instructions: String(payload.instructions || '').trim().slice(0, 800),
    status: 'active',
    created_by: String(payload.createdBy || '').trim().slice(0, 80),
    created_at: new Date().toISOString(),
    submissions_json: '[]'
  });
  return normalizeRecord(saved);
}

async function updateSheet(id, payload) {
  await ensureCollection();
  const z = validateZone(payload.zoneId);
  const existing = await pbReq('GET', '/api/collections/' + COLLECTION + '/records/' + encodeURIComponent(id));
  if (!existing || existing.zone_id !== z) {
    throw Object.assign(new Error('Live Sheet not found.'), { status: 404 });
  }
  const patch = {};
  if (payload.title !== undefined) patch.title = String(payload.title).trim().slice(0, 160);
  if (payload.sheetUrl !== undefined) patch.sheet_url = validateSheetUrl(payload.sheetUrl);
  if (payload.targetScope !== undefined) patch.target_scope = String(payload.targetScope).trim().slice(0, 120);
  if (payload.dueDate !== undefined) patch.due_date = String(payload.dueDate).trim().slice(0, 32);
  if (payload.priority !== undefined) patch.priority = String(payload.priority).toLowerCase() === 'urgent' ? 'urgent' : 'normal';
  if (payload.instructions !== undefined) patch.instructions = String(payload.instructions).trim().slice(0, 800);
  if (payload.status !== undefined) patch.status = String(payload.status).toLowerCase() === 'closed' ? 'closed' : 'active';
  const saved = await pbReq('PATCH', '/api/collections/' + COLLECTION + '/records/' + encodeURIComponent(id), patch);
  return normalizeRecord(saved);
}

async function deleteSheet(id, zoneId) {
  await ensureCollection();
  const z = validateZone(zoneId);
  const existing = await pbReq('GET', '/api/collections/' + COLLECTION + '/records/' + encodeURIComponent(id));
  if (!existing || existing.zone_id !== z) {
    throw Object.assign(new Error('Live Sheet not found.'), { status: 404 });
  }
  await pbReq('DELETE', '/api/collections/' + COLLECTION + '/records/' + encodeURIComponent(id));
  return { deleted: true, id };
}

async function markSubmitted(id, payload) {
  await ensureCollection();
  const z = validateZone(payload.zoneId);
  const existing = await pbReq('GET', '/api/collections/' + COLLECTION + '/records/' + encodeURIComponent(id));
  if (!existing || existing.zone_id !== z) {
    throw Object.assign(new Error('Live Sheet not found.'), { status: 404 });
  }
  const office = String(payload.office || '').trim();
  if (!office) throw Object.assign(new Error('Office name is required.'), { status: 400 });
  const subs = parseSubs(existing.submissions_json);
  const entry = {
    office: office.slice(0, 100),
    level: String(payload.level || '').trim().slice(0, 32),
    submittedBy: String(payload.submittedBy || '').trim().slice(0, 80),
    submittedAt: new Date().toISOString(),
    remarks: String(payload.remarks || '').trim().slice(0, 300)
  };
  const idx = subs.findIndex((s) => s && String(s.office || '').toLowerCase() === office.toLowerCase());
  if (idx >= 0) subs[idx] = entry;
  else subs.push(entry);
  const saved = await pbReq('PATCH', '/api/collections/' + COLLECTION + '/records/' + encodeURIComponent(id), {
    submissions_json: JSON.stringify(subs)
  });
  return normalizeRecord(saved);
}

async function readJsonBody(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  if (!text.trim()) return {};
  return JSON.parse(text);
}

async function handle(req, res, url) {
  try {
    if (req.method === 'GET' && url.pathname === '/api/live-sheets-vm/list') {
      const items = await listSheets(url.searchParams.get('zone') || 'malda');
      return jsonOut(res, 200, { status: 'success', count: items.length, items });
    }
    if (req.method === 'POST' && url.pathname === '/api/live-sheets-vm/create') {
      const body = await readJsonBody(req);
      const item = await createSheet(body);
      return jsonOut(res, 200, { status: 'success', item });
    }
    if (req.method === 'POST' && url.pathname === '/api/live-sheets-vm/update') {
      const body = await readJsonBody(req);
      if (!body.id) return jsonOut(res, 400, { status: 'error', error: 'id is required.' });
      const item = await updateSheet(body.id, body);
      return jsonOut(res, 200, { status: 'success', item });
    }
    if (req.method === 'POST' && url.pathname === '/api/live-sheets-vm/delete') {
      const body = await readJsonBody(req);
      if (!body.id) return jsonOut(res, 400, { status: 'error', error: 'id is required.' });
      const result = await deleteSheet(body.id, body.zoneId);
      return jsonOut(res, 200, { status: 'success', ...result });
    }
    if (req.method === 'POST' && url.pathname === '/api/live-sheets-vm/submit') {
      const body = await readJsonBody(req);
      if (!body.id) return jsonOut(res, 400, { status: 'error', error: 'id is required.' });
      const item = await markSubmitted(body.id, body);
      return jsonOut(res, 200, { status: 'success', item });
    }
    return jsonOut(res, 404, { status: 'error', error: 'Not found.' });
  } catch (err) {
    const status = err && err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    return jsonOut(res, status, { status: 'error', error: String(err && err.message ? err.message : err) });
  }
}

function resetCacheForTest() {
  pbToken = '';
  pbTokenUntil = 0;
  collectionEnsured = false;
}

module.exports = {
  listSheets,
  createSheet,
  updateSheet,
  deleteSheet,
  markSubmitted,
  handle,
  resetCacheForTest
};
