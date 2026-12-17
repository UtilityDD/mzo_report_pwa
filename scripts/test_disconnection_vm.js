'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mzo-discon-vm-'));
process.env.MZO_ZONES_DATA_DIR = tmpDir;

const disconVm = require('../vm/disconnection_vm');

try {
  // 1. Save initial Base Drive (with zero-padded CON_IDs and duplicate CON_ID)
  const b1 = disconVm.saveBaseDrive('malda', {
    uploadedBy: 'admin',
    baseDates: { DOMESTIC: '13.12.2026', COMMERCIAL: '03.12.2026' },
    filtersUsed: { DOMESTIC: { minOsd: 20000 }, COMMERCIAL: { minOsd: 1000 } },
    rows: [
      { cccCode: '6611101', mru: 'CGA01QMR', conId: '000301640500', name: 'USER ONE   ', address: 'ADDR 1', osd: 5000, classDesc: 'COMMERCIAL', baseDate: '20261203' },
      { cccCode: '6611101', mru: 'CGA01QMR', conId: '304268581', name: 'USER TWO', address: 'ADDR 2', osd: 25000, classDesc: 'DOMESTIC', baseDate: '20261213' },
      { cccCode: '6611102', mru: 'CGA02QMR', conId: '304060281', name: 'USER THREE', address: 'ADDR 3', osd: 15000, classDesc: 'DOMESTIC', baseDate: '20261213' }
    ]
  });
  assert.strictEqual(b1.summary.baseCount, 3);
  assert.strictEqual(b1.summary.pendingCount, 3);
  assert.strictEqual(b1.archivedPrevious, false);

  // 2. Apply multi-payment for consumer 301640500 + non-base consumer 999999999 + duplicate receipt
  const p1 = disconVm.applyPayments('malda', {
    fileName: 'PAYMENT_16.12.2026.xlsx',
    entries: [
      { conId: '301640500', date: '20261210', amount: 2000, receiptNo: 'REC1' },
      { conId: '000301640500', date: '20261215', amount: 3000, receiptNo: 'REC2' },
      { conId: '301640500', date: '20261215', amount: 3000, receiptNo: 'REC2' }, // duplicate receipt
      { conId: '999999999', date: '20261215', amount: 9999, receiptNo: 'REC3' }  // not in base
    ]
  });
  assert.strictEqual(p1.matchedRows, 2);
  assert.strictEqual(p1.duplicatesSkipped, 1);
  assert.strictEqual(p1.ignoredNotInBase, 1);
  assert.strictEqual(p1.multiPaymentConsumers, 1);
  assert.strictEqual(p1.summary.paidCount, 1);
  assert.strictEqual(p1.summary.paidAmt, 5000);

  // 3. Apply disconnections: 301640500 (already paid -> Reconnect Needed!) + 304268581 (disconnected only)
  const d1 = disconVm.applyDisconnections('malda', {
    fileName: 'A.XLS',
    entries: [
      { conId: '301640500', disconDate: '12.12.2026', status: 'Temprory Disconnected' },
      { conId: '304268581', disconDate: '14.12.2026', status: 'Temprory Disconnected' },
      { conId: '888888888', disconDate: '14.12.2026', status: 'Temprory Disconnected' }
    ]
  });
  assert.strictEqual(d1.matchedRows, 2);
  assert.strictEqual(d1.ignoredNotInBase, 1);
  // Summary rule: 301640500 counts as Paid, flagged for Reconnection; 304268581 is Discon Only; 304060281 is Pending
  assert.strictEqual(d1.summary.paidCount, 1);
  assert.strictEqual(d1.summary.reconnectCount, 1);
  assert.strictEqual(d1.summary.disconOnlyCount, 1);
  assert.strictEqual(d1.summary.pendingCount, 1);

  // 4. Verify compiled disconnection.csv.gz has expected columns & payment-date precedence
  const gz = fs.readFileSync(path.join(tmpDir, 'malda', 'disconnection.csv.gz'));
  const csv = zlib.gunzipSync(gz).toString('utf8');
  assert(csv.includes('RECONNECT_NEEDED'));
  assert(csv.includes('15.12.2026,5000.00,12.12.2026,15.12.2026,5000.00'));
  assert(csv.includes('10.12.2026:2000.00 | 15.12.2026:3000.00'));

  // 5. Replace Base Drive -> archives old drive cleanly & tracks Repeat/Chronic pending CON_ID (304060281)
  const b2 = disconVm.saveBaseDrive('malda', {
    uploadedBy: 'admin',
    rows: [{ cccCode: '6611101', conId: '304060281', name: 'NEW', osd: 1000, classDesc: 'DOMESTIC', baseDate: '20261217' }]
  });
  assert.strictEqual(b2.archivedPrevious, true);
  assert.strictEqual(b2.summary.baseCount, 1);
  assert.strictEqual(disconVm.listPastDrives('malda').length, 1);
  const csv2 = zlib.gunzipSync(fs.readFileSync(path.join(tmpDir, 'malda', 'disconnection.csv.gz'))).toString('utf8');
  assert(csv2.includes('REPEAT_COUNT'));
  assert(csv2.includes(',1\n'));

  // 6. Verify overpayment is capped at OSD in summary (rawPaidAmt preserves actual payment)
  const pOver = disconVm.applyPayments('malda', {
    entries: [{ conId: '304060281', date: '20261217', amount: 1850, receiptNo: 'OVR1' }]
  });
  assert.strictEqual(pOver.summary.paidAmt, 1000);
  assert.strictEqual(pOver.summary.rawPaidAmt, 1850);

  console.log('disconnection_vm tests passed (base, multi-pay sum/dedupe, reconnect flag, archive, repeat count, capped recovery)');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
