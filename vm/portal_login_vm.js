'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');

const USERS_FILE = String(
  process.env.MZO_PORTAL_USERS_FILE || '/opt/mzo/data/portal_users.json'
).trim();

const DB_FIELDS = [
  'username', 'pin', 'name', 'role', 'last_login',
  'dtr_autho', 'ss_autho', 'dd_autho', 'nsc_autho', 'nsc_upload_autho',
  'stock_upload_autho', 'stock_allot_autho', 'stock_cancel_autho',
  'defective_upload_autho', 'disconnection_sync_autho', 'pending_mc_sync_autho', 'capex_upload_autho', 'eoffice_upload_autho', 'unbilled_upload_autho', 'cmo_upload_autho', 'loss_upload_autho', 'docket_upload_autho',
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
    google_link: src.google_link || undefined,
    zone_id: str(src.zone_id) || undefined,
    designation: str(src.designation) || undefined,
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
    docket_upload_autho: str(src.docket_upload_autho || src['docket-upload-autho']) || undefined,
    pending_mc_sync_autho: str(src.pending_mc_sync_autho != null ? src.pending_mc_sync_autho : src['pending-mc-sync-autho']),
    capex_upload_autho: str(src.capex_upload_autho != null ? src.capex_upload_autho : src['capex-upload-autho']),
    eoffice_upload_autho: str(src.eoffice_upload_autho != null ? src.eoffice_upload_autho : src['eoffice-upload-autho']),
    unbilled_upload_autho: str(src.unbilled_upload_autho != null ? src.unbilled_upload_autho : src['unbilled-upload-autho']),
    cmo_upload_autho: str(src.cmo_upload_autho != null ? src.cmo_upload_autho : src['cmo-upload-autho']),
    loss_upload_autho: str(src.loss_upload_autho != null ? src.loss_upload_autho : src['loss-upload-autho']),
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

// The VM is the single consumer of challenges across Vercel instances.
const challenges = new Map();
const applications = new Map();
function offices() {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'zones.json'), 'utf8'));
  const options = [];
  for (const [zone_id, zone] of Object.entries(config.zones)) {
    function add(level, region_code = '', division_code = '', ccc_code = '') {
      const names = [zone.name, region_code, division_code, ccc_code].filter(Boolean);
      options.push({
        id: JSON.stringify([zone_id, region_code, division_code, ccc_code]),
        label: level + ' - ' + names.reverse().join(' / '),
        scope: { zone_id, zone_code: zone.name, region_code, division_code, ccc_code }
      });
    }
    add('Zone');
    for (const [region, r] of Object.entries(zone.regions)) {
      add('Region', region);
      for (const [division, d] of Object.entries(r.divisions)) {
        add('Division', region, division);
        for (const unit of d.cccs) add('CCC', region, division, unit.name);
      }
    }
  }
  return options;
}

function cleanText(value, limit) {
  if (typeof value !== 'string' || value.length > limit || /[<>\x00-\x1f]/.test(value)) return '';
  return value.trim();
}
const requestsFile = USERS_FILE + '.google-requests';
function saveRequests(requests) {
  const tmp = requestsFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(requests), { mode: 0o600 });
  fs.renameSync(tmp, requestsFile);
}

function googleAccess(body, res) {
  const ok = data => jsonResponse(res, 200, { status: 'success', ...data });
  const deny = () => ok({ state: 'denied' });
  const config = USERS_FILE + '.google-client';
  const clientId = fs.existsSync(config) ? fs.readFileSync(config, 'utf8').trim() : '';
  if (!/^[a-z0-9-]+\.apps\.googleusercontent\.com$/.test(clientId)) return ok({ state: 'disabled' });
  if (body.action === 'config') return ok({ clientId });
  const now = Date.now();
  if (body.action === 'challenge') {
    for (const [key, expires] of challenges) if (expires <= now) challenges.delete(key);
    if (challenges.size >= 5000) return deny();
    const secret = crypto.randomBytes(32).toString('base64url');
    challenges.set(secret, now + 300000);
    return ok({ secret, clientId });
  }
  const users = readUsers();
  if (!users.length) return ok({ state: 'unavailable' });
  const account = row => {
    const { pin, google_link, ...profile } = row;
    return ok({ state: 'approved', link: google_link.id, profile });
  };
  if (body.action === 'session') {
    const user = users.find(u => u.google_link && u.google_link.id === body.link);
    return user ? account(user) : deny();
  }
  const requests = fs.existsSync(requestsFile) ? JSON.parse(fs.readFileSync(requestsFile, 'utf8')) : [];
  if (body.action === 'submit') {
    const grant = applications.get(body.ticket);
    if (!grant || grant.expires <= now || grant.clientId !== clientId) return deny();
    const { sub, email, priorId } = grant;
    if (users.some(u => u.google_link && (u.google_link.sub === sub || u.google_link.email === email))) return deny();
    const prior = requests.find(r => r.sub === sub || r.email === email);
    if (priorId ? !prior || prior.id !== priorId || prior.state !== 'correction' : !!prior) return deny();
    const name = cleanText(body.name, 80);
    const designation = cleanText(body.designation, 80);
    const office = offices().find(o => o.id === body.office);
    if (!name || !designation || !office) return ok({ state: 'invalid' });
    if (!prior && requests.length >= 2000) return ok({ state: 'unavailable' });
    const entry = { id: crypto.randomUUID(), sub, email, name, designation, office: office.id, state: 'pending', at: now };
    if (prior) requests[requests.indexOf(prior)] = entry;
    else requests.push(entry);
    saveRequests(requests);
    applications.delete(body.ticket);
    return ok({ state: 'pending' });
  }
  if (body.action === 'signin') {
    const expires = challenges.get(body.secret);
    challenges.delete(body.secret);
    if (!expires || expires <= now || body.clientId !== clientId || !body.sub || !body.email) return deny();
    const linked = users.filter(u => u.google_link && u.google_link.sub === body.sub);
    if (linked.length) {
      if (linked.length !== 1 || linked[0].google_link.email !== body.email) return deny();
      if (!linked[0].google_link.firstLogin) {
        linked[0].google_link.firstLogin = now;
        writeUsers(users);
      }
      return account(linked[0]);
    }
    if (users.some(u => u.google_link && u.google_link.email === body.email)) return deny();
    const prior = requests.find(r => r.sub === body.sub || r.email === body.email);
    if (prior && (prior.sub !== body.sub || prior.email !== body.email)) return deny();
    if (prior && prior.state !== 'correction') return ok({ state: prior.state, note: prior.note });
    for (const [key, grant] of applications) if (grant.expires <= now) applications.delete(key);
    if (applications.size >= 2000) return ok({ state: 'unavailable' });
    const ticket = crypto.randomBytes(32).toString('base64url');
    applications.set(ticket, { sub: body.sub, email: body.email, priorId: prior?.id, clientId, expires: now + 600000 });
    return ok({
      state: prior ? 'correction' : 'register', ticket, note: prior?.note, email: body.email,
      form: { name: prior?.name, designation: prior?.designation, office: prior?.office },
      offices: offices().map(({ id, label }) => ({ id, label }))
    });
  }
  const reviewer = users[findIndex(users, body.reviewer)];
  if (!reviewer || reviewer.role !== 'admin') return deny();
  if (body.action === 'list') {
    return ok({
      offices: offices().map(({ id, label }) => ({ id, label })),
      requests: requests.map(({ id, email, state, at, name, designation, office, note }) =>
        ({ id, email, state, at, name, designation, office, note })),
      links: users.filter(u => u.google_link).map(u => ({
        username: u.username, email: u.google_link.email, id: u.google_link.id,
        canRevoke: !!u.pin, signedIn: !!u.google_link.firstLogin,
        canRetire: !!(u.pin && u.google_link.firstLogin && u.role !== 'admin')
      }))
    });
  }
  if (!body.id) return deny();
  if (body.action === 'revoke' || body.action === 'retire') {
    const target = users.find(u => u.google_link && u.google_link.id === body.id);
    if (!target || !target.pin) return deny();
    if (body.action === 'retire') {
      if (!target.google_link.firstLogin || target.role === 'admin') return deny();
      target.pin = '';
    } else delete target.google_link;
    target.updated_at = new Date().toISOString();
    writeUsers(users);
    return ok({ state: 'saved' });
  }
  const i = requests.findIndex(r => r.id === body.id);
  const request = requests[i];
  if (!request) return deny();
  if (['correct', 'reject'].includes(body.action) && request.state === 'pending') {
    const note = cleanText(body.note, 240);
    if (!note && (body.action === 'correct' || body.note)) return deny();
    request.state = body.action === 'correct' ? 'correction' : 'rejected';
    request.note = note;
    request.id = crypto.randomUUID();
    request.reviewer = reviewer.username;
  } else if (body.action === 'reopen' && ['rejected', 'correction'].includes(request.state)) {
    request.state = 'pending';
    delete request.note;
    request.id = crypto.randomUUID();
  } else if (['approve', 'create', 'replace'].includes(body.action) && request.state === 'pending') {
    let target = users[findIndex(users, body.username)];
    if (body.action === 'create') {
      const office = offices().find(o => o.id === body.office);
      if (!office || !request.name || !request.designation || !request.office) return deny();
      const username = 'g-' + crypto.randomUUID().slice(0, 12);
      if (findIndex(users, username) !== -1) return deny();
      target = toDbRow({ username, name: request.name, designation: request.designation, role: 'user', ...office.scope });
      users.push(target);
    } else {
      if (!target || (target.role === 'admin' && reviewer !== target)) return deny();
      if (body.action === 'replace') {
        if (!body.previousLink || target.google_link?.id !== body.previousLink) return deny();
      } else if (target.google_link) return deny();
    }
    if (users.some(u => u.google_link && (u.google_link.sub === request.sub || u.google_link.email === request.email))) return deny();
    target.google_link = { id: request.id, email: request.email, sub: request.sub, reviewer: reviewer.username, at: now };
    writeUsers(users);
    requests.splice(i, 1);
  } else return deny();
  saveRequests(requests);
  return ok({ state: 'saved' });
}

async function handle(req, res, url) {
  try {
    if (req.method === 'POST' && url.pathname === '/api/login-vm/google') {
      return googleAccess(await readBody(req), res);
    }
    if (req.method === 'GET' && url.pathname === '/api/login-vm/users') {
      const users = readUsers();
      return jsonResponse(res, 200, {
        status: 'success',
        users: users.map(({ google_link, ...row }) => row),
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
      if (existing.some(u => u.google_link) || incoming.some(u => u.google_link)) {
        return jsonResponse(res, 409, { status: 'error', error: 'Bulk import cannot replace Google account links.' });
      }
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
        delete row.google_link;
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
        next.google_link = users[idx].google_link;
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
        if (!pin || !users[idx].pin) {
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
