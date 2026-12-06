'use strict';

/**
 * Fail when a service-worker precache URL is missing from the repo or would
 * 404 on Vercel. Routing is the @vercel/static build globs in vercel.json.
 * Root "./" is the home document (index.html). No network and no secrets.
 */

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

function globToRegExp(pattern) {
    let re = '';
    const source = String(pattern || '').replace(/\\/g, '/');
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (ch === '*' && source[i + 1] === '*') {
            re += '.*';
            i++;
            if (source[i + 1] === '/') i++;
        } else if (ch === '*') {
            re += '[^/]*';
        } else if (ch === '?') {
            re += '[^/]';
        } else {
            re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    return new RegExp('^' + re + '$');
}

function globMatch(pattern, relPath) {
    return globToRegExp(pattern).test(String(relPath || '').replace(/\\/g, '/'));
}

function readPrecacheAssets(swText) {
    const match = String(swText || '').match(/const\s+PRECACHE_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    if (!match) throw new Error('PRECACHE_ASSETS array not found in sw.js');
    const assets = [];
    const re = /(['"])((?:\\.|(?!\1)[\s\S])*)\1/g;
    let found;
    while ((found = re.exec(match[1]))) {
        assets.push(found[2].replace(/\\(['"\\])/g, '$1'));
    }
    if (!assets.length) throw new Error('PRECACHE_ASSETS is empty');
    return assets;
}

function staticPatterns(vercel) {
    const builds = Array.isArray(vercel && vercel.builds) ? vercel.builds : [];
    return builds
        .filter((build) => build && String(build.use || '').indexOf('static') !== -1 && build.src)
        .map((build) => String(build.src).replace(/\\/g, '/'));
}

function normalizePrecachePath(asset) {
    let value = String(asset || '').trim();
    value = value.split('#')[0].split('?')[0];
    if (value === '' || value === '.' || value === './' || value === '/') return 'index.html';
    if (value.startsWith('./')) value = value.slice(2);
    if (value.startsWith('/')) value = value.slice(1);
    return value;
}

function problemsFor(assets, patterns, fileExists) {
    const problems = [];
    assets.forEach((asset) => {
        const rel = normalizePrecachePath(asset);
        if (!rel || rel.split('/').indexOf('..') !== -1) {
            problems.push(asset + ' is not a repo path');
            return;
        }
        if (rel.startsWith('api/')) {
            problems.push(asset + ' is an /api route, not a static precache file');
            return;
        }
        if (!fileExists(rel)) {
            problems.push(asset + ' does not exist (' + rel + ')');
            return;
        }
        const served = patterns.some((pattern) => globMatch(pattern, rel));
        if (!served) {
            problems.push(asset + ' would 404 under vercel.json static builds (' + rel + ')');
        }
    });
    return problems;
}

function selfTest() {
    if (!globMatch('*.html', 'login.html')) throw new Error('self-test: *.html should match login.html');
    if (globMatch('*.html', 'nsc/index.html')) throw new Error('self-test: *.html should not match a nested file');
    if (!globMatch('icons/*', 'icons/a.png')) throw new Error('self-test: icons/* should match one level');
    if (globMatch('icons/*', 'icons/a/b.png')) throw new Error('self-test: icons/* should not match nested files');
    if (!globMatch('lib/**', 'lib/a.js')) throw new Error('self-test: lib/** should match lib/a.js');
    if (!globMatch('nsc/**', 'nsc/upload.html')) throw new Error('self-test: nsc/** should match nested html');
    if (globMatch('*.js', 'lib/a.js')) throw new Error('self-test: *.js should stay at the repo root');

    const missing = problemsFor(['missing.html'], ['*.html'], function () { return false; });
    if (!missing.length) throw new Error('self-test: a missing file should fail');

    const unrouted = problemsFor(['notes.txt'], ['*.html'], function () { return true; });
    if (!unrouted.length) throw new Error('self-test: a file outside the static builds should fail');

    const ok = problemsFor(['./', 'login.html'], ['*.html'], function (rel) {
        return rel === 'index.html' || rel === 'login.html';
    });
    if (ok.length) throw new Error('self-test: index and login should pass (' + ok.join('; ') + ')');
}

function main() {
    selfTest();
    const swText = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
    const patterns = staticPatterns(vercel);
    if (!patterns.length) throw new Error('vercel.json has no static builds');
    const assets = readPrecacheAssets(swText);
    const problems = problemsFor(assets, patterns, function (rel) {
        const full = path.join(root, rel);
        if (!full.startsWith(root + path.sep) && full !== root) return false;
        try {
            return fs.statSync(full).isFile();
        } catch (err) {
            return false;
        }
    });
    if (problems.length) {
        console.error(problems.join('\n'));
        process.exit(1);
    }
    console.log('Precache OK: ' + assets.length + ' paths exist and match vercel.json static builds.');
}

main();
