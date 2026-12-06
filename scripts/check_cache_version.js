'use strict';

/**
 * When sw.js or version.json changes relative to the PR base, CACHE_NAME and
 * version.json "cache" must be the same string. Changing one value without
 * the other fails. A comment-only edit of sw.js passes when the values already
 * match. No secrets.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');

function git(args) {
    return spawnSync('git', args, { cwd: root, encoding: 'utf8' });
}

function readCacheName(text) {
    const match = String(text || '').match(/const\s+CACHE_NAME\s*=\s*['"]([^'"]+)['"]/);
    if (!match) throw new Error('CACHE_NAME not found in sw.js');
    return match[1];
}

function readVersionCache(text) {
    const data = JSON.parse(text);
    if (!data || data.cache == null || String(data.cache).trim() === '') {
        throw new Error('version.json is missing cache');
    }
    return String(data.cache);
}

function resolveBase() {
    const arg = process.argv[2];
    if (arg) return arg;
    if (process.env.CACHE_CHECK_BASE) return process.env.CACHE_CHECK_BASE;
    if (process.env.GITHUB_BASE_SHA) return process.env.GITHUB_BASE_SHA;
    if (process.env.GITHUB_BASE_REF) return 'origin/' + process.env.GITHUB_BASE_REF;
    const main = git(['rev-parse', '--verify', 'origin/main']);
    if (main.status === 0) return 'origin/main';
    return '';
}

function ensureCommit(ref) {
    const has = git(['cat-file', '-e', ref + '^{commit}']);
    if (has.status === 0) return;
    const remoteBranch = ref.indexOf('origin/') === 0 ? ref.slice('origin/'.length) : '';
    const fetched = remoteBranch
        ? git(['fetch', '--depth=1', 'origin', remoteBranch + ':refs/remotes/origin/' + remoteBranch])
        : git(['fetch', '--depth=1', 'origin', ref]);
    if (fetched.status !== 0) {
        throw new Error('Could not fetch base ' + ref + '\n' + (fetched.stderr || fetched.stdout || ''));
    }
}

function show(ref, file) {
    const result = git(['show', ref + ':' + file]);
    if (result.status !== 0) {
        throw new Error('git show ' + ref + ':' + file + ' failed\n' + (result.stderr || ''));
    }
    return result.stdout;
}

function decide(headCache, headField, baseCache, baseField, changed) {
    if (headCache !== headField) return 'mismatch';
    if (!changed) return 'unchanged';
    const swValueChanged = baseCache !== headCache;
    const versionValueChanged = baseField !== headField;
    if (swValueChanged !== versionValueChanged) return 'not-together';
    return 'ok';
}

function selfTest() {
    if (decide('a', 'a', 'a', 'a', false) !== 'unchanged') throw new Error('self-test: unchanged');
    if (decide('a', 'b', 'a', 'a', true) !== 'mismatch') throw new Error('self-test: mismatch');
    if (decide('b', 'b', 'a', 'a', true) !== 'ok') throw new Error('self-test: changed together');
    if (decide('b', 'b', 'a', 'b', true) !== 'not-together') throw new Error('self-test: sw only');
    if (decide('a', 'a', 'a', 'b', true) !== 'not-together') throw new Error('self-test: version.json only');
    if (decide('a', 'a', 'a', 'a', true) !== 'ok') throw new Error('self-test: file edit, same values');
}

function changedFiles(base) {
    const result = git(['diff', '--name-only', base, '--', 'sw.js', 'version.json']);
    if (result.status !== 0) throw new Error(result.stderr || 'git diff failed');
    return result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
}

function main() {
    selfTest();
    const headSw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const headVersion = fs.readFileSync(path.join(root, 'version.json'), 'utf8');
    const headCache = readCacheName(headSw);
    const headField = readVersionCache(headVersion);
    if (headCache !== headField) {
        console.error('CACHE_NAME (' + headCache + ') and version.json cache (' + headField + ') differ.');
        process.exit(1);
    }

    const base = resolveBase();
    if (!base) {
        if (process.env.GITHUB_ACTIONS) {
            console.error('No PR base ref. Set CACHE_CHECK_BASE to the base commit.');
            process.exit(1);
        }
        console.log('CACHE_NAME matches version.json cache (' + headCache + '). No base ref, so the together-change check was skipped.');
        return;
    }

    ensureCommit(base);
    const changed = changedFiles(base);
    if (!changed.length) {
        console.log('sw.js and version.json are unchanged. CACHE_NAME matches version.json cache (' + headCache + ').');
        return;
    }

    const baseCache = readCacheName(show(base, 'sw.js'));
    const baseField = readVersionCache(show(base, 'version.json'));
    const result = decide(headCache, headField, baseCache, baseField, true);
    if (result === 'not-together') {
        console.error(
            'CACHE_NAME and version.json cache must change together. ' +
            'sw.js cache ' + baseCache + ' -> ' + headCache + '; ' +
            'version.json cache ' + baseField + ' -> ' + headField + '.'
        );
        process.exit(1);
    }

    console.log(
        changed.join(', ') + ' changed. CACHE_NAME and version.json cache match (' + headCache + ').'
    );
}

main();
