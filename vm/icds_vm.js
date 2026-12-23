'use strict';

const fs = require('fs');
const path = require('path');

const DATA_ROOT = String(process.env.MZO_ZONES_DATA_DIR || '/opt/mzo/data/zones');
const ZONE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const EDITABLE_FIELDS = [
  'wiringStatus',
  'wiringPo',
  'wiringPoDate',
  'application',
  'meter',
  'meterDate',
  'smartMeter',
  'remarks'
];

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function updatesFile(zoneId) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw new Error('Invalid zone');
  return path.join(DATA_ROOT, z, 'icds_updates.json');
}

function loadStore(zoneId) {
  const fp = updatesFile(zoneId);
  if (!fs.existsSync(fp)) return { zone: zoneId, updatedAt: null, records: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.records && typeof parsed.records === 'object') {
      return parsed;
    }
  } catch (_) {}
  return { zone: zoneId, updatedAt: null, records: {} };
}

function saveStore(zoneId, store) {
  const fp = updatesFile(zoneId);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, fp);
}

async function handle(req, res, url) {
  const zoneId = String(url.searchParams.get('zone') || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(zoneId)) {
    return sendJson(res, 400, { status: 'error', message: 'Invalid zone' });
  }

  if (req.method === 'GET' && url.pathname === '/api/icds-vm/updates') {
    const store = loadStore(zoneId);
    return sendJson(res, 200, {
      status: 'success',
      zone: zoneId,
      updatedAt: store.updatedAt,
      count: Object.keys(store.records).length,
      records: store.records
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/icds-vm/update') {
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return sendJson(res, 400, { status: 'error', message: e.message });
    }
    const awcKey = String(body.awcKey || '').trim();
    if (!awcKey) {
      return sendJson(res, 400, { status: 'error', message: 'awcKey is required' });
    }
    const fields = body.fields && typeof body.fields === 'object' ? body.fields : {};
    const baseLocked = body.baseLocked && typeof body.baseLocked === 'object' ? body.baseLocked : {};
    const isAdmin = !!body.isAdmin;
    const actor = String(body.actor || 'user').trim().slice(0, 80);
    const nowIso = new Date().toISOString();

    const store = loadStore(zoneId);
    const existing = store.records[awcKey] || { fields: {}, meta: {} };
    const nextFields = Object.assign({}, existing.fields);
    const nextMeta = Object.assign({}, existing.meta);

    const rejected = [];
    let changed = 0;

    for (const k of EDITABLE_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(fields, k)) continue;
      const incoming = String(fields[k] == null ? '' : fields[k]).trim();
      const prevSaved = String(existing.fields[k] == null ? '' : existing.fields[k]).trim();
      const lockedByBase = Boolean(baseLocked[k]);
      const lockedBySave = Boolean(prevSaved);

      if (incoming === prevSaved) continue;
      if (!isAdmin && (lockedByBase || lockedBySave)) {
        rejected.push(k);
        continue;
      }
      if (!isAdmin && !incoming) continue; // standard users only fill blank fields

      nextFields[k] = incoming;
      nextMeta[k] = { by: actor, at: nowIso };
      changed++;
    }

    if (rejected.length && !changed) {
      return sendJson(res, 403, {
        status: 'error',
        message: 'Field(s) already locked and can only be edited by Admin: ' + rejected.join(', ')
      });
    }

    if (changed > 0) {
      store.records[awcKey] = {
        fields: nextFields,
        meta: nextMeta,
        updatedBy: actor,
        updatedAt: nowIso
      };
      store.updatedAt = nowIso;
      saveStore(zoneId, store);
    }

    return sendJson(res, 200, {
      status: 'success',
      awcKey,
      changed,
      rejected,
      record: store.records[awcKey] || null
    });
  }

  return sendJson(res, 404, { status: 'error', message: 'Not found' });
}

module.exports = { handle };
