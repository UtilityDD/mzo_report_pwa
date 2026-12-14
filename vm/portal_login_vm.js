'use strict';

const fs = require('fs');
const path = require('path');

const USERS_FILE = String(
  process.env.MZO_PORTAL_USERS_FILE || '/opt/mzo/data/portal_users.json'
).trim();

const DB_FIELDS = [
  'username', 'pin', 'name', 'role', 'last_login',
  'dtr_autho', 'ss_autho', 'dd_autho', 'nsc_autho', 'nsc_upload_autho',
  'stock_upload_autho', 'stock_allot_autho', 'stock_cancel_autho',
  'defective_upload_autho', 'disconnection_sync_autho', 'pending_mc_sync_autho',
  'load_ext_sync_autho', 'si_autho', 'si_divisions', 'sheets_autho',
  'zone_code', 'region_code', 'division_code', 'ccc_code', 'updated_at'
];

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

function toDbRow(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const row = {
    username: str(src.username || src.Username),
    pin: src.pin != null ? String(src.pin) : (src.PIN != null ? String(src.PIN) : ''),
    name: str(src.name || src.Name),
    role: str(src.role || src.Role),
    last_login: str(src.last_login || src.LastLogin),
    dtr_autho: str(src.dtr_autho != null ? src.dtr_autho : src['dtr-autho']),
    ss_autho: str(src.ss_autho != null ? src.ss_autho : src['ss-autho']),
    dd_autho: str(src.dd_autho != null ? src.dd_autho : src['dd-autho']),
    nsc_autho: str(src.nsc_autho != null ? src.nsc_autho : src['nsc-autho']),
    nsc_upload_autho: str(src.nsc_upload_autho != null ? src.nsc_upload_autho : src['nsc-upload-autho']),
    stock_upload_autho: str(src.stock_upload_autho != null ? src.stock_upload_autho : src['stock-upload-autho']),
    stock_allot_autho: str(src.stock_allot_autho != null ? src.stock_allot_autho : src['stock-allot-autho']),
    stock_cancel_autho: str(src.stock_cancel_autho != null ? src.stock_cancel_autho : src['stock-cancel-autho']),
    defective_upload_autho: str(src.defective_upload_autho != null ? src.defective_upload_autho : src['defective-upload-autho']),
    disconnection_sync_autho: str(src.disconnection_sync_autho != null ? src.disconnection_sync_autho : src['disconnection-sync-autho']),
    pending_mc_sync_autho: str(src.pending_mc_sync_autho != null ? src.pending_mc_sync_autho : src['pending-mc-sync-autho']),
    load_ext_sync_autho: str(src.load_ext_sync_autho != null ? src.load_ext_sync_autho : src['load-ext-sync-autho']),
    si_autho: str(src.si_autho != null ? src.si_autho : src['si-autho']),
    si_divisions: str(src.si_divisions != null ? src.si_divisions : src['si-divisions']),
    sheets_autho: str(src.sheets_autho != null ? src.sheets_autho : src['sheets-autho']),
    zone_code: str(src.zone_code),
    region_code: str(src.region_code),
    division_code: str(src.division_code),
    ccc_code: str(src.ccc_code),
    updated_at: str(src.updated_at) || new Date().toISOString()
  };
  return row;
}

function publicCount(users) {
  return Array.isArray(users) ? users.length : 0;
}

function readUsers() {
  if (!fs.existsSync(USERS_FILE)) return [];
  const parsed = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('Portal user store is not a list.');
  return parsed.map(toDbRow).filter((row) => row.username);
}

function writeUsers(users) {
  const rows = (users || []).map(toDbRow).filter((row) => row.username);
  rows.sort((a, b) => a.username.localeCompare(b.username, 'en', { sensitivity: 'base' }));
  fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
  const tmp = USERS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rows, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, USERS_FILE);
  try { fs.chmodSync(USERS_FILE, 0o600); } catch (_) {}
  return rows;
}

// Keep the last 10 copies of the user file before an import replaces it.
function backupUsersFile() {
  try {
    if (!fs.existsSync(USERS_FILE)) return '';
    const dir = path.dirname(USERS_FILE);
    const base = path.basename(USERS_FILE);
    const dest = path.join(dir, `${base}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.copyFileSync(USERS_FILE, dest);
    try { fs.chmodSync(dest, 0o600); } catch (_) {}
    fs.readdirSync(dir).filter((f) => f.startsWith(base + '.bak-')).sort().slice(0, -10)
      .forEach((f) => { try { fs.unlinkSync(path.join(dir, f)); } catch (_) {} });
    return dest;
  } catch (_) {
    return '';
  }
}

function findIndex(users, username) {
  const key = str(username).toLowerCase();
  return users.findIndex((row) => row.username.toLowerCase() === key);
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  if (!text) return {};
  return JSON.parse(text);
}

async function handle(req, res, url) {
  try {
    if (req.method === 'GET' && url.pathname === '/api/login-vm/users') {
      const users = readUsers();
      return jsonResponse(res, 200, {
        status: 'success',
        users,
        count: publicCount(users),
        source: 'oracle_vm'
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/login-vm/import') {
      const payload = await readBody(req);
      const incoming = Array.isArray(payload.users) ? payload.users : [];
      if (!incoming.length) {
        return jsonResponse(res, 400, { status: 'error', error: 'users list is required.' });
      }
      const existing = readUsers();
      if (existing.length && payload.force !== true && payload.force !== 1 && payload.force !== '1') {
        return jsonResponse(res, 409, {
          status: 'error',
          error: 'Portal user store already has rows. Send force=true to replace.',
          count: existing.length
        });
      }
      const backup = backupUsersFile();
      const saved = writeUsers(incoming);
      return jsonResponse(res, 200, {
        status: 'success',
        count: saved.length,
        backup: !!backup,
        source: 'oracle_vm'
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/login-vm/users') {
      const payload = await readBody(req);
      const action = str(payload.action).toLowerCase();
      const users = readUsers();

      if (action === 'create') {
        const row = toDbRow(payload.user || payload);
        if (!row.username || !str(row.pin)) {
          return jsonResponse(res, 400, { status: 'error', error: 'Username and PIN are required.' });
        }
        if (findIndex(users, row.username) !== -1) {
          return jsonResponse(res, 400, { status: 'error', error: 'Username already exists.' });
        }
        users.push(row);
        writeUsers(users);
        return jsonResponse(res, 200, { status: 'success', user: row, source: 'oracle_vm' });
      }

      if (action === 'update') {
        const incoming = payload.user || payload;
        const username = str(incoming.username || incoming.Username);
        const idx = findIndex(users, username);
        if (idx === -1) {
          return jsonResponse(res, 404, { status: 'error', error: 'User not found.' });
        }
        const next = toDbRow(Object.assign({}, users[idx], incoming, { username: users[idx].username }));
        if (!str(incoming.pin) && !str(incoming.PIN)) next.pin = users[idx].pin;
        users[idx] = next;
        writeUsers(users);
        return jsonResponse(res, 200, { status: 'success', user: next, source: 'oracle_vm' });
      }

      if (action === 'delete') {
        const username = str(payload.username || payload.Username);
        const idx = findIndex(users, username);
        if (idx === -1) {
          return jsonResponse(res, 404, { status: 'error', error: 'User not found.' });
        }
        users.splice(idx, 1);
        writeUsers(users);
        return jsonResponse(res, 200, { status: 'success', count: users.length, source: 'oracle_vm' });
      }

      if (action === 'hashpin') {
        const username = str(payload.username || payload.Username);
        const pin = payload.pin != null ? String(payload.pin) : '';
        const idx = findIndex(users, username);
        if (idx === -1) {
          return jsonResponse(res, 404, { status: 'error', error: 'User not found.' });
        }
        if (!pin) {
          return jsonResponse(res, 400, { status: 'error', error: 'Hashed PIN is required.' });
        }
        users[idx].pin = pin;
        users[idx].updated_at = new Date().toISOString();
        writeUsers(users);
        return jsonResponse(res, 200, { status: 'success', source: 'oracle_vm' });
      }

      return jsonResponse(res, 400, { status: 'error', error: 'Invalid action.' });
    }

    return jsonResponse(res, 404, { status: 'error', error: 'Not found.' });
  } catch (err) {
    const message = String(err && err.message ? err.message : 'Login VM failed.');
    const status = /JSON/i.test(message) ? 400 : 500;
    return jsonResponse(res, status, { status: 'error', error: message });
  }
}

module.exports = {
  handle,
  USERS_FILE,
  DB_FIELDS
};
