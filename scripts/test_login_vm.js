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

async function main() {
  if (fs.existsSync(USERS_FILE)) fs.unlinkSync(USERS_FILE);
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'vm', 'stock_allotment_vm.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      STOCK_ALLOTMENT_VM_SHARED_SECRET: SECRET,
      MZO_PORTAL_USERS_FILE: USERS_FILE
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await waitFor(child, /listening/i);

    let res = await request(port, 'GET', '/api/login-vm/users');
    assert.strictEqual(res.status, 401);

    res = await request(port, 'POST', '/api/login-vm/import', {
      headers: { 'X-MZO-VM-SECRET': SECRET },
      body: {
        users: [
          { username: 'clerk', pin: '1234', name: 'Clerk', role: 'user', dtr_autho: 'MAL' },
          { username: 'boss', pin: '9999', name: 'Boss', role: 'admin' }
        ]
      }
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(JSON.parse(res.body).count, 2);

    res = await request(port, 'GET', '/api/login-vm/users', {
      headers: { 'X-MZO-VM-SECRET': SECRET }
    });
    assert.strictEqual(res.status, 200);
    const listed = JSON.parse(res.body);
    assert.strictEqual(listed.count, 2);

    process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(24).toString('hex');
    process.env.LOGIN_USE_VM = '1';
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
      assert.strictEqual(JSON.parse(res.body).message, 'Invalid Username or PIN.');

      res = await request(appPort, 'POST', '/api/login', { body: { username: 'clerk', pin: '1234' } });
      assert.strictEqual(res.status, 200);
      const ok = JSON.parse(res.body);
      assert.strictEqual(ok.status, 'success');
      assert.strictEqual(ok.profile.Username, 'clerk');
      assert.strictEqual(ok.profile.PIN, undefined);
      assert.ok(String(res.headers['set-cookie'] || '').indexOf('mzo_session=') !== -1);

      res = await request(appPort, 'GET', '/login.html');
      assert.strictEqual(res.status, 200);
      assert.ok(res.body.indexOf("fetch('/api/login'") !== -1);
    } finally {
      server.close();
    }

    console.log('login VM tests passed');
  } finally {
    child.kill();
    try { fs.unlinkSync(USERS_FILE); } catch (_) {}
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
