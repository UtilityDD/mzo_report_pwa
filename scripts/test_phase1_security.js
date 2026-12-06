'use strict';

/**
 * Checks the phase-1 auth behaviour with fake users. No live portal rows.
 */

const crypto = require('crypto');
const assert = require('assert');
const http = require('http');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(24).toString('hex');
process.env.MZO_TEST = '1';
const TEST_SECRET = process.env.JWT_SECRET;

const USERS = [
    {
        Username: 'clerk',
        PIN: '1234',
        Name: 'Clerk',
        role: 'user',
        'dtr-autho': 'MAL',
        'nsc-autho': '6611101',
        password: 'hidden-password'
    },
    {
        Username: 'boss',
        PIN: '9999',
        Name: 'Boss',
        role: 'admin',
        'dtr-autho': 'ALL'
    }
];

global.__mzoTestUsers = async function () {
    return USERS;
};

const app = require('../server.js');

function sign(profile) {
    const payload = { profile: profile, expiry: Date.now() + 60 * 60 * 1000 };
    const payloadStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    const signature = crypto.createHmac('sha256', TEST_SECRET).update(payloadStr).digest('base64');
    return payloadStr + '.' + signature;
}

function request(server, method, urlPath, options) {
    const opts = options || {};
    return new Promise((resolve, reject) => {
        const payload = opts.body ? JSON.stringify(opts.body) : null;
        const headers = {};
        if (opts.cookie) headers.Cookie = 'mzo_session=' + opts.cookie;
        if (payload) {
            headers['Content-Type'] = 'application/json';
            headers['Content-Length'] = Buffer.byteLength(payload);
        }
        const req = http.request({
            hostname: '127.0.0.1',
            port: server.address().port,
            path: urlPath,
            method: method,
            headers: headers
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

async function main() {
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    try {
        const clerk = sign({ Username: 'clerk', Name: 'Clerk', role: 'user' });
        const boss = sign({ Username: 'boss', Name: 'Boss', role: 'admin' });

        let res = await request(server, 'GET', '/api/executive/briefing');
        assert.strictEqual(res.status, 401);

        res = await request(server, 'GET', '/api/users-csv');
        assert.strictEqual(res.status, 401);

        res = await request(server, 'GET', '/api/users-csv', { cookie: clerk });
        assert.strictEqual(res.status, 200);
        const header = res.body.split('\n')[0];
        assert.ok(!/(^|,)PIN(,|$)/.test(header), 'non-admin CSV must not have a PIN column');
        assert.ok(!/(^|,)password(,|$)/.test(header), 'non-admin CSV must not have a password column');
        assert.ok(!res.body.includes('1234'));
        assert.ok(!res.body.includes('hidden-password'));
        assert.ok(res.body.includes('dtr-autho'));
        assert.ok(res.body.includes('6611101'));

        res = await request(server, 'GET', '/api/users-csv', { cookie: boss });
        assert.strictEqual(res.status, 200);
        assert.ok(res.body.split('\n')[0].split(',').indexOf('PIN') !== -1);
        assert.ok(res.body.includes('1234'));
        assert.ok(res.body.includes('9999'));

        res = await request(server, 'POST', '/api/auth/pin-grant', { body: { pin: '1234' } });
        assert.strictEqual(res.status, 401);

        res = await request(server, 'POST', '/api/auth/pin-grant', { cookie: clerk, body: { pin: '1234' } });
        assert.strictEqual(res.status, 200);
        const granted = JSON.parse(res.body);
        assert.strictEqual(granted.status, 'success');
        assert.strictEqual(granted.user['dtr-autho'], 'MAL');
        assert.strictEqual(granted.user['nsc-autho'], '6611101');
        assert.strictEqual(granted.user.PIN, undefined);
        assert.strictEqual(granted.user.password, undefined);
        assert.ok(!JSON.stringify(granted).includes('1234'));

        res = await request(server, 'POST', '/api/auth/pin-grant', { cookie: clerk, body: { pin: '0000' } });
        assert.strictEqual(res.status, 401);

        res = await request(server, 'GET', '/login.html');
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
        assert.strictEqual(res.headers['referrer-policy'], 'strict-origin-when-cross-origin');
        assert.strictEqual(res.headers['x-frame-options'], 'SAMEORIGIN');
        assert.ok(String(res.headers['content-security-policy'] || '').indexOf("frame-ancestors 'self'") !== -1);

        res = await request(server, 'GET', '/index.html');
        assert.strictEqual(res.status, 302);
        assert.ok(String(res.headers.location || '').indexOf('/login.html') !== -1);

        process.env.MZO_HTML_AUTH_GATE = '0';
        res = await request(server, 'GET', '/index.html');
        assert.strictEqual(res.status, 200);
        delete process.env.MZO_HTML_AUTH_GATE;

        process.env.VERCEL = '1';
        res = await request(server, 'GET', '/index.html');
        assert.strictEqual(res.status, 200);
        delete process.env.VERCEL;

        process.env.VERCEL = '1';
        process.env.MZO_HTML_AUTH_GATE = '1';
        res = await request(server, 'GET', '/index.html');
        assert.strictEqual(res.status, 302);
        delete process.env.MZO_HTML_AUTH_GATE;
        delete process.env.VERCEL;

        process.env.MZO_HTML_AUTH_GATE = '0';
        res = await request(server, 'GET', '/api/executive/briefing');
        assert.strictEqual(res.status, 401);
        delete process.env.MZO_HTML_AUTH_GATE;

        for (let i = 0; i < 8; i++) {
            res = await request(server, 'POST', '/api/auth/pin-grant', {
                cookie: boss,
                body: { pin: 'bad-' + i }
            });
            assert.strictEqual(res.status, 401);
        }
        res = await request(server, 'POST', '/api/auth/pin-grant', {
            cookie: boss,
            body: { pin: 'bad-over' }
        });
        assert.strictEqual(res.status, 429);

        console.log('phase1 security tests passed');
    } finally {
        server.close();
    }
}

main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
