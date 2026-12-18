'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const parser = require('../lib/mzo_docket_upload');
const snapshots = require('./nsc_snapshots_vm');
const tickets = new Map();

function location(zone) {
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(zone)) throw Error('Invalid zone');
  const zones = process.env.MZO_ZONES_DATA_DIR || '/opt/mzo/data/zones';
  return path.join(path.dirname(zones), 'docket-private', zone + '.json.gz');
}
function active(zone) { return fs.existsSync(location(zone)); }
function legacyBaseline(zone) {
  const file = path.join(process.env.MZO_ZONES_DATA_DIR || '/opt/mzo/data/zones', zone, 'docket.csv.gz');
  const data = zlib.gunzipSync(fs.readFileSync(file));
  const rows = snapshots.parseCsvRows(data.toString('utf8'));
  const col = rows.shift()?.findIndex(v => v.trim().toUpperCase() === 'CCC_CODE');
  const offices = rows.map(row => row[col]?.trim());
  if (!offices.length || offices.some(code => !/^\d{7}$/.test(code))) throw Error('Invalid baseline');
  return { data, offices, version: 'legacy:' + crypto.createHash('sha256').update(data).digest('hex') };
}
function current(zone) {
  return active(zone) ? JSON.parse(zlib.gunzipSync(fs.readFileSync(location(zone))).toString('utf8')) : null;
}

function read(req, res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://mzo-reports.vercel.app');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const key = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1];
  const grant = tickets.get(key);
  tickets.delete(key);
  if (req.method !== 'GET' || !grant || grant.expires <= Date.now()) { res.writeHead(403); return res.end(); }
  try {
    const doc = current(grant.zone);
    if (!doc || doc.version !== grant.version) { res.writeHead(409); return res.end(); }
    const rows = doc.rows.filter(row => grant.codes.has(row[1]));
    const data = zlib.gzipSync(parser.csv(rows));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Encoding': 'gzip', 'Content-Length': data.length });
    res.end(data);
  } catch { res.writeHead(503); res.end(); }
}

function execute(body) {
  const { zone, codes, action, reportDate } = body;
  const doc = current(zone);
  const allowed = new Set(codes);
  if (!doc && !body.full) return action === 'meta' ? { direct: false, version: '' }
    : { conflict: 'The first direct export must cover the whole zone.' };
  const baseline = doc ? null : legacyBaseline(zone);
  const version = doc ? doc.version : baseline.version;
  const offices = doc ? doc.rows.map(r => r[1]).filter(code => allowed.has(code)) : baseline.offices;
  const occupied = [...new Set(offices)];
  if (action === 'meta') {
    if (!doc) return { direct: false, version, occupied, rows: offices.length };
    const result = { direct: true, version, reportDate: doc.reportDate,
      occupied, rows: offices.length };
    if (body.download) {
      for (const [key, grant] of tickets) if (grant.expires <= Date.now()) tickets.delete(key);
      if (tickets.size >= 4096) throw Error('Busy');
      result.ticket = crypto.randomBytes(32).toString('base64url');
      tickets.set(result.ticket, { zone, codes: allowed, version, expires: Date.now() + 60000 });
    }
    return result;
  }
  if (action !== 'publish' || !allowed.size) throw Error('Bad input');
  if (body.expected !== version) return { conflict: 'Data changed. Reload and check the replacement count.' };
  if (doc && doc.reportDate > reportDate) return { conflict: 'An older report cannot replace newer data.' };
  const incoming = parser.validate(body.text, reportDate, codes).rows;
  const included = new Set(incoming.map(r => r[1]));
  const omitted = occupied.filter(code => !included.has(code)).sort();
  if (omitted.length && JSON.stringify(body.confirmOmitted) !== JSON.stringify(omitted)) {
    return { conflict: 'Review and confirm offices with no remaining calls before publishing.' };
  }
  const kept = doc && !body.full ? doc.rows.filter(row => !allowed.has(row[1])) : [];
  const rows = kept.concat(incoming);
  if (new Set(rows.map(row => row[3])).size !== rows.length) return { conflict: 'Duplicate docket in another office.' };
  const next = { version: 'z:' + crypto.randomBytes(12).toString('hex'), reportDate, rows };
  const target = location(zone);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(next)), { mode: 0o600 });
  // Synchronous commit keeps concurrent submissions and Sheet callbacks out until both writes finish.
  const previous = doc && fs.readFileSync(target);
  const recovery = target + (doc ? '.previous' : '.legacy.csv.gz');
  const backup = previous || zlib.gzipSync(baseline.data);
  fs.writeFileSync(recovery + '.tmp', backup, { mode: 0o600 });
  if (!fs.readFileSync(recovery + '.tmp').equals(backup)) throw Error('Backup verification failed');
  fs.renameSync(recovery + '.tmp', recovery);
  fs.renameSync(tmp, target);
  try {
    snapshots.recordSnapshot(zone, 'docket', reportDate, parser.csv(rows));
  } catch (err) {
    if (previous) { fs.writeFileSync(tmp, previous, { mode: 0o600 }); fs.renameSync(tmp, target); }
    else fs.unlinkSync(target);
    throw err;
  }
  return { version: next.version, reportDate, rowsRead: incoming.length, accepted: incoming.length, rejected: 0 };
}

async function handle(req, res, reply) {
  try {
    if (req.method !== 'POST') return reply(res, 405, { status: 'error' });
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 4600000) return reply(res, 413, { status: 'error' });
      chunks.push(c);
    }
    const result = execute(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    return reply(res, result.conflict ? 409 : 200, result.conflict ?
      { status: 'error', message: result.conflict } : { status: 'success', ...result });
  } catch { return reply(res, 503, { status: 'error', message: 'Docket storage unavailable.' }); }
}
module.exports = { active, read, handle, execute };
