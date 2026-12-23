'use strict';

const fs = require('fs');
const path = require('path');

const DATA_ROOT = String(process.env.MZO_ZONES_DATA_DIR || '/opt/mzo/data/zones');
const ZONE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const VALID_CATS = new Set(['dispute', 'govt', 'school']);

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(obj));
}

function readBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (_) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function storePath(zoneId) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw new Error('Invalid zone');
  return path.join(DATA_ROOT, z, 'disconnection_disputes.json');
}

function loadStore(zoneId) {
  const fp = storePath(zoneId);
  if (!fs.existsSync(fp)) return { zone: zoneId, updatedAt: null, records: {} };
  try {
    const p = JSON.parse(fs.readFileSync(fp, 'utf8'));
    if (p && p.records && typeof p.records === 'object') return p;
  } catch (_) {}
  return { zone: zoneId, updatedAt: null, records: {} };
}

function saveStore(zoneId, store) {
  const fp = storePath(zoneId);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, fp);
}

async function handle(req, res, url) {
  const zoneId = String(url.searchParams.get('zone') || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(zoneId)) return sendJson(res, 400, { status: 'error', message: 'Invalid zone' });

  if (req.method === 'GET' && url.pathname === '/api/discon-disputes-vm/list') {
    const store = loadStore(zoneId);
    return sendJson(res, 200, {
      status: 'success',
      zone: zoneId,
      updatedAt: store.updatedAt,
      records: store.records
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/discon-disputes-vm/upsert') {
    let body;
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { status: 'error', message: e.message }); }
    const conId = String(body.conId || '').trim();
    if (!conId) return sendJson(res, 400, { status: 'error', message: 'conId is required' });
    const category = String(body.category || '').trim().toLowerCase();
    if (!VALID_CATS.has(category)) return sendJson(res, 400, { status: 'error', message: 'Category must be dispute, govt, or school' });

    const noteNo = String(body.eofficeNoteNo || '').trim();
    const noteDate = String(body.eofficeNoteDate || '').trim();
    const noteWith = String(body.eofficeWith || '').trim();
    if ((category === 'dispute' || category === 'govt') && (!noteNo || !noteDate || !noteWith)) {
      return sendJson(res, 400, {
        status: 'error',
        message: 'For Dispute / Govt, e-Office Note Number, Date Issued, and Currently With (Person/Officer) are required.'
      });
    }

    const actor = String(body.actor || 'user').trim().slice(0, 80);
    const nowIso = new Date().toISOString();
    const store = loadStore(zoneId);
    const prev = store.records[conId] || null;
    const followups = prev && Array.isArray(prev.followups) ? prev.followups.slice() : [];
    const noteText = String(body.note || '').trim();
    if (noteText) {
      followups.push({ text: noteText, eofficeWith: noteWith || (prev && prev.eofficeWith) || '', by: actor, at: nowIso });
    }

    const rec = {
      conId,
      name: String(body.name || (prev && prev.name) || '').trim(),
      cccCode: String(body.cccCode || (prev && prev.cccCode) || '').trim(),
      cccName: String(body.cccName || (prev && prev.cccName) || '').trim(),
      division: String(body.division || (prev && prev.division) || '').trim(),
      region: String(body.region || (prev && prev.region) || '').trim(),
      classDesc: String(body.classDesc || (prev && prev.classDesc) || '').trim(),
      osd: Number(body.osd != null ? body.osd : (prev && prev.osd) || 0) || 0,
      category,
      eofficeNoteNo: category === 'school' ? noteNo : noteNo,
      eofficeNoteDate: category === 'school' ? noteDate : noteDate,
      eofficeWith: category === 'school' ? noteWith : noteWith,
      status: 'open',
      createdBy: (prev && prev.createdBy) || actor,
      createdAt: (prev && prev.createdAt) || nowIso,
      updatedBy: actor,
      updatedAt: nowIso,
      resolvedBy: '',
      resolvedAt: '',
      followups
    };

    store.records[conId] = rec;
    store.updatedAt = nowIso;
    saveStore(zoneId, store);
    return sendJson(res, 200, { status: 'success', record: rec });
  }

  if (req.method === 'POST' && url.pathname === '/api/discon-disputes-vm/resolve') {
    let body;
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { status: 'error', message: e.message }); }
    if (!body.isAdmin) return sendJson(res, 403, { status: 'error', message: 'Only Admin can resolve or reopen cases.' });
    const conId = String(body.conId || '').trim();
    const store = loadStore(zoneId);
    const rec = store.records[conId];
    if (!rec) return sendJson(res, 404, { status: 'error', message: 'Record not found.' });
    const resolve = body.resolve !== false;
    const actor = String(body.actor || 'admin').trim().slice(0, 80);
    const nowIso = new Date().toISOString();
    rec.status = resolve ? 'resolved' : 'open';
    rec.resolvedBy = resolve ? actor : '';
    rec.resolvedAt = resolve ? nowIso : '';
    rec.updatedBy = actor;
    rec.updatedAt = nowIso;
    if (body.note && String(body.note).trim()) {
      if (!Array.isArray(rec.followups)) rec.followups = [];
      rec.followups.push({ text: (resolve ? '[Resolved] ' : '[Reopened] ') + String(body.note).trim(), by: actor, at: nowIso });
    }
    store.updatedAt = nowIso;
    saveStore(zoneId, store);
    return sendJson(res, 200, { status: 'success', record: rec });
  }

  return sendJson(res, 404, { status: 'error', message: 'Not found' });
}

module.exports = { handle };
