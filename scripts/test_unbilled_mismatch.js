'use strict';

// Unbilled mismatch comparison: dates, missing CCC, missing MPR/QPR, zero denominators.
// Run: node scripts/test_unbilled_mismatch.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const mismatch = require('../lib/mzo_unbilled_mismatch');
const mru = require('../lib/mzo_unbilled_mru');

function progressRow(ccc, mruCode, unbilled, date, extra) {
  const cycle = mruCode.endsWith('QPR') ? 'QPR' : 'MPR';
  return Object.assign({
    CCC_CODE: ccc,
    PORTION: '',
    MRU: mruCode,
    CYCLE: cycle,
    CLASS: 'Domestic',
    REPORT_DATE: date,
    BILLABLE_CON: unbilled + 10,
    BILLED_TOTAL: 10,
    UNBILLED_TOTAL: unbilled
  }, extra || {});
}

function detailRow(ccc, mruCode, unbilled, date) {
  const cycle = mruCode.endsWith('QPR') ? 'QPR' : (mruCode.endsWith('MPR') ? 'MPR' : 'OTHER');
  return {
    CCC_CODE: ccc,
    PORTION: '',
    MRU: mruCode,
    CYCLE: cycle,
    CLASS: 'DOMESTIC MONTHLY',
    UNBILLED: unbilled,
    REPORT_DATE: date
  };
}

function byCode(result, code) {
  return result.cccs.find((r) => r.cccCode === code);
}

// Duplicate Progress MRU rows must not double-count.
{
  const rows = [
    progressRow('6611101', 'CGA01MPR', 10, '28.12.2026'),
    progressRow('6611101', 'CGA01MPR', 99, '28.12.2026'),
    progressRow('CG', 'CGA02QPR', 5, '28.12.2026', { CCC_CODE: 'CG', PORTION: 'CG' })
  ];
  const agg = mismatch.aggregateProgress(rows);
  assert.strictEqual(agg['6611101'].unbilled, 104);
  assert.strictEqual(agg['6611101'].mprRows, 1);
  assert.strictEqual(agg['6611101'].qprRows, 1);
}

// Date mismatch between datasets and a stale CCC date.
{
  const result = mismatch.buildComparison(
    [
      progressRow('6611101', 'CGA01MPR', 100, '28.12.2026'),
      progressRow('6611101', 'CGA01QPR', 50, '28.12.2026'),
      progressRow('6612101', '6EA01MPR', 80, '28.12.2026'),
      progressRow('6612101', '6EA01QPR', 20, '28.12.2026')
    ],
    [
      detailRow('6611101', 'CGA01MPR', 100, '24.12.2026'),
      detailRow('6611101', 'CGA01QPR', 50, '24.12.2026'),
      detailRow('6612101', '6EA01MPR', 80, '28.12.2026'),
      detailRow('6612101', '6EA01QPR', 20, '28.12.2026')
    ]
  );
  assert.strictEqual(result.datasetDateGap, true);
  assert.strictEqual(result.progressDateText, '28.12.2026');
  assert.ok(result.detailDateText.indexOf('24.12') !== -1);
  const stale = byCode(result, '6611101');
  assert.strictEqual(stale.flags.staleDetail, true);
  assert.strictEqual(stale.flags.dateGap, true);
  assert.strictEqual(stale.flags.missingUpdate, true);
  assert.strictEqual(stale.tone, 'bad');
  const fresh = byCode(result, '6612101');
  assert.strictEqual(fresh.flags.missingUpdate, false);
  assert.strictEqual(fresh.flags.matched, true);
}

// Missing CCC in one dataset.
{
  const result = mismatch.buildComparison(
    [
      progressRow('6611101', 'CGA01MPR', 10, '28.12.2026'),
      progressRow('6611101', 'CGA01QPR', 4, '28.12.2026'),
      progressRow('6611102', 'IWA01MPR', 7, '28.12.2026'),
      progressRow('6611102', 'IWA01QPR', 3, '28.12.2026')
    ],
    [
      detailRow('6611101', 'CGA01MPR', 10, '28.12.2026'),
      detailRow('6611101', 'CGA01QPR', 4, '28.12.2026'),
      detailRow('6611103', 'HLA01MPR', 9, '28.12.2026'),
      detailRow('6611103', 'HLA01QPR', 1, '28.12.2026')
    ]
  );
  const missingDetail = byCode(result, '6611102');
  assert.strictEqual(missingDetail.flags.missingDetail, true);
  assert.strictEqual(missingDetail.flags.missingUpdate, true);
  assert.strictEqual(missingDetail.variancePct, null);
  const missingProgress = byCode(result, '6611103');
  assert.strictEqual(missingProgress.flags.missingProgress, true);
  assert.strictEqual(missingProgress.detail.unbilled, 10);
}

// Missing MPR or QPR group.
{
  const result = mismatch.buildComparison(
    [
      progressRow('6612101', '6EA01MPR', 40, '28.12.2026'),
      progressRow('6612101', '6EA01QPR', 10, '28.12.2026'),
      progressRow('6631104', 'HIA01MPR', 20, '28.12.2026'),
      progressRow('6631104', 'HIA01QPR', 8, '28.12.2026')
    ],
    [
      detailRow('6612101', '6EA01MPR', 40, '28.12.2026'),
      detailRow('6631104', 'HIA01QPR', 8, '28.12.2026')
    ]
  );
  const noQpr = byCode(result, '6612101');
  assert.strictEqual(noQpr.flags.missingDQpr, true);
  assert.strictEqual(noQpr.flags.missingDMpr, false);
  assert.strictEqual(noQpr.flags.missingGroup, true);
  const noMpr = byCode(result, '6631104');
  assert.strictEqual(noMpr.flags.missingDMpr, true);
  assert.strictEqual(noMpr.flags.missingDQpr, false);
}

// Zero denominators.
{
  assert.strictEqual(mismatch.variancePct(0, 0, true, true), 0);
  assert.strictEqual(mismatch.variancePct(0, 12, true, true), null);
  assert.strictEqual(mismatch.variancePct(50, 40, true, true), -20);
  assert.strictEqual(mismatch.variancePct(50, 40, false, true), null);
  const result = mismatch.buildComparison(
    [
      progressRow('6611101', 'CGA01MPR', 0, '28.12.2026'),
      progressRow('6611101', 'CGA01QPR', 0, '28.12.2026')
    ],
    [
      detailRow('6611101', 'CGA01MPR', 0, '28.12.2026'),
      detailRow('6611101', 'CGA01QPR', 0, '28.12.2026')
    ]
  );
  const zero = byCode(result, '6611101');
  assert.strictEqual(zero.variance, 0);
  assert.strictEqual(zero.variancePct, 0);
  assert.strictEqual(zero.flags.matched, true);

  const inf = mismatch.buildComparison(
    [
      progressRow('6611102', 'IWA01MPR', 0, '28.12.2026'),
      progressRow('6611102', 'IWA01QPR', 0, '28.12.2026')
    ],
    [
      detailRow('6611102', 'IWA01MPR', 6, '28.12.2026'),
      detailRow('6611102', 'IWA01QPR', 0, '28.12.2026')
    ]
  );
  const row = byCode(inf, '6611102');
  assert.strictEqual(row.variancePct, null);
  assert.strictEqual(row.flags.highVariance, true);
}

// High vs moderate variance, chips, rollup.
{
  const result = mismatch.buildComparison(
    [
      progressRow('6611101', 'CGA01MPR', 100, '28.12.2026'),
      progressRow('6611101', 'CGA01QPR', 0, '28.12.2026'),
      progressRow('6613101', '95A01MPR', 100, '28.12.2026'),
      progressRow('6613101', '95A01QPR', 0, '28.12.2026')
    ],
    [
      detailRow('6611101', 'CGA01MPR', 120, '28.12.2026'),
      detailRow('6611101', 'CGA01QPR', 0, '28.12.2026'),
      detailRow('6613101', '95A01MPR', 102, '28.12.2026'),
      detailRow('6613101', '95A01QPR', 0, '28.12.2026')
    ]
  );
  const high = byCode(result, '6611101');
  const mid = byCode(result, '6613101');
  assert.strictEqual(high.flags.highVariance, true);
  assert.strictEqual(high.tone, 'bad');
  assert.strictEqual(mid.flags.moderateVariance, true);
  assert.strictEqual(mid.tone, 'warn');
  assert.strictEqual(mismatch.matchesChip(high, 'high'), true);
  assert.strictEqual(mismatch.matchesChip(mid, 'matched'), false);
  high.region = 'Malda';
  high.division = 'Malda';
  mid.region = 'Malda';
  mid.division = 'Gazole';
  const regions = mismatch.rollup(result.cccs, (r) => r.region, (r) => r.region);
  assert.strictEqual(regions.length, 1);
  assert.strictEqual(regions[0].cccCount, 2);
  assert.strictEqual(regions[0].highVariance, 1);
  const zone = mismatch.zoneTotals(result.cccs);
  assert.strictEqual(zone.progressUnbilled, 200);
  assert.strictEqual(zone.detailUnbilled, 222);
  assert.strictEqual(zone.variance, 22);
  assert.strictEqual(zone.progressDateText, '28.12.2026');
  assert.strictEqual(zone.detailDateText, '28.12.2026');
  assert.strictEqual(zone.dateGap, false);
}

// Rollup keeps Progress / Detail date range and flags a date gap.
{
  const result = mismatch.buildComparison(
    [
      progressRow('6611101', 'CGA01MPR', 10, '28.12.2026'),
      progressRow('6611101', 'CGA01QPR', 4, '28.12.2026'),
      progressRow('6612101', '6EA01MPR', 40, '27.12.2026'),
      progressRow('6612101', '6EA01QPR', 10, '27.12.2026')
    ],
    [
      detailRow('6611101', 'CGA01MPR', 10, '24.12.2026'),
      detailRow('6611101', 'CGA01QPR', 4, '24.12.2026'),
      detailRow('6612101', '6EA01MPR', 40, '28.12.2026'),
      detailRow('6612101', '6EA01QPR', 10, '28.12.2026')
    ]
  );
  result.cccs.forEach((r) => { r.region = 'Malda'; r.division = r.cccCode === '6611101' ? 'Malda' : 'Chanchal'; });
  const regions = mismatch.rollup(result.cccs, (r) => r.region, (r) => r.region);
  assert.strictEqual(regions.length, 1);
  assert.strictEqual(regions[0].progressDateText, '27.12–28.12.2026');
  assert.strictEqual(regions[0].detailDateText, '24.12–28.12.2026');
  assert.strictEqual(regions[0].dateGap, true);
  assert.strictEqual(regions[0].staleProgress, true);
  assert.strictEqual(regions[0].staleDetail, true);
  const zone = mismatch.zoneTotals(result.cccs);
  assert.strictEqual(zone.progressDateText, '27.12–28.12.2026');
  assert.strictEqual(zone.detailDateText, '24.12–28.12.2026');
  assert.strictEqual(zone.dateGap, true);
}

// Scoped login keeps only the allowed office rows before comparison.
{
  const makeScope = require('../mzo_scope.js');
  const scope = makeScope({
    Username: 'ccc-user',
    role: 'user',
    ccc_code: '6611101',
    region_code: 'Malda',
    division_code: 'Malda'
  });
  const progress = scope.filterRows([
    progressRow('6611101', 'CGA01MPR', 10, '28.12.2026'),
    progressRow('6611101', 'CGA01QPR', 4, '28.12.2026'),
    progressRow('6612101', '6EA01MPR', 40, '28.12.2026'),
    progressRow('6612101', '6EA01QPR', 10, '28.12.2026')
  ]);
  const detail = scope.filterRows([
    detailRow('6611101', 'CGA01MPR', 10, '28.12.2026'),
    detailRow('6611101', 'CGA01QPR', 4, '28.12.2026'),
    detailRow('6612101', '6EA01MPR', 40, '28.12.2026')
  ]);
  const result = mismatch.buildComparison(progress, detail);
  assert.deepStrictEqual(result.cccs.map((r) => r.cccCode), ['6611101']);
  assert.strictEqual(result.cccs[0].flags.matched, true);
}

// Browser bundle exposes the same API.
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'mzo_unbilled_mismatch.js'), 'utf8');
  const sandbox = { window: {}, module: undefined };
  sandbox.window.MzoUnbilledMru = mru;
  vm.runInNewContext(src, sandbox);
  assert.strictEqual(typeof sandbox.window.MzoUnbilledMismatch.buildComparison, 'function');
}

console.log('test_unbilled_mismatch: ok');
