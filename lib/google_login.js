'use strict';

const crypto = require('node:crypto');
const { OAuth2Client } = require('google-auth-library');
const google = new OAuth2Client();
const liveOrigin = 'https://mzo-reports.vercel.app';
const nonce = secret => crypto.createHash('sha256').update(secret).digest('base64url');

function originFor(req) {
    const host = req.get('host');
    if (host === new URL(liveOrigin).host) return liveOrigin;
    if (!process.env.VERCEL && /^(localhost|127\.0\.0\.1):\d+$/.test(host) &&
        ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return 'http://' + host;
    return '';
}

module.exports = function install(app, { vmEnabled, vmRequest, toProfile, signIn, requireAdmin, logActivity }) {
    const call = body => vmRequest('/api/login-vm/google', { method: 'POST', body });
    const enabled = req => vmEnabled() && !!process.env.JWT_SECRET && !!originFor(req) &&
        process.env.GOOGLE_LOGIN_ENABLED !== '0' &&
        (originFor(req) === liveOrigin || process.env.GOOGLE_LOGIN_ENABLED === '1');
    const allowed = req => enabled(req) && req.is('application/json') && req.get('origin') === originFor(req);
    const fail = (res, code = 503) => res.status(code).json({ status: 'error',
        message: code === 503 ? 'Google sign-in is unavailable. Try again later or use your PIN.' :
            'Google sign-in could not be verified. Please try again.' });
    const cookie = req => ({ httpOnly: true, secure: originFor(req) === liveOrigin, sameSite: 'strict', path: '/api/login/google' });
    const formCookie = req => ({ ...cookie(req), path: '/api/login/google/register' });

    app.get('/api/login/google', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!enabled(req)) return res.json({ enabled: false });
        try {
            const { secret, clientId, state } = await call({ action: 'challenge' });
            if (state === 'disabled') return res.json({ enabled: false });
            if (!secret) return fail(res);
            res.cookie('mzo_google', secret, { ...cookie(req), maxAge: 300000 });
            res.json({ enabled: true, clientId, nonce: nonce(secret) });
        } catch { return fail(res); }
    });

    app.post('/api/login/google', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!allowed(req)) return fail(res, 403);
        const secret = /(?:^|;\s*)mzo_google=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
        res.clearCookie('mzo_google', cookie(req));
        res.clearCookie('mzo_application', formCookie(req));
        const token = req.body?.credential;
        if (!secret || typeof token !== 'string' || !token || token.length > 12000) return fail(res, 400);
        let clientId;
        try {
            ({ clientId } = await call({ action: 'config' }));
            if (!clientId) return fail(res);
        } catch { return fail(res); }
        let claims;
        try {
            const ticket = await google.verifyIdToken({ audience: clientId, idToken: token });
            claims = ticket.getPayload();
        } catch { return fail(res, 401); }
        if (!claims?.sub || claims.nonce !== nonce(secret) || claims.email_verified !== true ||
            !claims.email || (!/@gmail\.com$/i.test(claims.email) && !claims.hd)) return fail(res, 403);
        try {
            const result = await call({ action: 'signin', secret, clientId, sub: claims.sub, email: claims.email.trim().toLowerCase() });
            if (result.state === 'pending' || result.state === 'rejected') {
                return res.json({ status: result.state, note: result.note });
            }
            if (result.state === 'register' || result.state === 'correction') {
                res.cookie('mzo_application', result.ticket, { ...formCookie(req), maxAge: 600000 });
                return res.json({ status: result.state, email: result.email, note: result.note,
                    form: result.form, offices: result.offices, formId: nonce(result.ticket) });
            }
            if (result.state === 'denied') return fail(res, 403);
            if (result.state !== 'approved' || !result.link || !result.profile?.username) return fail(res);
            return await signIn(req, res, toProfile(result.profile), result.link);
        } catch { return fail(res); }
    });

    app.post('/api/login/google/register', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!allowed(req)) return fail(res, 403);
        const ticket = /(?:^|;\s*)mzo_application=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
        const { formId, name, designation, office } = req.body || {};
        if (!ticket || formId !== nonce(ticket)) return fail(res, 403);
        try {
            const { state } = await call({ action: 'submit', ticket, name, designation, office });
            if (state === 'invalid') return res.status(400).json({ status: 'error', message: 'Check your name, designation and office.' });
            if (state !== 'pending') return fail(res, state === 'denied' ? 409 : 503);
            res.clearCookie('mzo_application', formCookie(req));
            res.json({ status: state });
        } catch { return fail(res); }
    });

    app.get('/api/admin/google', requireAdmin, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!enabled(req)) return res.json({ enabled: false });
        try {
            const result = await call({ action: 'list', reviewer: req.user.Username });
            if (result.state === 'disabled') return res.json({ enabled: false });
            if (!Array.isArray(result.requests)) return fail(res, 403);
            res.json({ enabled: true, requests: result.requests, links: result.links, offices: result.offices,
                allowRetirement: process.env.GOOGLE_ALLOW_PIN_RETIREMENT === '1' });
        } catch { return fail(res); }
    });

    app.post('/api/admin/google', requireAdmin, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!allowed(req)) return fail(res, 403);
        const { action, id, username, office, note, previousLink } = req.body || {};
        if (!['approve', 'create', 'replace', 'correct', 'reject', 'reopen', 'revoke', 'retire'].includes(action) ||
            typeof id !== 'string') return fail(res, 400);
        if (['approve', 'replace'].includes(action) && (typeof username !== 'string' || !username.trim())) return fail(res, 400);
        if (action === 'replace' && req.googleSession && username.trim().toLowerCase() === req.user.Username.toLowerCase()) {
            return res.status(403).json({ status: 'error', message: 'Sign in with your administrator PIN to replace your own Google account.' });
        }
        if (action === 'retire' && process.env.GOOGLE_ALLOW_PIN_RETIREMENT !== '1') return fail(res, 403);
        try {
            const result = await call({ action, id, username, office, note, previousLink, reviewer: req.user.Username });
            if (result.state !== 'saved') return res.status(409).json({ status: 'error',
                message: 'That change is no longer available. Refresh the account list and check the selection.' });
            await logActivity({ username: req.user.Username, type: 'google_access', details: action + ' ' + id });
            res.json({ status: 'success' });
        } catch { return fail(res); }
    });

    return async (req, link) => {
        if (!enabled(req)) return null;
        const result = await call({ action: 'session', link });
        return result.state === 'approved' && result.profile?.username ? toProfile(result.profile) : null;
    };
};
