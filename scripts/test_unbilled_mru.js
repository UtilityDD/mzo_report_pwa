'use strict';

// Billing Progress MRU uniqueness: parser, VM scoped upsert, repair, and client dedupe helper.
// Run: node scripts/test_unbilled_mru.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mzo-unbilled-mru-'));
process.env.MZO_ZONES_DATA_DIR = tmpDir;

const mru = require('../lib/mzo_unbilled_mru');
const vm = require('../vm/unbilled_mru_vm');

function sapLine(mruCode, live, neu, openOrd, billableOrd, billedLive, billedNew) {
  const cols = [
    mruCode, live, neu, openOrd, billableOrd, billedLive, billedNew,
    0, 0, 0, 0, 0
  ];
  return '|' + cols.join('|') + '|';
}

function sapTxt(portion, lines) {
  return [
    'Summary Order/Bill Status',
    'Report Execution Date: 26.12.2026',
    'Scheduled MR Date from 16.12.2026 to 15.01.2027',
    'Portion: ' + portion,
    '|Billing Portion|Live|New|Open|BillableOrd|BilledLive|BilledNew|Inv|Out|X|NonBill|Amt|',
    '|----------------|----|---|----|-----------|----------|---------|---|---|--|-------|---|',
    ...lines
  ].join('\n');
}

function row(ccc, portion, mruCode, unbilled, billable, billed) {
  return {
    CCC_CODE: ccc,
    PORTION: portion,
    MRU: mruCode,
    CYCLE: mruCode.endsWith('QPR') ? 'QPR' : 'MPR',
    CLASS: 'Domestic',
    REPORT_DATE: '26.12.2026',
    MR_SCHEDULE: '16.12.2026 to 15.01.2027',
    LIVE_CON: billable,
    NEW_CON: 0,
    BILLABLE_CON: billable,
    OPEN_ORDER: unbilled,
    BILLABLE_ORDER: 0,
    OUTSORTING: 0,
    NON_BILLABLE: 0,
    BILLED_LIVE: billed,
    BILLED_NEW: 0,
    BILLED_TOTAL: billed,
    INVOICE_GEN: billed,
    UNBILLED_TOTAL: unbilled,
    BILLED_AMOUNT: 0,
    CONSUMPTION: 0,
    DD_COUNT: 0,
    DU_COUNT: 0,
    PD_COUNT: 0,
    BPL_RE: 0
  };
}

function readGzRows(zoneId) {
  const gzPath = path.join(tmpDir, zoneId, 'unbilled.csv.gz');
  const csv = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');
  const lines = csv.trim().split(/\r?\n/);
  const headers = lines[0].split(',');
  return lines.slice(1).filter(Boolean).map((ln) => {
    const vals = ln.split(',');
    const obj = {};
    headers.forEach((h, i) => { obj[h] = vals[i]; });
    return obj;
  });
}

function writeRawGz(zoneId, rows) {
  const zoneDir = path.join(tmpDir, zoneId);
  fs.mkdirSync(zoneDir, { recursive: true });
  const headers = mru.CSV_HEADERS;
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(headers.map((h) => (r[h] == null ? '' : String(r[h]))).join(','));
  }
  fs.writeFileSync(path.join(zoneDir, 'unbilled.csv.gz'), zlib.gzipSync(Buffer.from(lines.join('\n') + '\n', 'utf8')));
}

function trendFor(zoneId, day, ccc) {
  const store = JSON.parse(fs.readFileSync(path.join(tmpDir, zoneId, 'unbilled_trends.json'), 'utf8'));
  const entry = (store.days || []).find((d) => d.date === day);
  return entry && entry.cccs ? entry.cccs[ccc] : null;
}

function run() {
  // 1. Parser drops exact duplicate MRU lines inside one SAP file.
  const dupTxt = sapTxt('CG', [
    sapLine('CGD01MPR', 10, 0, 4, 0, 6, 0),
    sapLine('CGD01MPR', 10, 0, 4, 0, 6, 0),
    sapLine('CGD02MPR', 8, 0, 3, 0, 5, 0)
  ]);
  const parsed = mru.parseSapOrderStatusTxt(dupTxt, 'WP_CG.TXT');
  assert.strictEqual(parsed.cccCode, '6611101');
  assert.strictEqual(parsed.rowsRead, 3);
  assert.strictEqual(parsed.rowsAccepted, 2);
  assert.strictEqual(parsed.rows.length, 2);

  // 2. Client/helper dedupe: same CCC uploaded twice in one batch keeps one row per MRU.
  const batch = parsed.rows.concat(parsed.rows);
  const uniqueBatch = mru.dedupeMruRows(batch);
  assert.strictEqual(uniqueBatch.length, 2);
  assert.strictEqual(uniqueBatch.reduce((s, r) => s + Number(r.UNBILLED_TOTAL), 0), 7);

  // 3. Legacy 2-letter CCC_CODE collides with the 7-digit office code.
  assert.strictEqual(mru.canonCcc('CG', '', ''), '6611101');
  assert.strictEqual(mru.canonCcc('6611101', 'CG', 'CGD01MPR'), '6611101');
  const mixed = mru.dedupeMruRows([
    row('CG', 'CG', 'CGD01MPR', 4, 10, 6),
    row('6611101', 'CG', 'CGD01MPR', 4, 10, 6)
  ]);
  assert.strictEqual(mixed.length, 1);
  assert.strictEqual(mixed[0].CCC_CODE, '6611101');

  // 4. VM publish writes unique rows even when the payload repeats a CCC.
  const first = vm.publishScopedMru('malda', {
    uploadedBy: 'tester',
    rows: [
      row('6611101', 'CG', 'CGD01MPR', 100, 200, 100),
      row('6611101', 'CG', 'CGD01MPR', 100, 200, 100),
      row('6611102', 'IW', 'IWD01MPR', 50, 80, 30)
    ]
  });
  assert.strictEqual(first.rowsIncoming, 2);
  assert.strictEqual(first.rowsTotal, 2);
  let stored = readGzRows('malda');
  assert.strictEqual(stored.length, 2);
  assert.strictEqual(stored.filter((r) => r.CCC_CODE === '6611101').length, 1);
  assert.deepStrictEqual(trendFor('malda', '2026-12-26', '6611101'), { b: 200, bd: 100, u: 100 });

  // 5. Re-uploading the same CCC replaces it and does not append.
  const second = vm.publishScopedMru('malda', {
    uploadedBy: 'tester',
    rows: [
      row('6611101', 'CG', 'CGD01MPR', 90, 200, 110),
      row('6611101', 'CG', 'CGD02MPR', 10, 40, 30)
    ]
  });
  assert.strictEqual(second.rowsTotal, 3);
  stored = readGzRows('malda');
  assert.strictEqual(stored.filter((r) => r.CCC_CODE === '6611101').length, 2);
  assert.strictEqual(stored.filter((r) => r.CCC_CODE === '6611102').length, 1);
  assert.deepStrictEqual(trendFor('malda', '2026-12-26', '6611101'), { b: 240, bd: 140, u: 100 });

  // 6. Legacy Portion keys are replaced when the same office is uploaded as 7-digit.
  writeRawGz('malda', [
    row('CG', 'CG', 'CGD01MPR', 100, 200, 100),
    row('6611102', 'IW', 'IWD01MPR', 50, 80, 30)
  ]);
  const third = vm.publishScopedMru('malda', {
    uploadedBy: 'tester',
    rows: [row('6611101', 'CG', 'CGD01MPR', 80, 200, 120)]
  });
  stored = readGzRows('malda');
  assert.strictEqual(third.rowsTotal, 2);
  assert.strictEqual(stored.filter((r) => r.CCC_CODE === 'CG').length, 0);
  assert.strictEqual(stored.filter((r) => r.CCC_CODE === '6611101').length, 1);
  assert.strictEqual(stored.filter((r) => r.MRU === 'CGD01MPR').length, 1);

  // 7. Repair heals a stored snapshot that already contains exact duplicate MRU rows.
  writeRawGz('malda', [
    row('6611101', 'CG', 'CGD01MPR', 36667, 48162, 11495),
    row('6611101', 'CG', 'CGD01MPR', 36667, 48162, 11495),
    row('6611102', 'IW', 'IWD01MPR', 50, 80, 30)
  ]);
  const repaired = vm.repairStoredUnbilled('malda');
  assert.strictEqual(repaired.repaired, true);
  stored = readGzRows('malda');
  assert.strictEqual(stored.length, 2);
  assert.strictEqual(stored.filter((r) => r.CCC_CODE === '6611101').length, 1);
  assert.deepStrictEqual(trendFor('malda', '2026-12-26', '6611101'), { b: 48162, bd: 11495, u: 36667 });
  const again = vm.repairStoredUnbilled('malda');
  assert.strictEqual(again.repaired, false);

  // 8. rowsToCsv never writes duplicate CCC+MRU keys.
  const csv = mru.rowsToCsv([
    row('6611101', 'CG', 'CGD01MPR', 1, 2, 1),
    row('6611101', 'CG', 'CGD01MPR', 1, 2, 1)
  ]);
  assert.strictEqual(csv.trim().split(/\n/).length, 2);

  // 9. Uploading QPR then MPR for the same CCC preserves BOTH cycles (never zeroes out the other).
  writeRawGz('malda', []);
  vm.publishScopedMru('malda', {
    uploadedBy: 'tester',
    rows: [row('6611101', 'CG', 'CGD01QPR', 30, 100, 70)]
  });
  vm.publishScopedMru('malda', {
    uploadedBy: 'tester',
    rows: [row('6611101', 'CG', 'CGD01MPR', 20, 80, 60)]
  });
  stored = readGzRows('malda');
  assert.strictEqual(stored.length, 2);
  assert.strictEqual(stored.filter((r) => r.CCC_CODE === '6611101' && r.CYCLE === 'QPR').length, 1);
  assert.strictEqual(stored.filter((r) => r.CCC_CODE === '6611101' && r.CYCLE === 'MPR').length, 1);
  assert.deepStrictEqual(trendFor('malda', '2026-12-26', '6611101'), { b: 180, bd: 130, u: 50 });

  // Re-uploading QPR replaces only QPR and keeps MPR intact.
  vm.publishScopedMru('malda', {
    uploadedBy: 'tester',
    rows: [row('6611101', 'CG', 'CGD01QPR', 15, 100, 85)]
  });
  stored = readGzRows('malda');
  assert.strictEqual(stored.length, 2);
  assert.strictEqual(Number(stored.find((r) => r.CYCLE === 'QPR').UNBILLED_TOTAL), 15);
  assert.strictEqual(Number(stored.find((r) => r.CYCLE === 'MPR').UNBILLED_TOTAL), 20);

  console.log('test_unbilled_mru: all checks passed');
}

try {
  run();
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
