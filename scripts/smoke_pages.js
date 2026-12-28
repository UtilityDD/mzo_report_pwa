'use strict';

/**
 * Serves server.js on a random local port with a fake session secret and the
 * HTML gate off (the Vercel default) and checks key pages. No live Supabase
 * and no production secrets: known credential env vars are cleared first.
 */

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');

[
    'SUPABASE_URL',
    'SUPABASE_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'INSIGHT_SUPABASE_URL',
    'INSIGHT_SUPABASE_KEY',
    'INSIGHT_SUPABASE_SERVICE_ROLE_KEY',
    'JWT_SECRET',
    'VERCEL'
].forEach((name) => {
    delete process.env[name];
});

process.env.JWT_SECRET = 'smoke-test-only-' + crypto.randomBytes(8).toString('hex');
process.env.MZO_TEST = '1';
process.env.MZO_HTML_AUTH_GATE = '0';

const PAGES = [
    '/login.html',
    '/index.html',
    '/cmo_upload.html',
    '/nsc.html',
    '/pending_mc.html',
    '/loss.html',
    '/disconnection.html',
    '/advance.html',
    '/billing/unbilled_mismatch.html',
    '/offline.html',
    '/404.html',
    '/500.html',
    '/403.html'
];

const app = require('../server.js');

function request(server, urlPath, extraHeaders) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1',
            port: server.address().port,
            path: urlPath,
            method: 'GET',
            headers: Object.assign({ Accept: 'text/html' }, extraHeaders || {})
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
        req.end();
    });
}

function parseJson(text) {
    try { return JSON.parse(text); } catch (e) { return null; }
}

function isJavaScriptType(type) {
    const value = String(type || '').trim().toLowerCase();
    if (!value) return true;
    if (value === 'module') return true;
    return value.indexOf('javascript') !== -1 || value.indexOf('ecmascript') !== -1;
}

function scriptsIn(html) {
    const found = [];
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let match;
    while ((match = re.exec(html))) {
        const attrs = match[1] || '';
        const typeMatch = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i);
        const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
        found.push({
            type: typeMatch ? typeMatch[1] : '',
            src: srcMatch ? srcMatch[1] : '',
            body: match[2] || ''
        });
    }
    return found;
}

function localScriptPath(pagePath, src) {
    const clean = String(src || '').split('#')[0].split('?')[0].trim();
    if (!clean || clean.startsWith('data:') || clean.startsWith('//')) return '';
    if (/^https?:/i.test(clean)) return '';
    let rel = clean;
    if (rel.startsWith('/')) rel = rel.slice(1);
    else {
        const dir = path.posix.dirname(pagePath);
        rel = path.posix.normalize(path.posix.join(dir === '/' ? '' : dir.slice(1), rel));
    }
    if (!rel || rel.split('/').indexOf('..') !== -1) return '';
    return rel;
}

function checkSyntax(code, filename, isModule) {
    if (!String(code || '').trim()) return '';
    if (isModule) {
        const file = path.join(require('os').tmpdir(), 'mzo-smoke-' + crypto.randomBytes(4).toString('hex') + '.mjs');
        fs.writeFileSync(file, code);
        const checked = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
        fs.unlinkSync(file);
        if (checked.status !== 0) return (checked.stderr || checked.stdout || 'module syntax error').trim();
        return '';
    }
    try {
        new vm.Script(code, { filename: filename });
        return '';
    } catch (err) {
        return err && err.message ? err.message : String(err);
    }
}

function checkFileSyntax(rel) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return rel + ' is missing';
    const checked = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' });
    if (checked.status !== 0) return rel + ' failed node --check\n' + (checked.stderr || checked.stdout || '').trim();
    return '';
}

async function main() {
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const problems = [];
    const checkedFiles = new Set();
    try {
        const briefing = await request(server, '/api/executive/briefing');
        if (briefing.status !== 401) {
            problems.push('/api/executive/briefing returned ' + briefing.status + ' (expected 401)');
        } else {
            const body = parseJson(briefing.body);
            if (!body || body.status !== 'error' || !body.message || body.code !== 'unauthorized') {
                problems.push('/api/executive/briefing 401 JSON was ' + briefing.body);
            } else if (/\/server\.js:\d+|at\s+\S+\s+\(/.test(briefing.body)) {
                problems.push('/api/executive/briefing leaked a stack trace');
            } else {
                console.log('401 /api/executive/briefing');
            }
        }

        const cmoMeta = await request(server, '/api/cmo/upload/meta', { Accept: 'application/json' });
        if (cmoMeta.status !== 401 && cmoMeta.status !== 403) {
            problems.push('/api/cmo/upload/meta returned ' + cmoMeta.status + ' for an unauthenticated request');
        } else {
            console.log(cmoMeta.status + ' /api/cmo/upload/meta (admin only)');
        }

        const missingApi = await request(server, '/api/not-a-real-route');
        const missingApiBody = parseJson(missingApi.body);
        if (missingApi.status !== 404 || !missingApiBody || missingApiBody.status !== 'error' || missingApiBody.code !== 'not_found' || !missingApiBody.message) {
            problems.push('/api/not-a-real-route returned ' + missingApi.status + ' ' + missingApi.body);
        } else if (/\/server\.js:\d+|at\s+\S+\s+\(/.test(missingApi.body)) {
            problems.push('/api/not-a-real-route leaked a stack trace');
        } else {
            console.log('404 /api/not-a-real-route');
        }

        const boom = await request(server, '/api/test/error');
        const boomBody = parseJson(boom.body);
        if (boom.status !== 500 || !boomBody || boomBody.code !== 'server_error' || boomBody.message !== 'Something went wrong') {
            problems.push('/api/test/error returned ' + boom.status + ' ' + boom.body);
        } else if (/boom-stack|\/server\.js:\d+/.test(boom.body)) {
            problems.push('/api/test/error leaked a stack trace');
        } else {
            console.log('500 /api/test/error');
        }

        const missingPage = await request(server, '/this-page-is-not-real.html');
        if (missingPage.status !== 404 || missingPage.body.indexOf('Page not found') === -1) {
            problems.push('/this-page-is-not-real.html returned ' + missingPage.status);
        } else {
            console.log('404 /this-page-is-not-real.html');
        }

        const missingAsset = await request(server, '/icons/does-not-exist.png');
        if (missingAsset.status !== 404 || missingAsset.body.indexOf('Page not found') === -1) {
            problems.push('/icons/does-not-exist.png returned ' + missingAsset.status);
        } else {
            console.log('404 /icons/does-not-exist.png');
        }

        const brokenPage = await request(server, '/test/error-page');
        if (brokenPage.status !== 500 || brokenPage.body.indexOf('Something went wrong') === -1) {
            problems.push('/test/error-page returned ' + brokenPage.status);
        } else if (/html-boom|\/server\.js:\d+/.test(brokenPage.body)) {
            problems.push('/test/error-page leaked a stack trace');
        } else {
            console.log('500 /test/error-page');
        }

        for (const page of PAGES) {
            const res = await request(server, page);
            if (res.status !== 200) {
                problems.push(page + ' returned ' + res.status + ' (expected 200)');
                continue;
            }
            if (!/<html[\s>]/i.test(res.body) && !/<!doctype html/i.test(res.body)) {
                problems.push(page + ' returned 200 without an HTML document');
                continue;
            }
            console.log('200 ' + page + ' (' + res.body.length + ' bytes)');
            scriptsIn(res.body).forEach((script, index) => {
                if (!isJavaScriptType(script.type)) return;
                if (script.src) {
                    const rel = localScriptPath(page, script.src);
                    if (!rel || checkedFiles.has(rel)) return;
                    checkedFiles.add(rel);
                    const fileProblem = checkFileSyntax(rel);
                    if (fileProblem) problems.push(page + ' script ' + script.src + ': ' + fileProblem);
                    return;
                }
                const syntaxProblem = checkSyntax(script.body, page + '#inline-' + (index + 1), String(script.type).toLowerCase() === 'module');
                if (syntaxProblem) problems.push(page + ' inline script ' + (index + 1) + ': ' + syntaxProblem);
            });
        }
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }

    const updateJs = fs.readFileSync(path.join(root, 'mzo_app_update.js'), 'utf8');
    if (updateJs.indexOf('New version available') === -1) {
        problems.push('mzo_app_update.js is missing the New version available prompt');
    }
    if (updateJs.indexOf('force_update') === -1) {
        problems.push('mzo_app_update.js no longer reads force_update');
    }
    if (/setTimeout\(\s*function\s*\(\)\s*\{\s*applyUpdate/.test(updateJs)) {
        problems.push('mzo_app_update.js still reloads on a timer');
    }
    const offline = fs.readFileSync(path.join(root, 'offline.html'), 'utf8');
    if (offline.indexOf('You are offline') === -1) problems.push('offline.html does not say the user is offline');
    if (offline.indexOf('MZODashboardData') === -1) problems.push('offline.html does not read the DataHub database');

    if (problems.length) {
        console.error(problems.join('\n'));
        process.exit(1);
    }
    console.log('Smoke OK: ' + PAGES.length + ' pages, ' + checkedFiles.size + ' local scripts, briefing 401.');
}

main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
