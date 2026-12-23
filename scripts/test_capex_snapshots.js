'use strict';

/**
 * CAPEX daily trend snapshots must map Cost Centre codes through costcenter.json
 * so the trend reader can keep the offices. Uses fixture rows only.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSV = [
  'Reporting Date,Plant,Project ID,Network,Cost Centre,Vendor,Material Code,Material description,Issued Document,Issued Date,Net Balance Qty,Net Balance Value,Ageing in Days',
  '18.12.2026,6611,11L/DG/24/0016,71409679,C366111080,502263,101011311,ANGLE,7207316369,08.04.2025,0.400,"5,32,91,622.00",619',
  '18.12.2026,6632,11L/AB/25/0014,71837119,C366320000,701690,103011511,FLAT,7209290908,01.09.2026,0.186,"1,58,59,680.00",108'
].join('\n');

function withTempZones(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mzo-capex-snap-'));
  const prev = process.env.MZO_ZONES_DATA_DIR;
  process.env.MZO_ZONES_DATA_DIR = path.join(dir, 'zones');
  try {
    return fn(dir);
  } finally {
    if (prev == null) delete process.env.MZO_ZONES_DATA_DIR;
    else process.env.MZO_ZONES_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function loadSnapshots() {
  const resolved = require.resolve('../vm/nsc_snapshots_vm');
  delete require.cache[resolved];
  return require('../vm/nsc_snapshots_vm');
}

function assertMappedSnapshot(snaps, dir) {
  const rec = snaps.recordSnapshot('malda', 'capex', '2026-12-18', CSV);
  assert.ok(rec.total > 0, 'snapshot total');
  assert.strictEqual(rec.offices, 2);
  const snap = JSON.parse(fs.readFileSync(path.join(dir, 'zones', 'malda', 'trends', 'capex', '2026-12-18.json'), 'utf8'));
  const byCc = Object.create(null);
  snap.working.offices.forEach((o) => { byCc[o.ccc] = o; });
  assert.strictEqual(byCc.C366111080.region, 'Malda');
  assert.strictEqual(byCc.C366111080.division, 'Malda');
  assert.strictEqual(byCc.C366111080.supp, 'FULBARI CCC');
  assert.strictEqual(byCc.C366320000.region, 'Dakshin Dinajpur');
  assert.strictEqual(byCc.C366320000.division, 'Buniadpur');
  const trend = snaps.readZoneTrend('malda', 'capex');
  assert.deepStrictEqual(trend.days, ['2026-12-18']);
  assert.ok(trend.zone.total[0] > 0);
  assert.ok(trend.region.Malda);
  assert.ok(trend.region['Dakshin Dinajpur']);
}

withTempZones((dir) => {
  const snaps = loadSnapshots();
  assertMappedSnapshot(snaps, dir);
});

// When the module is not sitting next to the repo-root JSON, the data/ copy still maps.
const isolated = fs.mkdtempSync(path.join(os.tmpdir(), 'mzo-capex-iso-'));
fs.mkdirSync(path.join(isolated, 'vm'));
fs.mkdirSync(path.join(isolated, 'config'));
fs.mkdirSync(path.join(isolated, 'data'));
fs.copyFileSync(path.join(ROOT, 'vm', 'nsc_snapshots_vm.js'), path.join(isolated, 'vm', 'nsc_snapshots_vm.js'));
fs.copyFileSync(path.join(ROOT, 'config', 'zones.json'), path.join(isolated, 'config', 'zones.json'));
fs.copyFileSync(path.join(ROOT, 'costcenter.json'), path.join(isolated, 'data', 'costcenter.json'));
withTempZones((dir) => {
  const isolatedMod = path.join(isolated, 'vm', 'nsc_snapshots_vm.js');
  delete require.cache[isolatedMod];
  const snaps = require(isolatedMod);
  assertMappedSnapshot(snaps, dir);
});
fs.rmSync(isolated, { recursive: true, force: true });

console.log('test_capex_snapshots: ok');
