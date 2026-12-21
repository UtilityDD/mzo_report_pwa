'use strict';

// Unit tests for lib/mzo_upload_detect.js (Upload Center file detection).
// Run: node scripts/test_upload_detect.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const D = require('../lib/mzo_upload_detect');
const CMO = require('../lib/mzo_cmo_upload');

const FIX = path.join(__dirname, 'fixtures');

function bufOf(file) {
  const b = fs.readFileSync(path.join(FIX, file));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

function csvBuf(text) {
  const b = Buffer.from(text, 'utf8');
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

function xlsxBuf(sheets) {
  const wb = XLSX.utils.book_new();
  Object.keys(sheets).forEach((name) => {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheets[name]), name);
  });
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return out instanceof ArrayBuffer ? out : out.buffer;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
}

test('Docket TSV uses the shared queue without a separate uploader', () => {
  const tsv = fs.readFileSync(path.join(FIX, 'docket_sample.csv'), 'utf8').replace(/,/g, '\t');
  const det = D.detectBuffer(XLSX, csvBuf(tsv), 'calls.tsv');
  assert.strictEqual(det.source, 'docket');
  assert.strictEqual(det.status, 'ready');
  assert.strictEqual(D.getSource(det.source).page, undefined);
  assert.strictEqual(D.getSource(det.source).reportPage, '/docket.html');
});

// Fixtures must match only their intended report.
[
  ['nsc_sample.csv', 'nsc'],
  ['docket_sample.csv', 'docket'],
  ['stock_sample.csv', 'stock'],
  ['defective_sample.csv', 'defective']
].forEach(([file, key]) => {
  test(file, () => {
    const r = D.detectBuffer(XLSX, bufOf(file), file);
    assert.strictEqual(r.status, 'ready', file + ': ' + r.reason);
    assert.strictEqual(r.source, key);
    assert.strictEqual(r.headerRow, 0);
    const lines = fs.readFileSync(path.join(FIX, file), 'utf8').split(/\r?\n/).filter((l) => l.trim());
    assert.strictEqual(r.rows, lines.length - 1, file + ' data rows');
    const header = lines[0].split(',');
    const full = D.matchHeaders(header).filter((m) => m.full).map((m) => m.key);
    assert.deepStrictEqual(full, [key], file + ' must match only ' + key);
  });
});

// 4. Unrelated columns are not recognised.
test('unknown file', () => {
  const r = D.detectBuffer(XLSX, csvBuf('Foo,Bar,Baz\n1,2,3\n'), 'random.csv');
  assert.strictEqual(r.status, 'unknown');
  assert.strictEqual(r.source, null);
});

// 5. An NSC file missing a required column names the closest report and what is missing.
test('partial NSC names missing column', () => {
  const r = D.detectBuffer(XLSX, csvBuf('APPL_NO,SCN STATUS,CCC CODE\nA1,Working,6611108\n'), 'nsc_partial.csv');
  assert.strictEqual(r.status, 'unknown');
  assert.ok(r.closest && r.closest.key === 'nsc');
  assert.deepStrictEqual(r.closest.missing, ['CREATION_DATE']);
  assert.ok(/CREATION_DATE/.test(r.reason));
});

// 6. Stock with a title row above the header is blocked: the stock uploader needs row 1.
test('stock header not on row 1 is blocked', () => {
  const buf = xlsxBuf({
    Sheet1: [
      ['Stock report as on 12-12-2026'],
      ['Plant', 'Material', 'Material Description', 'Storage Location', 'Unrestricted'],
      ['P100', '113020641', 'Conductor', 'SL01', '12']
    ]
  });
  const r = D.detectBuffer(XLSX, buf, 'stock.xlsx');
  assert.strictEqual(r.source, 'stock');
  assert.strictEqual(r.status, 'blocked');
  assert.strictEqual(r.headerRow, 1);
  assert.ok(/row 2/.test(r.reason), r.reason);
});

// 7. Defective Excel with title rows is fine: it is converted to CSV from the header row.
test('defective excel with title rows converts to CSV', () => {
  const buf = xlsxBuf({
    Report: [
      ['Defective meters'],
      [''],
      ['CON_ID', 'CCC_CODE', 'METER_NO', 'FIRST_REPORTED_DEF_DT'],
      ['C1', '6611108', 'M1', '20140115'],
      ['C2', '6611108', 'M2', '20150101']
    ]
  });
  const r = D.detectBuffer(XLSX, buf, 'defective.xlsx');
  assert.strictEqual(r.status, 'ready', r.reason);
  assert.strictEqual(r.source, 'defective');
  assert.strictEqual(r.headerRow, 2);
  assert.strictEqual(r.rows, 2);
  const csv = D.sheetToCsvFromHeader(XLSX, buf, r.sheetName, r.headerRow);
  assert.ok(csv.startsWith('CON_ID,CCC_CODE,METER_NO,FIRST_REPORTED_DEF_DT'), csv.slice(0, 80));
  assert.strictEqual(csv.trim().split(/\r?\n/).length, 3);
});

// 8. NSC data in a sheet the NSC uploader will not read is blocked with the sheet names.
test('NSC in wrong sheet is blocked', () => {
  const buf = xlsxBuf({
    Details: [['note'], ['nothing here']],
    Raw: [
      ['APPL_NO', 'SCN STATUS', 'CREATION_DATE', 'CCC CODE'],
      ['A1', 'Working', '01/10/2026', '6611108']
    ]
  });
  const r = D.detectBuffer(XLSX, buf, 'nsc.xlsx');
  assert.strictEqual(r.source, 'nsc');
  assert.strictEqual(r.status, 'blocked');
  assert.ok(/"Details"/.test(r.reason) && /"Raw"/.test(r.reason), r.reason);
});

// 9. NSC in a sheet the uploader does pick is ready.
test('NSC in Malda PNSC sheet is ready', () => {
  const buf = xlsxBuf({
    Summary: [['x']],
    'Malda PNSC': [
      ['APPL_NO', 'SCN STATUS', 'CREATION_DATE', 'SUPP OFF'],
      ['A1', 'Working', '01/10/2026', 'Manikchak'],
      ['A2', 'Working', '02/10/2026', 'Samsi']
    ]
  });
  const r = D.detectBuffer(XLSX, buf, 'nsc.xlsx');
  assert.strictEqual(r.status, 'ready', r.reason);
  assert.strictEqual(r.sheetName, 'Malda PNSC');
  assert.strictEqual(r.rows, 2);
});

// 9b. Oracle pending NSC export has a title row above its headers.
test('Oracle pending NSC export is ready', () => {
  const buf = xlsxBuf({
    Sheet0: [
      ['Pending New Service Connections for zone MALDA generated on 21.12.2026'],
      ['DIVISION', 'SUPPLY OFFICE', 'CCC CODE', 'PROB TYPE', 'APPLICATION NUMBER',
        'CREATION DATE', 'CONSUMER ID', 'NAME'],
      ['MALDA', 'MANIKCHAK CCC-6611101', '6611101', 'New Connection', 'A1',
        '2026-07-28 15:07:01', 'C1', 'Test Applicant']
    ]
  });
  const r = D.detectBuffer(XLSX, buf, 'Pending_NSC_MALDA _2112.xlsx');
  assert.strictEqual(r.source, 'nsc', r.reason);
  assert.strictEqual(r.status, 'ready', r.reason);
  assert.strictEqual(r.sheetName, 'Sheet0');
  assert.strictEqual(r.headerRow, 1);
  assert.strictEqual(r.rows, 1);
});

// 9c. Oracle pending Master Card export goes to Pending MC, not NSC.
test('Oracle Pending Master Card export is ready and preferred over NSC', () => {
  const buf = xlsxBuf({
    Sheet0: [
      ['Pending Master Card for zone MALDA generated on 21.12.2026'],
      ['DIVISION', 'SUPPLY OFFICE', 'CCC CODE', 'PROB TYPE', 'APPLICATION NUMBER',
        'CREATION DATE', 'CONSUMER ID', 'NAME', 'METER INSTALL DATE'],
      ['MALDA', 'MANIKCHAK CCC-6611101', '6611101', 'New Connection', 'A1',
        '2026-08-18 14:08:10', 'C1', 'Test Applicant', '2026/12/12 00:00:00']
    ]
  });
  const r = D.detectBuffer(XLSX, buf, 'Pending_Master_Card_MALDA 2112.xlsx');
  assert.strictEqual(r.source, 'pending_mc', r.reason);
  assert.strictEqual(r.status, 'ready', r.reason);
  assert.strictEqual(r.sheetName, 'Sheet0');
  assert.strictEqual(r.headerRow, 1);
  assert.strictEqual(r.rows, 1);
});

// 9d. Raw Oracle CAPEX export (single pipe-delimited column, page headers, repeated run).
test('Oracle CAPEX export is ready and counts unique section rows', () => {
  const rawHeader = '|Reporting Date|Plant|Project ID|Network|Cost Centre|Vendor|Material Code|Material description|Issued Document|Issued Date|Net Balance Qty|Net Balance Value|Ageing in Days|0-6 Months|6-9 Months|9-12 Months|12-20 Months|20-24 Months|24-36 Months|36-60 Months|> 60 Months|';
  const sep = '|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|';
  const data = '|18.12.2026    |6632 |11L/AB/25/0014      |000071837119|C366320000 |0000701690|0103011511   |M.S. FLAT 65 X 6MM                      |7209290908     |01.09.2026 |         0.186 |       15,859.68 | 108          |   15,859.68 |        0.00 |        0.00 |        0.00 |       0.00 |       0.00 |        0.00 |        0.00 |';
  const buf = xlsxBuf({
    Sheet1: [
      ['---------------------------'],
      ['|Data statistics|Number of|'],
      ['|Records passed |   1|'],
      ['---------------------------'],
      [sep],
      [rawHeader],
      [sep],
      [data],
      ['|Data statistics|Number of|'],
      ['|Records passed |   1|'],
      [sep],
      [rawHeader],
      [sep],
      [data],
      ['|Data statistics|Number of|'],
      ['|Records passed |   1|'],
      [sep],
      [rawHeader],
      [sep],
      ['|18.12.2026    |6632 |11L/AB/25/0099      |000071837119|C366320090 |0000701690|0504130432   |GI STAY SET HT(1830X20MM)WRKG LD-7900KG |7209290999     |02.09.2026 |        10.000 |        8,264.28 | 108          |    8,264.28 |        0.00 |        0.00 |        0.00 |       0.00 |       0.00 |        0.00 |        0.00 |']
    ]
  });
  const r = D.detectBuffer(XLSX, buf, 'CAPEX ADV_MALDA ZONE.xlsx');
  assert.strictEqual(r.source, 'capex', r.reason);
  assert.strictEqual(r.status, 'ready', r.reason);
  assert.strictEqual(r.sheetName, 'Sheet1');
  assert.strictEqual(r.headerRow, 5);
  assert.strictEqual(r.rows, 2);
  assert.strictEqual(D.getSource('capex').metaUrl, '/api/capex/meta');
});

// 10. Header with no data rows is blocked.
test('header only is blocked', () => {
  const r = D.detectBuffer(XLSX, csvBuf('Plant,Material,Material Description,Storage Location,Unrestricted\n'), 'stock.csv');
  assert.strictEqual(r.source, 'stock');
  assert.strictEqual(r.status, 'blocked');
  assert.ok(/no data rows/.test(r.reason));
});

// 11. Non-spreadsheet extension is rejected before parsing.
test('pdf rejected', () => {
  const r = D.detectBuffer(XLSX, csvBuf('%PDF-1.4'), 'report.pdf');
  assert.strictEqual(r.status, 'error');
});

// 12. Date guess from file name.
test('date from name', () => {
  assert.strictEqual(D.guessDateFromName('NSC_12-12-2026.xlsx'), '2026-12-12');
  assert.strictEqual(D.guessDateFromName('stock 2026.12.01.xlsx'), '2026-12-01');
  assert.strictEqual(D.guessDateFromName('dump.xlsx'), '');
});

// 13. Row-drop warning only when rows fall by more than 30%.
test('row drop warning', () => {
  assert.strictEqual(D.rowDropWarning(800, 1000), '');
  assert.ok(/fewer rows/.test(D.rowDropWarning(600, 1000)));
  assert.strictEqual(D.rowDropWarning(600, 0), '');
});

// 14. CMO raw register can retain title rows and is routed to its own uploader.
test('CMO register with title rows is ready', () => {
  const buf = xlsxBuf({
    Sheet1: [
      ['CMO Grievance Register'],
      [''],
      CMO.SOURCE_HEADERS.slice(),
      ['1', 'Test Applicant', '2026-12-12T10:00:00.000Z', 'Block', 'Ward', 'PS', 'District',
        'Category', 'Description', 'Pending', 'Office', 'ATN', 'Remarks']
    ]
  });
  const r = D.detectBuffer(XLSX, buf, 'cmo-register.xlsx');
  assert.strictEqual(r.status, 'ready', r.reason);
  assert.strictEqual(r.source, 'cmo');
  assert.strictEqual(r.sheetName, 'Sheet1');
  assert.strictEqual(r.headerRow, 2);
  assert.strictEqual(r.rows, 1);
});

test('CMO upload maps headers and rows to the raw sheet order', () => {
  const headers = CMO.SOURCE_HEADERS.slice().reverse();
  const values = headers.map((header) => header === 'Status' ? 'Pending' : header);
  const prepared = CMO.prepareMatrix([['title'], [''], headers, values]);
  assert.strictEqual(prepared.headerRow, 2);
  assert.deepStrictEqual(prepared.headers, CMO.HEADERS);
  assert.strictEqual(prepared.rows.length, 1);
  assert.strictEqual(prepared.rows[0].length, 12);
  assert.strictEqual(prepared.rows[0][0], 'Applicant Name & Mobile Number');
  assert.strictEqual(prepared.rows[0][8], 'Pending');
  assert.throws(() => CMO.validatePayload({ headers: headers, rows: [values] }), /unexpected S\.No/);
});

test('CMO upload rejects an incomplete column set', () => {
  const headers = CMO.HEADERS.slice(0, CMO.HEADERS.length - 1);
  assert.throws(() => CMO.validatePayload({ headers: headers, rows: [] }), /missing Last ATN Remarks/);
});

test('CMO upload accepts an optional valid report date and rejects invalid dates', () => {
  const payload = {
    headers: CMO.HEADERS.slice(),
    rows: [['Applicant', 'Received', 'Block', 'Ward', 'PS', 'District',
      'Category', 'Description', 'Status', 'Assignee', 'ATN', 'Remarks']]
  };
  assert.strictEqual(CMO.validatePayload(payload).reportDate, '');
  assert.strictEqual(
    CMO.validatePayload(Object.assign({}, payload, { reportDate: '2026-12-13' })).reportDate,
    '2026-12-13'
  );
  assert.throws(
    () => CMO.validatePayload(Object.assign({}, payload, { reportDate: '2026-02-30' })),
    /report date is invalid/
  );
});

// 15. Unbilled Consumers summary CSV is uniquely detected and routed to /billing/unbilled.html.
test('Unbilled Consumers summary CSV matches unbilled without colliding', () => {
  const scored = D.matchHeaders(['CCC_CODE', 'BILL_CYCLE', 'BASE_CLASS', 'UNBILLED_COUNT', 'REPORT_DATE']);
  assert.strictEqual(scored[0].key, 'unbilled');
  assert.strictEqual(scored[0].missing.length, 0);
  const otherFull = scored.slice(1).filter((s) => s.missing.length === 0);
  assert.strictEqual(otherFull.length, 0, 'must not fully match any other source');
});

console.log('upload detect tests passed (' + passed + ')');
