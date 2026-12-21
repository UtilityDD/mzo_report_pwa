'use strict';

// Unit tests for lib/mzo_pending_mc_upload.js (Pending Master Card upload CSV).
// Run: node scripts/test_pending_mc_upload.js

const assert = require('assert');
const H = require('../lib/mzo_pending_mc_upload');

function parseCsv(csv) {
  const lines = csv.split('\n');
  const parseLine = (line) => {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') {
        if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q;
      } else if (c === ',' && !q) {
        out.push(cur);
        cur = '';
      } else cur += c;
    }
    out.push(cur);
    return out;
  };
  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).filter((l) => l.trim()).map((line) => {
    const cols = parseLine(line);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = cols[i] == null ? '' : cols[i]; });
    return obj;
  });
  return { headers, rows };
}

const parentOfCcc = (code) => {
  if (code === '6621106') return { ccc: 'Karandighi', division: 'Raiganj', region: 'Raiganj' };
  if (code === '6613102') return { ccc: 'Aiho', division: 'Gazole', region: 'Malda' };
  return null;
};

// Oracle pending export: title row handled by detect; buildCsv gets the header row.
const oracleHdr = [
  'DIVISION', 'SUPPLY OFFICE', 'CCC CODE', 'PROB TYPE', 'APPLICATION NUMBER',
  'CREATION DATE', 'CONSUMER ID', 'NAME', 'PHONE NUMBER', 'ADDRESS', 'APPLICANT TYPE',
  'LOAD( IN WATT )', 'PHASE', 'CLASS', 'CATEGORY', 'CONNECTION TYPE',
  'TURN KEY', 'QUOTATION ISSUE DATE', 'COLLECTION DATE', 'WORK ORDER ISSUED',
  'WORK ORDER NUMBER', 'WORK ORDER CREATION DATE', 'AGENCY NAME', 'METER NUMBER',
  'METER INSTALL DATE', 'IS DUARE SARKAR', 'IS PORTAL APPL'
];
const oracleRows = [
  ['RAIGANJ', 'KARANDIGHI CCC-6621106', '6621106', 'New Connection', 'APPL-MC-1',
    '2026-08-18 14:08:10', 'CON-MC-1', 'Manual Applicant', '9000000011', 'SOME ADDRESS',
    'Individual Owner', '600', 'I', 'D', 'R', 'Normal Postpaid', 'Y',
    '2026-08-18 00:08:00', '2026-08-31 00:08:00', 'Y', '90111',
    '2026-12-11 14:12:10', 'MS TEST AGENCY', 'EE684184', '2026/12/12 00:00:00', 'N', 'N'],
  ['GAZOL', 'AIHO CCC-6613102', '6613102', 'New Connection', 'APPL-MC-2',
    '2026-09-21 12:09:01', 'CON-MC-2', 'Second Applicant', '9000000012', 'OTHER ADDRESS',
    'Individual Owner', '38794', 'III', 'C', 'R', 'Normal Postpaid', 'N',
    '2026-09-21 00:09:00', '2026-12-19 00:12:00', 'N', '',
    '', '', '', '', '', '', 'Y']
];
const oracleOut = H.buildCsv(oracleHdr, oracleRows, '21/12/2026', { parentOfCcc });
const oracle = parseCsv(oracleOut.csv);
assert.strictEqual(oracleOut.accepted, 2);
const need = ['APPL_NO', 'CON_ID', 'Region', 'Division', 'CCC', 'Report Date',
  'Meter Installation Date', 'FNAME', 'LOAD', 'CLASS', 'PHASE', 'WO_ASSIGNEE_TYPE', 'CCC_CODE'];
for (const k of need) assert.ok(oracle.headers.includes(k), 'missing column ' + k);
const r1 = oracle.rows[0];
assert.strictEqual(r1.APPL_NO, 'APPL-MC-1');
assert.strictEqual(r1.CON_ID, 'CON-MC-1');
assert.strictEqual(r1.FNAME, 'Manual Applicant');
assert.strictEqual(r1.LOAD, '600');
assert.strictEqual(r1.CLASS, 'D');
assert.strictEqual(r1.PHASE, 'I');
assert.strictEqual(r1.CCC, 'Karandighi');
assert.strictEqual(r1.CCC_CODE, '6621106');
assert.strictEqual(r1.Division, 'Raiganj');
assert.strictEqual(r1.Region, 'Raiganj');
assert.strictEqual(r1['Report Date'], '21/12/2026');
assert.strictEqual(r1['Meter Installation Date'], '12-12-2026');
assert.strictEqual(r1.WO_ASSIGNEE_TYPE, 'MS TEST AGENCY');
assert.strictEqual(oracle.rows[1].Division, 'Gazole');
assert.strictEqual(oracle.rows[1].Region, 'Malda');
assert.strictEqual(oracle.rows[1].CCC, 'Aiho');
assert.strictEqual(oracle.rows[1]['Meter Installation Date'], '');
// Server publish-vm and VM snapshot checks need these headers.
const headerLine = oracleOut.headers.join(',').toUpperCase();
assert.ok(headerLine.includes('APPL_NO') && headerLine.includes('CON_ID'));
assert.ok(headerLine.includes('METER INSTALLATION DATE'));
assert.ok(headerLine.includes('REPORT DATE'));

// Old Google Sheet layout stays intact.
const oldHdr = [
  'Region', 'Division', 'CCC', 'CCC_CODE', 'APPL_NO', 'CON_ID', 'FNAME', 'LNAME',
  'LOAD', 'CLASS', 'PHASE', 'WO_ASSIGNEE_TYPE', 'Report Date', 'Meter Installation Date'
];
const oldRows = [[
  'Malda', 'Malda', 'Manikchak', '6611101', 'APPL-OLD-1', 'CON-OLD-1', 'Old', 'Applicant',
  '1000', 'A', 'I', 'Individual', '21/12/2026', '01-01-2026'
]];
const oldOut = H.buildCsv(oldHdr, oldRows, '21/12/2026', {});
assert.strictEqual(oldOut.accepted, 1);
const old = parseCsv(oldOut.csv);
assert.strictEqual(old.rows[0].CCC, 'Manikchak');
assert.strictEqual(old.rows[0].Division, 'Malda');
assert.strictEqual(old.rows[0].Region, 'Malda');
assert.strictEqual(old.rows[0].FNAME, 'Old');
assert.strictEqual(old.rows[0].LNAME, 'Applicant');
assert.strictEqual(old.rows[0]['Meter Installation Date'], '01-01-2026');
assert.strictEqual(old.rows[0].WO_ASSIGNEE_TYPE, 'Individual');

// Excel serial date still becomes dd-mm-yyyy.
assert.strictEqual(H.formatDateCell(46327), '01-11-2026');

console.log('pending MC upload tests passed');
