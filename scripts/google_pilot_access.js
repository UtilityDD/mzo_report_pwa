'use strict';

const fs = require('node:fs');
const { randomUUID, randomBytes } = require('node:crypto');
const { zones } = require('../config/zones.json');
const uploads = { nsc: 'NSC', stock: 'Stock', defective: 'Defective meter', unbilled: 'Unbilled' };
const offices = [];
for (const [zoneId, zone] of Object.entries(zones)) {
    function add(level, label, ...path) {
        offices.push({ id: JSON.stringify([zoneId, ...path]), zoneId, level, label });
    }
    add('Zone', zone.name);
    for (const [region, r] of Object.entries(zone.regions)) {
        add('Region', [region, zone.name].join(' / '), region);
        for (const [division, d] of Object.entries(r.divisions)) {
            add('Division', [division, region, zone.name].join(' / '), region, division);
            for (const c of d.cccs) {
                add('CCC', [c.name, division, region, zone.name].join(' / '), region, division, c.name);
            }
        }
    }
}

function requireValue(valid, message, status = 400) {
    if (!valid) throw Object.assign(new Error(message), { status });
}
function field(value, label, max = 90) {
    requireValue(typeof value === 'string' && value.trim() && value.length <= max && !/[\x00-\x1f]/.test(value),
        'Enter a valid ' + label + '.');
    return value.trim();
}
function profile(data) {
    requireValue(offices.some(o => o.id === data.office), 'Select an office.');
    return { name: field(data.name, 'full name'), designation: field(data.designation, 'designation'), office: data.office };
}

module.exports = function pilotAccess(app, email, options) {
    const owner = email.trim().toLowerCase();
    const invited = new Set((options.invited || '').toLowerCase().split(',').map(v => v.trim()).filter(Boolean));
    const sessions = new Map();
    const file = options.file;
    const seed = { id: 'sample-01', name: 'Sample officer', role: 'User', rights: ['nsc'],
        office: offices.find(o => o.level === 'CCC').id, pinEnabled: true, history: ['Sample sign-in'] };
    let store = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) :
        { requests: [], accounts: [seed], audit: [] };

    function save(next) {
        if (file) {
            fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
            fs.renameSync(file + '.tmp', file);
        }
        store = next;
    }
    const sessionKey = req => /(?:^|;\s*)mzo_access_pilot=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
    const lifetime = 30 * 60 * 1000;
    function signIn(req, res, user) {
        const address = user.email.trim().toLowerCase();
        if (address !== owner && !invited.has(address)) return res.sendStatus(403);
        const sub = 'google:' + user.sub;
        if (store.requests.some(r => (r.email === address || r.sub === sub) &&
            (r.email !== address || r.sub !== sub))) return res.sendStatus(403);
        for (const [id, session] of sessions) if (session.expires <= Date.now()) sessions.delete(id);
        sessions.delete(sessionKey(req));
        const key = randomBytes(32).toString('base64url');
        sessions.set(key, { sub, email: address, admin: address === owner, expires: Date.now() + lifetime });
        res.cookie('mzo_access_pilot', key, { httpOnly: true, sameSite: 'strict', maxAge: lifetime });
        return res.json({ verified: true, email: address });
    }

    app.use('/access', require('express').json({ limit: '8kb' }), (req, res, next) => {
        const key = sessionKey(req);
        const session = sessions.get(key);
        if (!session || session.expires <= Date.now()) {
            if (req.method === 'GET' && req.path === '/' && req.get('X-Pilot-View') === 'initial') return res.json(null);
            return res.sendStatus(401);
        }
        if (req.method !== 'GET' && (req.headers.origin !== 'http://localhost:3987' || !req.is('application/json'))) {
            return res.sendStatus(403);
        }
        req.pilot = session;
        next();
    });
    app.post('/access/logout', (req, res) => {
        sessions.delete(sessionKey(req));
        res.clearCookie('mzo_access_pilot');
        res.json({ signedOut: true });
    });
    function applicant(req) {
        if (!req.pilot.admin) return req.pilot;
        requireValue(req.pilot.demo, 'Start a sample application first.');
        return req.pilot.demo;
    }
    function view(req, res) {
        const s = req.pilot;
        const person = s.admin ? s.demo : s;
        const request = store.requests.find(r => r.sub === person?.sub);
        const result = { email: s.email, admin: s.admin, offices, uploads, applicant: person?.email,
            request, account: store.accounts.find(a => a.sub === person?.sub) };
        if (s.admin) {
            result.requests = store.requests;
            result.accounts = store.accounts.filter(a => !a.sub);
            result.audit = store.audit;
        }
        res.json(result);
    }
    app.get('/access', view);
    app.post('/access/demo', (req, res) => {
        requireValue(req.pilot.admin, 'Administrator required.', 403);
        const id = randomUUID();
        const prior = store.requests.find(r => r.id === req.body.id && r.sub.startsWith('demo:'));
        requireValue(!req.body.id || prior, 'Sample not found.', 404);
        req.pilot.demo = prior ? { sub: prior.sub, email: prior.email } :
            { sub: 'demo:' + id, email: 'applicant-' + id.slice(0, 6) + '@example.invalid' };
        view(req, res);
    });
    app.post('/access/request', (req, res) => {
        const person = applicant(req);
        const next = structuredClone(store);
        let r = next.requests.find(row => row.sub === person.sub);
        requireValue(!r || (r.status === 'correction' && req.body.version === r.version),
            'This request has already been processed. Refresh to see its status.', 409);
        if (!r) {
            requireValue(!next.requests.some(row => row.email === person.email), 'This email is already registered.', 409);
            r = { id: randomUUID(), sub: person.sub, email: person.email, version: 0 };
            next.requests.push(r);
        }
        Object.assign(r, { ...profile(req.body), status: 'pending', note: '', version: r.version + 1,
            submitted: new Date().toISOString() });
        next.audit.push({ id: r.id, at: r.submitted, action: 'submitted', actor: r.email });
        save(next);
        view(req, res);
    });
    app.post('/access/review', (req, res) => {
        requireValue(req.pilot.admin, 'Administrator required.', 403);
        const data = req.body;
        const next = structuredClone(store);
        const r = next.requests.find(row => row.id === data.id);
        requireValue(r && r.status === 'pending' && r.version === data.version,
            'The request changed. Refresh before reviewing it.', 409);
        requireValue(['approved', 'rejected', 'correction'].includes(data.action), 'Choose a review action.');
        if (data.action === 'approved') {
            const existing = next.accounts.find(a => a.id === data.account);
            requireValue(data.account === 'new' || (existing && !existing.sub), 'Select an available account.', 409);
            requireValue(['User', 'Admin'].includes(data.role) && Array.isArray(data.rights) &&
                data.rights.every(key => Object.hasOwn(uploads, key)), 'Check role and permissions.');
            const account = existing || { id: randomUUID(), history: [] };
            if (!existing) next.accounts.push(account);
            Object.assign(account, profile(data), { role: data.role, rights: [...new Set(data.rights)],
                email: r.email, sub: r.sub, pinEnabled: false });
            r.account = account.id;
            r.approved = { ...profile(data), role: account.role, rights: account.rights };
            r.linked = !!existing;
        } else r.note = field(data.note, 'review note', 250);
        r.status = data.action;
        r.version++;
        next.audit.push({ id: r.id, at: new Date().toISOString(), action: r.status, actor: req.pilot.email });
        save(next);
        view(req, res);
    });
    app.use('/access', (err, req, res, next) => {
        if (err.status && err.status < 500) return res.status(err.status).json({ error: err.type ? 'Invalid request.' : err.message });
        res.status(500).json({ error: 'Could not save the pilot record. Try again.' });
    });
    return signIn;
};
