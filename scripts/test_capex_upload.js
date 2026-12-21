'use strict';

// Unit tests for lib/mzo_capex_upload.js (Advance to Vendor CAPEX upload CSV).
// Run: node scripts/test_capex_upload.js

const assert = require('assert');
const H = require('../lib/mzo_capex_upload');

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

// Raw Oracle export: one column, pipe-delimited, stats/separator/page headers,
// and the same run repeated once before a second smaller run.
const rawHeader = '|Reporting Date|Plant|Project ID|Network|Cost Centre|Vendor|Material Code|Material description|Issued Document|Issued Date|Net Balance Qty|Net Balance Value|Ageing in Days|0-6 Months|6-9 Months|9-12 Months|12-20 Months|20-24 Months|24-36 Months|36-60 Months|> 60 Months|';
const sep = '|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|';
const data1 = '|18.12.2026    |6632 |11L/AB/25/0014      |000071837119|C366320000 |0000701690|0103011511   |M.S. FLAT 65 X 6MM                      |7209290908     |01.09.2026 |         0.186 |       15,859.68 | 108          |   15,859.68 |        0.00 |        0.00 |        0.00 |       0.00 |       0.00 |        0.00 |        0.00 |';
const data2 = '|18.12.2026    |6611 |11L/DG/24/0016      |000071409679|C366110000 |0000502263|0101011311   |M.S ANGLE 65 X 65 X 6MM.                |7207316369     |08.04.2025 |         0.400 |       32,916.22 | 619          |        0.00 |        0.00 |        0.00 |        0.00 | 32,916.22 |        0.00 |        0.00 |        0.00 |';
const dataDup = data1;
const data3 = '|18.12.2026    |6632 |11L/AB/25/0099      |000071837119|C366320090 |0000701690|0504130432   |GI STAY SET HT(1830X20MM)WRKG LD-7900KG |7209290999     |02.09.2026 |        10.000 |        8,264.28 | 108          |    8,264.28 |        0.00 |        0.00 |        0.00 |       0.00 |       0.00 |        0.00 |        0.00 |';
const run1 = [data1, data1, data2]; // exact duplicate row inside one run stays
const run2 = [data1, data1, data2]; // repeated whole run is skipped
const run3 = [data3];
const lines = [];
lines.push('---------------------------');
lines.push('|Data statistics|Number of|');
lines.push('|Records passed |   3|');
lines.push('---------------------------');
lines.push(sep);
lines.push(rawHeader);
lines.push(sep);
run1.forEach((l) => lines.push(l));
lines.push('|Data statistics|Number of|');
lines.push('|Records passed |   3|');
lines.push(sep);
lines.push(rawHeader);
lines.push(sep);
run2.forEach((l) => lines.push(l));
lines.push('|Data statistics|Number of|');
lines.push('|Records passed |    1|');
lines.push(sep);
lines.push(rawHeader);
lines.push(sep);
run3.forEach((l) => lines.push(l));

const rawAoa = lines.map((l) => [l]);
const rawOut = H.buildCsv(rawAoa, { headerRow: 5 });
assert.strictEqual(rawOut.format, 'oracle_raw');
assert.strictEqual(rawOut.rowsRead, 7);
assert.strictEqual(rawOut.rowsAccepted, 4);
assert.strictEqual(rawOut.duplicateRunsDropped, 1);
assert.strictEqual(rawOut.duplicateRowsSkipped, 3);
assert.strictEqual(rawOut.rowsRejected, 0);
assert.strictEqual(rawOut.reportDate, '18.12.2026');
assert.strictEqual(rawOut.reportDateIso, '2026-12-18');
assert.deepStrictEqual(rawOut.headers, H.OUT_HEADERS);
assert.strictEqual(rawOut.csv.split('\n').length, 5);

const raw = parseCsv(rawOut.csv);
assert.strictEqual(raw.rows.length, 4);
const r0 = raw.rows[0];
assert.strictEqual(r0['Reporting Date'], '18.12.2026');
assert.strictEqual(r0['Plant'], '6632');
assert.strictEqual(r0['Project ID'], '11L/AB/25/0014');
assert.strictEqual(r0['Network'], '71837119');
assert.strictEqual(r0['Cost Centre'], 'C366320000');
assert.strictEqual(r0['Vendor'], '701690');
assert.strictEqual(r0['Material Code'], '103011511');
assert.strictEqual(r0['Material description'], 'M.S. FLAT 65 X 6MM');
assert.strictEqual(r0['Issued Document'], '7209290908');
assert.strictEqual(r0['Issued Date'], '01.09.2026');
assert.strictEqual(r0['Net Balance Qty'], '0.186');
assert.strictEqual(r0['Net Balance Value'], '15859.68');
assert.strictEqual(r0['Ageing in Days'], '108');
// Internal duplicate row was kept.
assert.strictEqual(raw.rows[1]['Material Code'], '103011511');
assert.strictEqual(raw.rows[2]['Vendor'], '502263');
assert.strictEqual(raw.rows[2]['Net Balance Value'], '32916.22');
assert.strictEqual(raw.rows[3]['Material description'], 'GI STAY SET HT(1830X20MM)WRKG LD-7900KG');
assert.strictEqual(H.countRows(rawAoa, { headerRow: 5 }), 4);

// Older 13-column table layout still works.
const oldAoa = [
  ['Reporting Date', 'Plant', 'Project ID', 'Network', 'Cost Centre', 'Vendor', 'Material Code', 'Material description', 'Issued Document', 'Issued Date', 'Net Balance Qty', 'Net Balance Value', 'Ageing in Days'],
  ['30.10.2026', '6621', '11L/AB/25/0011', '71805180', 'C366210000', '507983', '504053241', '11KV O/D HS Ter.Jt.FOR(1x95SQ MM)ABC', '7209421072', '01.10.2026', '6', '11,682.00', '29'],
  ['', '', '', '', '', '', '', '', '', '', '', '', '']
];
const oldOut = H.buildCsv(oldAoa);
assert.strictEqual(oldOut.format, 'table');
assert.strictEqual(oldOut.rowsRead, 1);
assert.strictEqual(oldOut.rowsAccepted, 1);
assert.strictEqual(oldOut.rowsRejected, 0);
assert.strictEqual(oldOut.reportDate, '30.10.2026');
const old = parseCsv(oldOut.csv);
assert.strictEqual(old.rows[0]['Vendor'], '507983');
assert.strictEqual(old.rows[0]['Net Balance Value'], '11682.00');

// Missing required columns fail clearly.
assert.throws(() => H.buildCsv([['Plant', 'Vendor'], ['6632', '701690']]), /no header row/i);

console.log('CAPEX upload tests passed');
