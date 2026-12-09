'use strict';

/**
 * DataHub change detection and office-hours poll schedule.
 * Synthetic rows only. No portal users, PINs, or dataset dumps.
 */

const assert = require('assert');
const crypto = require('crypto');

function memStore() {
    const data = new Map();
    return {
        getItem(key) { return data.has(key) ? data.get(key) : null; },
        setItem(key, value) { data.set(String(key), String(value)); },
        removeItem(key) { data.delete(key); }
    };
}

global.localStorage = memStore();
global.sessionStorage = memStore();
global.window = global;

require('../mzo_data_hub.js');

const hub = window.mzoDataHub;

function rowsOf(text) {
    return Math.max(0, text.split(/\r?\n/).filter((line) => line.trim().length).length - 1);
}

function expectedFingerprint(text) {
    const hex = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    return 'f:n' + text.length + '|r' + rowsOf(text) + '|s' + hex;
}

// The retired sampler: one character about every length/4096.
function oldSampledHash(text) {
    let hash = 5381;
    const step = Math.max(1, Math.floor(text.length / 4096));
    for (let i = 0; i < text.length; i += step) {
        hash = ((hash << 5) + hash) + text.charCodeAt(i);
    }
    return hash >>> 0;
}

async function main() {
    const openRow = 'id,status\n1,OPEN\n';
    const doneRow = 'id,status\n1,DONE\n';
    assert.strictEqual(openRow.length, doneRow.length);
    const openFp = await hub._fingerprint(openRow);
    const doneFp = await hub._fingerprint(doneRow);
    assert.strictEqual(openFp, expectedFingerprint(openRow));
    assert.strictEqual(doneFp, expectedFingerprint(doneRow));
    assert.notStrictEqual(openFp, doneFp);
    assert.strictEqual(hub._versionsMatch(openFp, doneFp), false);
    assert.strictEqual(hub._versionsMatch(openFp, openFp), true);

    const base = 'a'.repeat(8192);
    const nudged = 'a' + 'b' + 'a'.repeat(8190);
    assert.strictEqual(base.length, nudged.length);
    assert.strictEqual(oldSampledHash(base), oldSampledHash(nudged));
    const baseFp = await hub._fingerprint(base);
    const nudgedFp = await hub._fingerprint(nudged);
    assert.notStrictEqual(baseFp, nudgedFp);

    const changed = await hub._decideCachedBody({
        hasBody: true,
        peeked: base,
        data: nudged,
        remoteVer: 'l:' + base.length,
        headerVer: ''
    });
    assert.strictEqual(changed.same, false);
    assert.strictEqual(changed.storeVer, nudgedFp);
    assert.ok(!hub._isLengthOnlyVersion(changed.storeVer));

    const weak = 'f:n8192|r0|h' + oldSampledHash(base).toString(16);
    assert.strictEqual(hub._isWeakFingerprint(weak), true);
    assert.strictEqual(hub._isStorableVersion(weak), false);
    assert.strictEqual(hub._isStorableVersion('l:8192'), false);
    assert.strictEqual(hub._isStorableVersion(baseFp), true);
    assert.strictEqual(hub._versionsMatch(weak, baseFp), false);
    assert.strictEqual(hub._versionsMatch('l:8192', baseFp), true);
    assert.strictEqual(hub._versionsMatch('l:0', baseFp), false);
    assert.strictEqual(hub._versionsMatch('m:Wed, 01 Jan 2020 00:00:00 GMT|8192', 'l:8192'), true);
    assert.strictEqual(hub._versionsMatch('v:2026-12-06', 'v:2026-12-06'), true);
    assert.strictEqual(hub._versionsMatch('v:2026-12-06', 'v:2026-12-07'), false);

    const published = { key: 'CACHE_PENDING_MC', lazySync: true };
    const versioned = { key: 'CACHE_NSC_v5', versionUrl: '/api/nsc/meta' };
    assert.strictEqual(hub._trustProbeVersion(published, { forceCheck: true }, 'l:8192'), false);
    assert.strictEqual(hub._trustProbeVersion(published, { forceCheck: true }, 'm:Wed, 01 Jan 2020 00:00:00 GMT'), false);
    assert.strictEqual(hub._trustProbeVersion(published, { contentCheck: true }, 'l:8192'), false);
    assert.strictEqual(hub._trustProbeVersion(versioned, { forceCheck: true }, 'v:42'), true);
    assert.strictEqual(hub._trustProbeVersion(published, {}, 'l:8192'), true);

    const migrated = await hub._decideCachedBody({
        hasBody: true,
        peeked: base,
        data: base.slice(),
        remoteVer: '',
        headerVer: ''
    });
    assert.strictEqual(migrated.same, true);
    assert.strictEqual(migrated.storeVer, baseFp);

    const keptApi = await hub._decideCachedBody({
        hasBody: true,
        peeked: openRow,
        data: openRow,
        remoteVer: 'v:2026-12-06T09:00:00Z',
        headerVer: ''
    });
    assert.strictEqual(keptApi.same, true);
    assert.strictEqual(keptApi.storeVer, 'v:2026-12-06T09:00:00Z');

    const emptyFp = await hub._fingerprint('');
    assert.strictEqual(hub._usableVersion(emptyFp), '');

    const checksumA = await hub._fullChecksumHex(base);
    const checksumB = await hub._fullChecksumHex(nudged);
    assert.notStrictEqual(checksumA, checksumB);
    assert.strictEqual(checksumA, await hub._fullChecksumHex(base));

    const big = 'x'.repeat(1000000);
    const started = Date.now();
    const bigFp = await hub._fingerprint(big);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 3000, '1MB hash took ' + elapsed + 'ms');
    assert.strictEqual(bigFp, expectedFingerprint(big));
    const bigChanged = 'y' + 'x'.repeat(999999);
    assert.notStrictEqual(bigFp, await hub._fingerprint(bigChanged));

    const at = (iso) => new Date(iso);
    assert.strictEqual(hub.isOfficeHours(at('2026-06-15T03:29:00Z')), false);
    assert.strictEqual(hub.isOfficeHours(at('2026-06-15T03:30:00Z')), true);
    assert.strictEqual(hub.isOfficeHours(at('2026-06-15T14:29:00Z')), true);
    assert.strictEqual(hub.isOfficeHours(at('2026-06-15T14:30:00Z')), false);
    assert.strictEqual(hub.formatUpdatedHm(at('2026-06-15T03:30:00Z')), '09:00');
    assert.strictEqual(hub.formatUpdatedHm(at('2026-06-15T14:29:00Z')), '19:59');

    const untilOpen = hub.msUntilOfficeOpen(at('2026-06-15T03:29:00Z'));
    assert.ok(untilOpen > 0 && untilOpen <= 60 * 1000, 'until open ' + untilOpen);
    const untilNextMorning = hub.msUntilOfficeOpen(at('2026-06-15T14:30:00Z'));
    assert.ok(untilNextMorning > 12 * 3600000 && untilNextMorning < 14 * 3600000, 'until morning ' + untilNextMorning);

    const midday = at('2026-06-15T08:00:00Z');
    assert.strictEqual(hub.nextPollDelayMs({ now: midday, hidden: true, onLine: true, lastAt: 0 }), null);
    assert.strictEqual(hub.nextPollDelayMs({ now: midday, hidden: false, onLine: false, lastAt: 0 }), null);
    assert.strictEqual(hub.nextPollDelayMs({ now: midday, hidden: false, onLine: true, manual: true, lastAt: 0 }), 20000);
    assert.strictEqual(hub.nextPollDelayMs({ now: midday, hidden: false, onLine: true, busy: true, lastAt: 0 }), 20000);
    assert.strictEqual(hub.shouldAutoPoll({ now: midday, hidden: false, onLine: true, lastAt: 0 }), true);
    assert.strictEqual(hub.shouldAutoPoll({ now: midday, hidden: false, onLine: true, lastAt: midday.getTime() - 60000 }), false);
    assert.strictEqual(
        hub.nextPollDelayMs({ now: midday, hidden: false, onLine: true, lastAt: midday.getTime() - 60000 }),
        hub.autoSyncIntervalMs - 60000
    );
    assert.strictEqual(
        hub.shouldAutoPoll({ now: midday, hidden: false, onLine: true, lastAt: midday.getTime() - hub.autoSyncIntervalMs }),
        true
    );
    assert.ok(hub.autoSyncIntervalMs >= 10 * 60 * 1000 && hub.autoSyncIntervalMs <= 15 * 60 * 1000);

    const beforeOpen = hub.nextPollDelayMs({
        now: at('2026-06-15T03:00:00Z'),
        hidden: false,
        onLine: true,
        lastAt: 0
    });
    assert.ok(beforeOpen > 20 * 60 * 1000, 'before office ' + beforeOpen);

    const loss = window.MZO_DATASETS.find((d) => d.key === 'CACHE_LOSS');
    const nsc = window.MZO_DATASETS.find((d) => d.key === 'CACHE_NSC_v5');
    const pending = window.MZO_DATASETS.find((d) => d.key === 'CACHE_PENDING_MC');
    assert.strictEqual(hub.autoSyncCatalogVersion(loss, '06/12/2026', true), '');
    assert.strictEqual(hub.autoSyncCatalogVersion(pending, 'snapshot', true), '');
    assert.strictEqual(hub.autoSyncCatalogVersion(nsc, '2026-12-06T00:00:00Z', true), '2026-12-06T00:00:00Z');
    assert.strictEqual(hub.autoSyncCatalogVersion(pending, '06/12/2026', false), '06/12/2026');

    hub.notePageDataset('NOT_A_DATASET');
    hub.notePageDataset('CACHE_PENDING_MC_PARSED');
    hub.notePageDataset('CACHE_PENDING_MC', 'peek');
    assert.deepStrictEqual(Object.keys(hub.pageDatasets), ['CACHE_PENDING_MC']);
    assert.strictEqual(hub.pageDatasets.CACHE_PENDING_MC, 'peek');
    hub.notePageDataset('CACHE_PENDING_MC', 'load');
    hub.notePageDataset('CACHE_PENDING_MC', 'peek');
    assert.strictEqual(hub.pageDatasets.CACHE_PENDING_MC, 'load');
    hub._suppressPageNote = 1;
    hub.notePageDataset('CACHE_LOSS');
    hub._suppressPageNote = 0;
    assert.ok(!hub.pageDatasets.CACHE_LOSS);

    const stamped = at('2026-06-15T03:30:00Z');
    hub.stampUpdated(stamped);
    assert.strictEqual(localStorage.getItem('mzo_autosync_at'), String(stamped.getTime()));

    hub.beginManualSync();
    assert.strictEqual(hub.shouldAutoPoll({
        now: midday,
        hidden: false,
        onLine: true,
        manual: hub._manualSyncDepth > 0,
        lastAt: 0
    }), false);
    hub.endManualSync();
    assert.strictEqual(hub._manualSyncDepth, 0);

    assert.strictEqual(hub._looksLikeHtml('<!DOCTYPE html><html><body>Sign in</body></html>'), true);
    assert.strictEqual(hub._looksLikeHtml('<html><head></head><body></body></html>'), true);
    assert.strictEqual(hub._looksLikeHtml('id,status\n1,OPEN\n'), false);
    assert.strictEqual(hub._looksLikeHtml(''), false);
    assert.strictEqual(hub._sheetProblem('<html></html>', { type: 'csv' }), 'html');
    assert.strictEqual(hub._sheetProblem('   ', { type: 'csv' }), 'empty');
    assert.strictEqual(hub._sheetProblem('id,status\n', { type: 'csv' }), '');
    assert.strictEqual(hub._sheetProblem('', { type: 'json' }), 'empty');

    console.log('data hub fingerprint tests passed (' + elapsed + 'ms for 1MB)');
}

main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
