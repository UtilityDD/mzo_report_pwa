'use strict';

/**
 * VM login bridge + Vercel /api/login against a fixture store.
 * Uses fake users only. Does not read live portal rows.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SECRET = crypto.randomBytes(24).toString('hex');
const USERS_FILE = path.join(os.tmpdir(), 'mzo-login-vm-test-' + process.pid + '.json');

function request(port, method, urlPath, options) {
  const opts = options || {};
  return new Promise((resolve, reject) => {
    const payload = opts.body ? JSON.stringify(opts.body) : null;
    const headers = Object.assign({}, opts.headers || {});
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const chosen = probe.address().port;
      probe.close((err) => (err ? reject(err) : resolve(chosen)));
    });
  });
}

function waitFor(child, pattern, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Timed out waiting for VM bridge.')), timeoutMs || 8000);
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      if (pattern.test(buf)) {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (chunk) => { buf += chunk.toString('utf8'); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('VM bridge exited early: ' + code + ' ' + buf));
    });
  });
}

async function googleFlow(port, admin, fixtureDir) {
  const { OAuth2Client } = require('google-auth-library');
  const original = OAuth2Client.prototype.verifyIdToken;
  const origin = 'http://127.0.0.1:' + port;
  const path = '/api/login/google';
  const reviewPath = '/api/admin/google';
  const clientId = 'test.apps.googleusercontent.com';
  const headers = { ...admin, Origin: origin, Accept: 'application/json' };
  const cookie = (res, key) => (res.headers['set-cookie'] || []).find(c => c.startsWith(key + '=') && !c.startsWith(key + '=;'))?.split(';')[0];
  let claims;
  const challenge = async () => {
    const response = await request(port, 'GET', path);
    const config = JSON.parse(response.body);
    assert.strictEqual(config.clientId, clientId);
    claims = { sub: 'fixture-subject', email: 'fixture@example.test', hd: 'example.test',
      email_verified: true, nonce: config.nonce };
    return { headers: { Origin: origin, Cookie: cookie(response, 'mzo_google') }, body: { credential: 'fixture' } };
  };
  const login = options => request(port, 'POST', path, options);
  const list = async () => JSON.parse((await request(port, 'GET', reviewPath, { headers })).body);
  const decide = (id, action, username, extra = {}) => request(port, 'POST', reviewPath, { headers, body: { id, action, username, ...extra } });
  delete process.env.VERCEL;
  delete process.env.GOOGLE_ALLOW_PIN_RETIREMENT;
  process.env.GOOGLE_LOGIN_ENABLED = '0';
  assert.strictEqual(JSON.parse((await request(port, 'GET', path)).body).enabled, false);
  process.env.GOOGLE_LOGIN_ENABLED = '1';
  assert.strictEqual(JSON.parse((await request(port, 'GET', path)).body).enabled, false);
  fs.writeFileSync(USERS_FILE + '.google-client', clientId, { mode: 0o600 });
  process.env.GOOGLE_LOGIN_ENABLED = '1';
  OAuth2Client.prototype.verifyIdToken = async ({ audience, idToken }) => {
    assert.strictEqual(audience, clientId);
    if (idToken !== 'fixture') throw Error('Fixture invalid');
    return { getPayload: () => claims };
  };
  try {
    const wrongOrigin = await challenge();
    wrongOrigin.headers.Origin = 'https://example.invalid';
    assert.strictEqual((await login(wrongOrigin)).status, 403);
    const wrongNonce = await challenge();
    claims.nonce = 'wrong';
    assert.strictEqual((await login(wrongNonce)).status, 403);
    const unverified = await challenge();
    claims.email_verified = false;
    assert.strictEqual((await login(unverified)).status, 403);
    const invalid = await challenge();
    invalid.body.credential = 'invalid';
    assert.strictEqual((await login(invalid)).status, 401);
    assert.strictEqual((await list()).requests.length, 0);
    const start = await login(await challenge());
    const registration = JSON.parse(start.body);
    assert.strictEqual(registration.status, 'register');
    assert.ok(!cookie(start, 'mzo_session'));
    assert.strictEqual((await list()).requests.length, 0);
    const office = registration.offices.find(o => o.label.startsWith('CCC')).id;
    const submit = (form, extra = {}) => request(port, 'POST', path + '/register', {
      headers: { Origin: origin, Cookie: cookie(form, 'mzo_application') },
      body: { formId: JSON.parse(form.body).formId, name: 'Fixture', designation: 'Tester', office,
        email: 'forged@example.test', role: 'admin', ...extra }
    });
    assert.strictEqual((await submit(start, { formId: 'wrong' })).status, 403);
    assert.strictEqual((await submit(start, { office: 'unknown' })).status, 400);
    assert.strictEqual((await submit(start)).status, 200);
    assert.strictEqual((await submit(start)).status, 409);
    const first = (await list()).requests[0];
    assert.strictEqual(first.email, claims.email);
    assert.strictEqual((await decide(first.id, 'correct')).status, 409);
    assert.strictEqual((await decide(first.id, 'correct', null, { note: 'Fix title' })).status, 200);
    const correction = await login(await challenge());
    assert.strictEqual(JSON.parse(correction.body).note, 'Fix title');
    assert.strictEqual(JSON.parse(correction.body).form.office, office);
    assert.strictEqual((await submit(correction, { designation: 'Assistant' })).status, 200);
    assert.strictEqual((await list()).requests[0].designation, 'Assistant');
    const pending = await login(await challenge());
    assert.strictEqual(JSON.parse(pending.body).status, 'pending');
    assert.ok(!cookie(pending, 'mzo_session'));
    const { id } = (await list()).requests[0];
    assert.strictEqual((await decide(id, 'reject')).status, 200);
    assert.strictEqual(JSON.parse((await login(await challenge())).body).status, 'rejected');
    assert.strictEqual((await decide((await list()).requests[0].id, 'reopen')).status, 200);
    assert.strictEqual((await decide(id, 'approve', 'clerk')).status, 409);
    const current = (await list()).requests[0].id;
    assert.strictEqual((await decide(current, 'approve', 'clerk')).status, 200);
    assert.strictEqual((await decide(current, 'approve', 'clerk')).status, 409);
    const forged = await challenge();
    claims.sub = 'other';
    assert.strictEqual((await login(forged)).status, 403);
    const valid = await challenge();
    const success = await login(valid);
    assert.strictEqual(success.status, 200);
    const { profile } = JSON.parse(success.body);
    assert.strictEqual(profile.role, 'user');
    assert.strictEqual(profile['dtr-autho'], 'MAL');
    assert.ok(!profile.PIN && !profile.google_link && !profile.sub);
    const session = { headers: { Cookie: cookie(success, 'mzo_session'), Accept: 'application/json' } };
    assert.strictEqual((await login(valid)).status, 403);
    assert.strictEqual((await request(port, 'GET', '/api/session-check', session)).status, 200);
    assert.strictEqual((await request(port, 'GET', reviewPath, session)).status, 403);
    assert.strictEqual((await decide(current, 'retire')).status, 403);
    assert.strictEqual((await decide(current, 'revoke')).status, 200);
    assert.strictEqual((await request(port, 'GET', '/api/session-check', session)).status, 401);
    assert.strictEqual((await request(port, 'POST', '/api/login', { body: { username: 'clerk', pin: '1234' } })).status, 200);

    assert.strictEqual((await submit(await login(await challenge()))).status, 200);
    const newId = (await list()).requests[0].id;
    assert.strictEqual((await decide(newId, 'create', null, { office: 'invalid' })).status, 409);
    assert.strictEqual((await decide(newId, 'create', null, { office })).status, 200);
    const created = await login(await challenge());
    const scoped = JSON.parse(created.body).profile;
    assert.strictEqual(scoped.role, 'user');
    assert.strictEqual(scoped.ccc_code, JSON.parse(office)[3]);
    assert.ok(!scoped['dtr-autho']);
    const browser = { localStorage: { getItem: key => key === 'mzo_user_profile' ? JSON.stringify(scoped) : null } };
    require('vm').runInNewContext(fs.readFileSync(require.resolve('../mzo_scope.js'), 'utf8'), browser);
    browser.MzoScope.loadZones(require('../config/zones.json'));
    const rows = registration.offices.filter(o => o.label.startsWith('CCC')).map(o => ({ CCC: JSON.parse(o.id)[3] }));
    assert.ok(rows.length > 1);
    assert.deepStrictEqual(Array.from(browser.MzoScope.filterRows(rows)), [rows[0]]);
    const sessionHeaders = { Cookie: cookie(created, 'mzo_session') };
    const readMeta = async headers => {
      const response = await request(port, 'GET', '/api/docket/meta?download=1', { headers });
      assert.strictEqual(response.status, 200);
      return JSON.parse(response.body);
    };
    process.env.DOCKET_DIRECT_ENABLED = '1';
    const zone = require('../config/zones.json').defaultZone;
    const legacyDir = require('path').join(fixtureDir, 'zones', zone);
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacy = 'ccc_code\n1000001\n';
    fs.writeFileSync(require('path').join(legacyDir, 'docket.csv.gz'), require('zlib').gzipSync(legacy));
    const zoneMeta = await readMeta(admin);
    const exportRows = zoneMeta.codes.slice(0, 2).map((code, i) =>
      [code.slice(0, 4), code, 'Fixture', String(i + 1), '123', '', '', '', 'Supply', '', '01/01/2025 08:00:00']);
    const body = { text: require('../lib/mzo_docket_upload').csv(exportRows),
      reportDate: '2025-01-02', expected: zoneMeta.version, scopeId: zoneMeta.scopeId };
    const publish = headers => request(port, 'POST', '/api/docket/publish', { headers, body });
    assert.strictEqual((await publish(sessionHeaders)).status, 403);
    assert.strictEqual((await publish(admin)).status, 409);
    body.confirmOmitted = zoneMeta.occupied;
    assert.strictEqual((await publish(admin)).status, 200);
    const target = require('path').join(fixtureDir, 'docket-private', zone + '.json.gz');
    assert.strictEqual(require('zlib').gunzipSync(fs.readFileSync(target + '.legacy.csv.gz')).toString(), legacy);
    const firstVersion = fs.readFileSync(target);
    assert.strictEqual((await publish(admin)).status, 409);
    const limited = await readMeta(sessionHeaders);
    assert.strictEqual(limited.canUpload, false);
    assert.strictEqual(limited.rows, 1);
    const read = () => fetch(limited.readUrl, { headers: { Authorization: 'Bearer ' + limited.ticket } });
    const csv = await (await read()).text();
    assert.ok(csv.includes(zoneMeta.codes[0]) && !csv.includes(zoneMeta.codes[1]));
    assert.strictEqual((await read()).status, 403);
    const grant = await request(port, 'POST', '/api/admin/users/update', {
      headers: admin, body: { Username: scoped.Username, 'docket-upload-autho': 'Y' }
    });
    assert.strictEqual(grant.status, 200);
    const authorized = await readMeta(sessionHeaders);
    assert.strictEqual(authorized.canUpload, true);
    body.scopeId = authorized.scopeId;
    body.expected = authorized.version;
    assert.strictEqual((await publish(sessionHeaders)).status, 400);
    const firstRow = exportRows[0].slice();
    firstRow[3] = '99';
    body.text = require('../lib/mzo_docket_upload').csv([firstRow, firstRow]);
    assert.strictEqual((await publish(sessionHeaders)).status, 400);
    body.text = require('../lib/mzo_docket_upload').csv([firstRow]);
    assert.strictEqual((await publish(sessionHeaders)).status, 200);
    assert.ok(fs.readFileSync(target + '.previous').equals(firstVersion));
    const after = await readMeta(admin);
    assert.strictEqual(after.rows, 2);
    const combined = await (await fetch(after.readUrl, { headers: { Authorization: 'Bearer ' + after.ticket } })).text();
    assert.ok(combined.includes(',99,123,') && combined.includes(zoneMeta.codes[1]));
    delete process.env.DOCKET_DIRECT_ENABLED;
    assert.strictEqual((await decide(newId, 'revoke')).status, 409);
    const alt = async () => {
      const options = await challenge();
      claims.sub = 'alternate';
      claims.email = 'alternate@example.test';
      return login(options);
    };
    assert.strictEqual((await submit(await alt())).status, 200);
    const replacement = (await list()).requests[0].id;
    assert.strictEqual((await decide(replacement, 'replace', scoped.Username, { previousLink: 'stale' })).status, 409);
    assert.strictEqual((await decide(replacement, 'replace', scoped.Username, { previousLink: newId })).status, 200);
    session.headers.Cookie = cookie(created, 'mzo_session');
    assert.strictEqual((await request(port, 'GET', '/api/session-check', session)).status, 401);
    const recovered = JSON.parse((await alt()).body).profile;
    assert.strictEqual(recovered.Username, scoped.Username);
    assert.strictEqual(recovered.ccc_code, scoped.ccc_code);
  } finally {
    OAuth2Client.prototype.verifyIdToken = original;
    delete process.env.GOOGLE_LOGIN_ENABLED;
    fs.unlinkSync(USERS_FILE + '.google-client');
  }
}

function snapshotFlow(fixtureDir) {
  process.env.MZO_ZONES_DATA_DIR = path.join(fixtureDir, 'zones');
  delete process.env.MZO_ZONES_CONFIG;
  const snaps = require('../vm/nsc_snapshots_vm');
  const docket = require('../lib/mzo_docket_upload');
  const row = (div, code, name, doc, con, prob, dt) =>
    [div, code, name, doc, con, '', '', '', prob, '', dt];
  const day1 = docket.csv([
    row('6611', '6611108', 'Fulbari', '101', '1', 'Conductor snap', '29/01/2025 08:00:00'),
    row('6610', '6610000', 'Malda Regional Office', '102', '2', 'No power', '01/02/2025 09:00:00')
  ]);
  const day2a = docket.csv([
    row('6611', '6611108', 'Fulbari', '201', '3', 'Supply', '02/02/2025 09:00:00'),
    row('6611', '6611108', 'Fulbari', '202', '4', 'Supply', '02/02/2025 09:30:00'),
    row('6610', '6610000', 'Malda Regional Office', '203', '5', 'Supply', '02/02/2025 10:00:00')
  ]);
  const day2b = docket.csv([
    row('6610', '6610000', 'Malda Regional Office', '204', '6', 'Supply', '02/02/2025 10:00:00')
  ]);
  const day3 = docket.csv([
    row('6611', '6611108', 'Fulbari', '301', '7', 'Flashing/Glowing', '01/02/2025 00:00:00')
  ]);
  // Write days out of order; Feb 2 is recorded twice so only its latest upload stays.
  snaps.recordSnapshot('malda', 'docket', '2025-02-03', day3);
  const first = snaps.recordSnapshot('malda', 'docket', '2025-02-01', day1);
  assert.strictEqual(first.overwritten, false);
  const second = snaps.recordSnapshot('malda', 'docket', '2025-02-02', day2a);
  assert.strictEqual(second.overwritten, false);
  const third = snaps.recordSnapshot('malda', 'docket', '2025-02-02', day2b);
  assert.strictEqual(third.overwritten, true);
  const dir = path.join(fixtureDir, 'zones', 'malda', 'trends', 'docket');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), [
    '2025-02-01.json', '2025-02-02.json', '2025-02-03.json'
  ]);
  const latest = JSON.parse(fs.readFileSync(path.join(dir, '2025-02-02.json'), 'utf8'));
  assert.strictEqual(latest.working.total, 1, 'same-day publish overwrites the snapshot');
  const bulkOffice = latest.working.offices.find((o) => o.ccc === '6610000');
  assert.ok(bulkOffice, 'Regional Office bulk code is stored in the daily snapshot');
  assert.deepStrictEqual(Object.keys(bulkOffice).sort(),
    ['ccc', 'crit', 'division', 'region', 'sla48', 'supp', 'tech', 'total']);
  const trend = snaps.readZoneTrend('malda', 'docket');
  assert.deepStrictEqual(trend.days, ['2025-02-01', '2025-02-02', '2025-02-03']);
  assert.deepStrictEqual(trend.zone.total, [2, 1, 1]);
  assert.deepStrictEqual(trend.zone.tech, [2, 0, 1]);
  assert.deepStrictEqual(trend.zone.crit, [1, 0, 1]);
  assert.deepStrictEqual(trend.zone.sla48, [1, 0, 1]);
  assert.deepStrictEqual(trend.zone.over30, [1, 0, 1]);
  assert.deepStrictEqual(trend.region.Malda.total, [2, 1, 1]);
  assert.deepStrictEqual(trend.division['Malda'].total, [1, null, 1]);
  assert.deepStrictEqual(trend.division['Malda Regional Bulk'].total, [1, 1, null]);
  assert.strictEqual(trend.ccc['Malda Regional Office (Bulk)'].code, '6610000');
  assert.deepStrictEqual(trend.ccc['Malda Regional Office (Bulk)'].total, [1, 1, null]);
  assert.deepStrictEqual(trend.ccc['Fulbari'].total, [1, null, 1]);
}

async function main() {
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mzo-fixture-'));
  if (fs.existsSync(USERS_FILE)) fs.unlinkSync(USERS_FILE);
  snapshotFlow(fixtureDir);
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'vm', 'stock_allotment_vm.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      STOCK_ALLOTMENT_VM_SHARED_SECRET: SECRET,
      MZO_ACTIVITY_LOGS_FILE: USERS_FILE + ".ndjson",
      MZO_ZONES_DATA_DIR: path.join(fixtureDir, 'zones'),
      MZO_PORTAL_USERS_FILE: USERS_FILE
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await waitFor(child, /listening/i);

    let res = await request(port, 'GET', '/api/login-vm/users');
    assert.strictEqual(res.status, 401);

    res = await request(port, 'GET', '/api/zones-vm/trends/docket?zone=malda', {
      headers: { 'X-MZO-VM-SECRET': SECRET }
    });
    assert.strictEqual(res.status, 200);
    const vmDocketTrend = JSON.parse(res.body);
    assert.deepStrictEqual(vmDocketTrend.days, ['2025-02-01', '2025-02-02', '2025-02-03']);
    assert.ok(vmDocketTrend.metrics.includes('tech') && vmDocketTrend.metrics.includes('crit') && vmDocketTrend.metrics.includes('sla48'));

    res = await request(port, 'POST', '/api/login-vm/import', {
      headers: { 'X-MZO-VM-SECRET': SECRET },
      body: {
        users: [
          { username: 'clerk', pin: '1234', name: 'Clerk', role: 'user', dtr_autho: 'MAL' },
          { username: 'boss', pin: '9999', name: 'Boss', role: 'admin' },
          { username: 'no-pin', pin: '', name: 'No PIN', role: 'user' },
          { username: 'legacy-format', pin: '$2b$unsupported-test-hash', name: 'Legacy Format', role: 'user' }
        ]
      }
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(JSON.parse(res.body).count, 4);

    res = await request(port, 'GET', '/api/login-vm/users', {
      headers: { 'X-MZO-VM-SECRET': SECRET }
    });
    assert.strictEqual(res.status, 200);
    const listed = JSON.parse(res.body);
    assert.strictEqual(listed.count, 4);

    process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(24).toString('hex');
    process.env.LOGIN_USE_VM = '1';
    delete process.env.LOGS_VM_URL;
    delete process.env.LOGS_VM_SECRET;
    process.env.LOGIN_VM_URL = 'http://127.0.0.1:' + port;
    process.env.LOGIN_VM_SECRET = SECRET;
    process.env.STOCK_ALLOTMENT_VM_URL = 'http://127.0.0.1:' + port;
    process.env.STOCK_ALLOTMENT_VM_SECRET = SECRET;
    process.env.MZO_TEST = '1';

    const app = require('../server.js');
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });

    try {
      const appPort = server.address().port;
      res = await request(appPort, 'POST', '/api/login', { body: { username: 'clerk', pin: '0000' } });
      assert.strictEqual(res.status, 401);
      assert.strictEqual(
        JSON.parse(res.body).message,
        'User ID or PIN was not accepted. Ask an admin to reset your PIN if needed.'
      );

      res = await request(appPort, 'POST', '/api/login', { body: { username: 'clerk', pin: '1234' } });
      assert.strictEqual(res.status, 200);
      const ok = JSON.parse(res.body);
      assert.strictEqual(ok.status, 'success');
      assert.strictEqual(ok.profile.Username, 'clerk');
      assert.strictEqual(ok.profile.PIN, undefined);
      assert.ok(String(res.headers['set-cookie'] || '').indexOf('mzo_session=') !== -1);

      const denied = await request(appPort, 'GET', '/api/admin/users', {
        headers: { Accept: 'application/json', Cookie: res.headers['set-cookie'][0].split(';')[0] }
      });
      assert.strictEqual(denied.status, 403);
      assert.ok(!denied.body.includes('pinHealth'));
      const usersAfterLogin = await request(port, 'GET', '/api/login-vm/users', {
        headers: { 'X-MZO-VM-SECRET': SECRET }
      });
      assert.strictEqual(usersAfterLogin.status, 200);
      const savedUsers = JSON.parse(usersAfterLogin.body).users;
      const savedClerk = savedUsers.find((user) => user.username === 'clerk');
      assert.ok(savedClerk && String(savedClerk.pin).startsWith('scrypt$'), 'successful legacy PIN login upgrades the VM record');

      const adminPayload = Buffer.from(JSON.stringify({
        profile: { Username: 'boss', Name: 'Boss', role: 'admin' },
        expiry: Date.now() + 60_000
      })).toString('base64');
      const adminSignature = crypto.createHmac('sha256', process.env.JWT_SECRET).update(adminPayload).digest('base64');
      const adminUsersResponse = await request(appPort, 'GET', '/api/admin/users', {
        headers: { Cookie: `mzo_session=${adminPayload}.${adminSignature}` }
      });
      assert.strictEqual(adminUsersResponse.status, 200);
      const adminUsersData = JSON.parse(adminUsersResponse.body);
      assert.deepStrictEqual(adminUsersData.pinHealth, {
        hashed: 1, legacy_plaintext: 1, blank: 1, unrecognized: 1
      });
      assert.ok(adminUsersData.users.every((user) => !Object.prototype.hasOwnProperty.call(user, 'PIN')));
      assert.strictEqual(adminUsersData.users.find((user) => user.Username === 'no-pin').pin_status, 'blank');
      assert.strictEqual(adminUsersData.users.find((user) => user.Username === 'legacy-format').pin_status, 'unrecognized');

      const admin = { Cookie: 'mzo_session=' + adminPayload + '.' + adminSignature };
      await googleFlow(appPort, admin, fixtureDir);
      const trendRes = await request(appPort, 'GET', '/api/trend/docket', { headers: admin });
      assert.strictEqual(trendRes.status, 200);
      const apiDocketTrend = JSON.parse(trendRes.body);
      assert.deepStrictEqual(apiDocketTrend.days.slice(-3), ['2025-02-01', '2025-02-02', '2025-02-03']);
      assert.strictEqual(apiDocketTrend.dataset, 'docket');
      assert.strictEqual(apiDocketTrend.canDelete, true);
      const oldPayload = Buffer.from(JSON.stringify({
        profile: { Username: 'retired-fixture', role: 'user' }, expiry: Date.now() + 60000
      })).toString('base64');
      const oldSig = crypto.createHmac('sha256', process.env.JWT_SECRET).update(oldPayload).digest('base64');
      const removed = await request(appPort, 'GET', '/api/session-check', {
        headers: { Cookie: 'mzo_session=' + oldPayload + '.' + oldSig }
      });
      assert.strictEqual(removed.status, 401, 'removed VM account must not refresh its signed profile');
      const stalePayload = Buffer.from(JSON.stringify({
        profile: { Username: 'clerk', role: 'admin' }, expiry: Date.now() + 60000
      })).toString('base64');
      const staleSig = crypto.createHmac('sha256', process.env.JWT_SECRET).update(stalePayload).digest('base64');
      const staleAdmin = await request(appPort, 'GET', '/api/admin/users', {
        headers: { Cookie: 'mzo_session=' + stalePayload + '.' + staleSig }
      });
      assert.strictEqual(staleAdmin.status, 403);
      assert.ok(!staleAdmin.body.includes('pinHealth'));
      const realFetch = global.fetch;
      const attempts = [];
      try {
        global.fetch = async (url, opts) => {
          attempts.push([new URL(url).pathname, opts.method]);
          return new Response(JSON.stringify({ users: [] }));
        };
        for (const secret of ['short', SECRET]) {
          process.env.LOGIN_VM_SECRET = secret;
          if (secret === 'short') {
            for (const route of ['/api/admin/logs', '/api/me/visits']) {
              assert.strictEqual((await request(appPort, 'GET', route, { headers: admin })).status, 503);
            }
          }
          const cases = [
            ['/api/login', { username: 'clerk', pin: '1234' }],
            ['/api/admin/sync', {}], ['/api/admin/users', null],
            ['/api/admin/users/create', { Username: 'sample', PIN: '9999' }],
            ['/api/admin/users/update', { Username: 'sample' }],
            ['/api/admin/users/delete', { Username: 'sample' }]
          ];
          for (const [route, body] of cases) {
            const result = await request(appPort, body ? 'POST' : 'GET', route, { headers: admin, body });
            assert.strictEqual(result.status, 503, route);
          }
          assert.deepStrictEqual(attempts, secret === 'short' ? [] : cases.map(() => ['/api/login-vm/users', 'GET']));
        }
      } finally { global.fetch = realFetch; }
      process.env.LOGIN_VM_URL = 'http://127.0.0.1:1';
      process.env.STOCK_ALLOTMENT_VM_URL = 'http://127.0.0.1:1';
      res = await request(appPort, 'POST', '/api/login', { body: { username: 'clerk', pin: '1234' } });
      assert.strictEqual(res.status, 503, 'unavailable VM must not fall back to Supabase or stale users');
      assert.strictEqual(JSON.parse(res.body).message, 'Login user list is unavailable. Try again later.');

      res = await request(appPort, 'GET', '/login.html');
      assert.strictEqual(res.status, 200);
      assert.ok(res.body.indexOf("fetch('/api/login'") !== -1);
    } finally {
      server.close();
    }

    console.log('login VM tests passed');
  } finally {
    child.kill();
    fs.rmSync(fixtureDir, { recursive: true, force: true });
    try { fs.unlinkSync(USERS_FILE + '.google-client'); } catch (_) {}
    try { fs.unlinkSync(USERS_FILE + '.google-requests'); } catch (_) {}
    try { fs.unlinkSync(USERS_FILE + ".ndjson"); } catch (_) {}
    try { fs.unlinkSync(USERS_FILE); } catch (_) {}
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
