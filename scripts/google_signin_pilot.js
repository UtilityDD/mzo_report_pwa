'use strict';

// Isolated from portal middleware, report routes and production accounts.
const express = require('express');
const { randomBytes } = require('node:crypto');
const { OAuth2Client } = require('google-auth-library');
const origin = 'http://localhost:3987';

function createPilot(clientId, email, google = new OAuth2Client(), options = {}) {
    if (!/^[a-z0-9-]+\.apps\.googleusercontent\.com$/.test(clientId || '') || !email?.trim()) {
        throw new Error('Set MZO_PILOT_CLIENT_ID and MZO_PILOT_EMAIL in .env.google-pilot');
    }
    const app = express();
    const challenges = new Map();
    const random = () => randomBytes(32).toString('base64url');
    app.disable('x-powered-by');
    app.use((req, res, next) => {
        if (req.headers.host !== 'localhost:3987') return res.sendStatus(403);
        res.set({
            'Cache-Control': 'no-store',
            'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
            'Referrer-Policy': 'no-referrer-when-downgrade',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; script-src 'self' https://accounts.google.com/gsi/client; style-src 'unsafe-inline' https://accounts.google.com/gsi/style; frame-src https://accounts.google.com/gsi/; connect-src 'self' https://accounts.google.com/gsi/; img-src data: https://*.googleusercontent.com; frame-ancestors 'none'; base-uri 'none'"
        });
        next();
    });
    app.get('/', (req, res) => res.sendFile(__dirname + '/google_signin_pilot.htm'));
    app.get('/pilot.js', (req, res) => res.sendFile(__dirname + '/google_signin_client.js'));
    app.get('/challenge', (req, res) => {
        for (const [key, item] of challenges) if (item.expires <= Date.now()) challenges.delete(key);
        if (challenges.size >= 100) return res.sendStatus(429);
        const id = random(), nonce = random();
        challenges.set(id, { nonce, expires: Date.now() + 300000 });
        res.cookie('mzo_pilot', id, { httpOnly: true, sameSite: 'strict', path: '/verify', maxAge: 300000 });
        res.json({ clientId, nonce });
    });
    const signIn = require('./google_pilot_access')(app, email, options);
    app.post('/verify', express.json({ limit: '12kb' }), async (req, res) => {
        if (req.headers.origin !== origin || !req.is('application/json')) return res.sendStatus(403);
        const id = /(?:^|;\s*)mzo_pilot=([\w-]+)(?:;|$)/.exec(req.headers.cookie || '')?.[1];
        const challenge = challenges.get(id);
        challenges.delete(id);
        res.clearCookie('mzo_pilot', { path: '/verify' });
        if (!challenge || challenge.expires <= Date.now()) return res.sendStatus(409);
        const idToken = req.body?.credential;
        if (typeof idToken !== 'string' || !idToken) return res.sendStatus(400);
        try {
            const ticket = await google.verifyIdToken({ idToken, audience: clientId });
            const user = ticket.getPayload();
            if (!user?.sub || user.nonce !== challenge.nonce || user.email_verified !== true ||
                !user.email || (!/@gmail\.com$/i.test(user.email) && !user.hd)) return res.sendStatus(403);
            return signIn(req, res, user);
        } catch {
            return res.sendStatus(401);
        }
    });
    app.use((err, req, res, next) => res.sendStatus(400));
    return app;
}

if (require.main === module) {
    const app = createPilot(process.env.MZO_PILOT_CLIENT_ID, process.env.MZO_PILOT_EMAIL, undefined, {
        invited: process.env.MZO_PILOT_APPLICANTS,
        file: require('node:path').join(__dirname, '..', '.env.google-pilot-records.json')
    });
    app.listen(3987, '127.0.0.1', () => console.log('Google sign-in pilot ready at ' + origin));
}
module.exports = createPilot;
