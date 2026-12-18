'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const createPilot = require('./google_signin_pilot');

async function main() {
    const client = 'fixture.apps.googleusercontent.com';
    const owner = 'owner@example.test';
    const applicant = 'applicant@example.test';
    let claims;
    const app = createPilot(client, owner, {
        async verifyIdToken({ audience, idToken }) {
            assert.equal(audience, client);
            if (idToken !== 'fixture') throw new Error('Invalid fixture');
            return { getPayload: () => claims };
        }
    }, { invited: applicant });
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    function call(path, cookie, body, expected = 200) {
        return new Promise((resolve, reject) => {
            const request = http.request({
                hostname: '127.0.0.1', port: server.address().port, path, method: body ? 'POST' : 'GET',
                headers: { host: 'localhost:3987', origin: 'http://localhost:3987',
                    cookie: cookie || '', 'content-type': 'application/json' }
            }, response => {
                let data = '';
                response.on('data', part => { data += part; });
                response.on('end', () => {
                    try {
                        assert.equal(response.statusCode, expected, path);
                        const cookies = response.headers['set-cookie'] || [];
                        const key = cookies.find(item => /^mzo_(access_)?pilot=[^;]/.test(item));
                        resolve([key?.split(';')[0], expected === 200 ? JSON.parse(data) : null]);
                    } catch (err) { reject(err); }
                });
            });
            request.on('error', reject);
            request.end(body ? JSON.stringify(body) : undefined);
        });
    }
    async function login(email, expected = 200) {
        const [challenge, { nonce }] = await call('/challenge');
        claims = { sub: email, email, email_verified: true, hd: 'example.test', nonce };
        const [session] = await call('/verify', challenge, { credential: 'fixture' }, expected);
        await call('/verify', challenge, { credential: 'fixture' }, 409);
        return session;
    }
    try {
        for (const override of [{ nonce: 'different' }, { email_verified: false }, { sub: '' }]) {
            const [cookie, { nonce }] = await call('/challenge');
            claims = { nonce, sub: applicant, email: applicant, hd: 'example.test', email_verified: true, ...override };
            await call('/verify', cookie, { credential: 'fixture' }, 403);
        }
        const admin = await login(owner);
        const user = await login(applicant);
        await login('unknown@example.test', 403);
        await call('/access/review', user, {}, 403);
        await call('/access/demo', user, {}, 403);
        const [, start] = await call('/access', user);
        assert(!start.admin && !start.accounts && !start.audit);
        const record = { name: 'Sample Applicant', designation: 'Engineer', office: start.offices.at(-1).id,
            email: owner, role: 'Admin', rights: ['stock'] };
        await call('/access/request', user, { ...record, office: 'invalid' }, 400);
        const [, pending] = await call('/access/request', user, record);
        assert(!pending.account && !pending.request.role && pending.request.email === applicant);
        await call('/access/request', user, record, 409);
        const first = { id: pending.request.id, version: pending.request.version };
        await call('/access/review', admin, { ...first, action: 'correction', note: 'Confirm designation' });
        const [, corrected] = await call('/access/request', user, { ...record, version: 2 });
        await call('/access/review', admin, { ...first, action: 'rejected', note: 'Stale decision' }, 409);
        const decision = { ...first, ...record, version: corrected.request.version, office: start.offices[0].id,
            account: 'sample-01', role: 'User', action: 'approved' };
        await call('/access/review', admin, { ...decision, rights: ['unknown'] }, 400);
        await call('/access/review', admin, decision);
        await call('/access/review', admin, decision, 409);
        const [, approved] = await call('/access', await login(applicant));
        assert(!approved.admin && !approved.account.pinEnabled);
        assert.equal(approved.account.office, decision.office);
        assert.equal(approved.account.history.length, 1);
        await call('/access/demo', admin, {});
        const [, demo] = await call('/access/request', admin, record);
        await call('/access/review', admin, { id: demo.request.id, version: 1, action: 'rejected', note: 'Test rejection' });
        await call('/access/request', admin, record, 409);
        await call('/access/demo', admin, {});
        const [, another] = await call('/access/request', admin, record);
        const next = { ...decision, id: another.request.id, version: another.request.version };
        await call('/access/review', admin, next, 409);
        const [, created] = await call('/access/review', admin, { ...next, account: 'new' });
        assert.equal(created.account.history.length, 0);
        assert.equal(created.account.pinEnabled, false);
        assert.deepEqual(created.account.rights, decision.rights);
        assert.notEqual(created.account.id, approved.account.id);
        await call('/access/logout', admin, {});
        await call('/access', admin, null, 401);
        const now = Date.now;
        try {
            Date.now = () => now() + 31 * 60 * 1000;
            await call('/access', user, null, 401);
        } finally { Date.now = now; }
        console.log('Google pilot approval tests passed');
    } finally { server.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
