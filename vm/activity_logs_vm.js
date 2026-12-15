'use strict';

const fs = require('fs');
const path = require('path');

const LOGS_FILE = String(
  process.env.MZO_ACTIVITY_LOGS_FILE || '/opt/mzo/data/activity_logs.ndjson'
).trim();
const MAX_ENTRIES = Math.max(1000, Number(process.env.MZO_ACTIVITY_LOGS_MAX || 15000));
const TRIM_THRESHOLD = MAX_ENTRIES + 3000;

function jsonResponse(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text)
  });
  res.end(text);
}

function str(value) {
  return value == null ? '' : String(value).trim();
}

function normalizeEntry(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let ts = str(src.timestamp);
  if (!ts || isNaN(Date.parse(ts))) ts = new Date().toISOString();
  return {
    timestamp: ts,
    username: str(src.username),
    name: str(src.name),
    type: str(src.type) || 'activity',
    details: str(src.details)
  };
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function readAllLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw) return [];
  const lines = raw.split(/\r?\n/);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') entries.push(obj);
    } catch (_) {}
  }
  return entries;
}

function writeAllEntries(filePath, entries) {
  ensureDir(filePath);
  const kept = entries.length > MAX_ENTRIES ? entries.slice(-MAX_ENTRIES) : entries;
  const text = kept.map((e) => JSON.stringify(e)).join('\n') + (kept.length ? '\n' : '');
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try { fs.chmodSync(filePath, 0o600); } catch (_) {}
  return kept.length;
}

let appendCountSinceTrim = 0;

function appendEntry(entry, filePath) {
  const target = filePath || LOGS_FILE;
  ensureDir(target);
  const norm = normalizeEntry(entry);
  fs.appendFileSync(target, JSON.stringify(norm) + '\n', { encoding: 'utf8', mode: 0o600 });
  appendCountSinceTrim++;
  if (appendCountSinceTrim >= 500) {
    appendCountSinceTrim = 0;
    try {
      const all = readAllLines(target);
      if (all.length > TRIM_THRESHOLD) writeAllEntries(target, all);
    } catch (_) {}
  }
  return norm;
}

function queryEntries(opts, filePath) {
  const target = filePath || LOGS_FILE;
  const limit = Math.min(Math.max(Number(opts.limit) || 2000, 1), 10000);
  const sinceMs = opts.since ? Date.parse(opts.since) : NaN;
  const userFilter = str(opts.username).toLowerCase();
  const typeFilter = str(opts.type).toLowerCase();

  const all = readAllLines(target);
  const matched = [];
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i];
    if (Number.isFinite(sinceMs)) {
      const ms = Date.parse(e.timestamp || '');
      if (!Number.isFinite(ms) || ms < sinceMs) continue;
    }
    if (userFilter && str(e.username).toLowerCase() !== userFilter) continue;
    if (typeFilter && str(e.type).toLowerCase() !== typeFilter) continue;
    matched.push(e);
    if (matched.length >= limit) break;
  }
  matched.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
  return matched;
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  if (!text) return {};
  return JSON.parse(text);
}

async function handle(req, res, url, filePath) {
  const target = filePath || LOGS_FILE;
  try {
    if (req.method === 'GET' && url.pathname === '/api/logs-vm/list') {
      const logs = queryEntries({
        limit: url.searchParams.get('limit'),
        since: url.searchParams.get('since'),
        username: url.searchParams.get('username'),
        type: url.searchParams.get('type')
      }, target);
      return jsonResponse(res, 200, {
        status: 'success',
        logs,
        count: logs.length,
        source: 'oracle_vm'
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/logs-vm/append') {
      const payload = await readBody(req);
      const entry = appendEntry(payload.entry || payload, target);
      return jsonResponse(res, 200, {
        status: 'success',
        entry,
        source: 'oracle_vm'
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/logs-vm/import') {
      const payload = await readBody(req);
      const incoming = Array.isArray(payload.logs) ? payload.logs : [];
      if (!incoming.length) {
        return jsonResponse(res, 400, { status: 'error', error: 'logs list is required.' });
      }
      const existing = readAllLines(target);
      const merged = existing.concat(incoming.map(normalizeEntry));
      merged.sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));
      const count = writeAllEntries(target, merged);
      return jsonResponse(res, 200, {
        status: 'success',
        count,
        source: 'oracle_vm'
      });
    }

    return jsonResponse(res, 404, { status: 'error', error: 'Not found.' });
  } catch (err) {
    const message = String(err && err.message ? err.message : 'Activity Logs VM failed.');
    const status = /JSON/i.test(message) ? 400 : 500;
    return jsonResponse(res, status, { status: 'error', error: message });
  }
}

module.exports = {
  handle,
  appendEntry,
  queryEntries,
  LOGS_FILE
};

// Standalone server mode (separate from stock-allotment-vm so stock is never disturbed)
if (require.main === module) {
  const http = require('http');
  const PORT = Number(process.env.LOGS_VM_PORT || process.env.PORT || 3818);
  const SHARED_SECRET = String(
    process.env.LOGS_VM_SHARED_SECRET || process.env.STOCK_ALLOTMENT_VM_SHARED_SECRET || ''
  ).trim();

  const server = http.createServer((req, res) => {
    if (!SHARED_SECRET || req.headers['x-mzo-vm-secret'] !== SHARED_SECRET) {
      return jsonResponse(res, 401, { status: 'error', error: 'Unauthorized VM bridge.' });
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    return handle(req, res, url, LOGS_FILE);
  });

  server.listen(PORT, '127.0.0.1', () => {
    console.log('Activity Logs VM bridge listening on 127.0.0.1:' + PORT);
  });
}
