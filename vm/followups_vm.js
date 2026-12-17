'use strict';

const PB_URL = () => String(process.env.PB_URL || 'http://127.0.0.1:8090').replace(/\/+$/, '');
const PB_EMAIL = () => String(process.env.PB_SUPERUSER_EMAIL || '').trim();
const PB_PASSWORD = () => String(process.env.PB_SUPERUSER_PASSWORD || '');

const COLLECTION = 'consumer_followups';
const VALID_MODULES = new Set(['nsc', 'dd_visit', 'upcoming_dd', 'unbilled', 'defective', 'disconnection']);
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
    const col = await pbReq('GET', '/api/collections/' + COLLECTION);
    const fields = Array.isArray(col && col.fields) ? col.fields : [];
    if (fields.length && !fields.some((f) => f && f.name === 'entry_id')) {
      await pbReq('PATCH', '/api/collections/' + COLLECTION, {
        fields: fields.concat([{ name: 'entry_id', type: 'text' }])
      });
    }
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
      { name: 'module', type: 'text', required: true },
      { name: 'consumer_id', type: 'text', required: true },
      { name: 'entry_id', type: 'text' },
      { name: 'office_code', type: 'text' },
      { name: 'office_name', type: 'text' },
      { name: 'status', type: 'text' },
      { name: 'remarks', type: 'text' },
      { name: 'next_action_date', type: 'text' },
      { name: 'extra_json', type: 'text' },
      { name: 'updated_by', type: 'text' },
      { name: 'updated_at', type: 'text' }
    ]
  });
  collectionEnsured = true;
}

function normalizeRecord(rec) {
  let extra = null;
  if (rec.extra_json) {
    try { extra = JSON.parse(rec.extra_json); } catch (_) { extra = null; }
  }
  return {
    id: rec.id,
    entryId: rec.entry_id || (extra && extra.id ? String(extra.id) : ''),
    zoneId: rec.zone_id || '',
    module: rec.module || '',
    consumerId: rec.consumer_id || '',
    officeCode: rec.office_code || '',
    officeName: rec.office_name || '',
    status: rec.status || '',
    remarks: rec.remarks || '',
    nextActionDate: rec.next_action_date || '',
    extra,
    updatedBy: rec.updated_by || '',
    updatedAt: rec.updated_at || rec.updated || ''
  };
}

function validateZoneAndModule(zoneId, mod) {
  const z = String(zoneId || '').trim().toLowerCase();
  const m = String(mod || '').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Valid zoneId is required.'), { status: 400 });
  if (m && !VALID_MODULES.has(m)) throw Object.assign(new Error('Invalid follow-up module: ' + m), { status: 400 });
  return { z, m };
}

async function listFollowups(opts) {
  await ensureCollection();
  const { z, m } = validateZoneAndModule(opts.zoneId, opts.module);
  const filters = ['zone_id="' + escapePbFilter(z) + '"'];
  if (m) filters.push('module="' + escapePbFilter(m) + '"');
  if (opts.officeCode) filters.push('office_code="' + escapePbFilter(opts.officeCode) + '"');
  if (opts.consumerId) filters.push('consumer_id="' + escapePbFilter(opts.consumerId) + '"');

  const items = [];
  let page = 1;
  while (true) {
    const qs = new URLSearchParams({
      perPage: '500',
      page: String(page),
      filter: filters.join(' && '),
      sort: '-updated_at'
    });
    const data = await pbReq('GET', '/api/collections/' + COLLECTION + '/records?' + qs.toString());
    const batch = Array.isArray(data.items) ? data.items : [];
    for (const r of batch) items.push(normalizeRecord(r));
    if (!batch.length || items.length >= (data.totalItems || items.length)) break;
    page++;
  }
  return items;
}

async function upsertFollowup(payload) {
  await ensureCollection();
  const { z, m } = validateZoneAndModule(payload.zoneId, payload.module);
  if (!m) throw Object.assign(new Error('module is required.'), { status: 400 });
  const consumerId = String(payload.consumerId || '').trim();
  if (!consumerId) throw Object.assign(new Error('consumerId is required.'), { status: 400 });

  const entryId = String(payload.entryId || (payload.extra && payload.extra.id) || '').trim();
  const nowIso = new Date().toISOString();
  const recordBody = {
    zone_id: z,
    module: m,
    consumer_id: consumerId,
    entry_id: entryId,
    office_code: String(payload.officeCode || '').trim(),
    office_name: String(payload.officeName || '').trim(),
    status: String(payload.status || '').trim(),
    remarks: String(payload.remarks || '').trim(),
    next_action_date: String(payload.nextActionDate || '').trim(),
    extra_json: payload.extra ? JSON.stringify(payload.extra) : '',
    updated_by: String(payload.updatedBy || '').trim(),
    updated_at: String(payload.updatedAt || nowIso)
  };

  const filterParts = [
    'zone_id="' + escapePbFilter(z) + '"',
    'module="' + escapePbFilter(m) + '"',
    'consumer_id="' + escapePbFilter(consumerId) + '"'
  ];
  if (entryId) filterParts.push('entry_id="' + escapePbFilter(entryId) + '"');
  const filter = filterParts.join(' && ');
  const existing = await pbReq(
    'GET',
    '/api/collections/' + COLLECTION + '/records?' + new URLSearchParams({ perPage: '1', filter }).toString()
  );
  const hit = existing && Array.isArray(existing.items) && existing.items[0];
  let saved;
  if (hit && hit.id) {
    saved = await pbReq('PATCH', '/api/collections/' + COLLECTION + '/records/' + encodeURIComponent(hit.id), recordBody);
  } else {
    saved = await pbReq('POST', '/api/collections/' + COLLECTION + '/records', recordBody);
  }
  return normalizeRecord(saved);
}

async function deleteFollowup(payload) {
  await ensureCollection();
  const { z, m } = validateZoneAndModule(payload.zoneId, payload.module);
  const entryId = String(payload.entryId || '').trim();
  const recId = String(payload.id || '').trim();
  if (!entryId && !recId) throw Object.assign(new Error('entryId or id is required.'), { status: 400 });

  const filterParts = ['zone_id="' + escapePbFilter(z) + '"'];
  if (m) filterParts.push('module="' + escapePbFilter(m) + '"');
  if (entryId) filterParts.push('entry_id="' + escapePbFilter(entryId) + '"');
  else filterParts.push('id="' + escapePbFilter(recId) + '"');

  const found = await pbReq(
    'GET',
    '/api/collections/' + COLLECTION + '/records?' + new URLSearchParams({ perPage: '10', filter: filterParts.join(' && ') }).toString()
  );
  const items = Array.isArray(found && found.items) ? found.items : [];
  let deletedCount = 0;
  for (const item of items) {
    await pbReq('DELETE', '/api/collections/' + COLLECTION + '/records/' + encodeURIComponent(item.id));
    deletedCount++;
  }
  return { deletedCount };
}

async function readJsonBody(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  if (!text.trim()) return {};
  return JSON.parse(text);
}

async function handle(req, res, url) {
  try {
    if (req.method === 'GET' && url.pathname === '/api/followups-vm/list') {
      const items = await listFollowups({
        zoneId: url.searchParams.get('zone') || url.searchParams.get('zoneId') || 'malda',
        module: url.searchParams.get('module') || '',
        officeCode: url.searchParams.get('officeCode') || '',
        consumerId: url.searchParams.get('consumerId') || ''
      });
      return jsonOut(res, 200, { status: 'success', count: items.length, items });
    }
    if (req.method === 'POST' && url.pathname === '/api/followups-vm/upsert') {
      const body = await readJsonBody(req);
      const saved = await upsertFollowup(body);
      return jsonOut(res, 200, { status: 'success', item: saved });
    }
    if (req.method === 'POST' && url.pathname === '/api/followups-vm/bulk') {
      const body = await readJsonBody(req);
      const rows = Array.isArray(body.items) ? body.items : [];
      if (!rows.length) return jsonOut(res, 400, { status: 'error', error: 'items array is required.' });
      let savedCount = 0;
      const errors = [];
      for (let i = 0; i < rows.length; i++) {
        try {
          await upsertFollowup({ ...rows[i], zoneId: rows[i].zoneId || body.zoneId, module: rows[i].module || body.module });
          savedCount++;
        } catch (err) {
          errors.push({ index: i, error: err.message });
        }
      }
      return jsonOut(res, 200, { status: 'success', savedCount, errorCount: errors.length, errors: errors.slice(0, 20) });
    }
    if (req.method === 'POST' && url.pathname === '/api/followups-vm/delete') {
      const body = await readJsonBody(req);
      const out = await deleteFollowup(body);
      return jsonOut(res, 200, { status: 'success', deletedCount: out.deletedCount });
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
  listFollowups,
  upsertFollowup,
  deleteFollowup,
  handle,
  resetCacheForTest
};
