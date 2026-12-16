'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const engine = require('../vm/zone_snapshot_engine');

function readGzLines(filePath) {
  const txt = zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8').trim();
  return txt.split(/\r?\n/);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mzo-zone-engine-'));
  try {
    // 1. Build a 2-zone test config (real malda + synthetic zone2) to verify multi-zone retrofitability
    const realCfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'zones.json'), 'utf8'));
    realCfg.zones.zone2 = {
      id: 'zone2',
      name: 'Siliguri Zone',
      shortName: 'SZO',
      codePrefix: '77',
      regions: {
        Siliguri: {
          prefix: '771',
          divisions: {
            Siliguri: {
              prefix: '7711',
              cccs: [
                { name: 'Matigara', codes: ['7711101'] },
                { name: 'Naxalbari', codes: ['7711102'] }
              ]
            }
          }
        }
      }
    };
    const cfgPath = path.join(tmpDir, 'zones.json');
    fs.writeFileSync(cfgPath, JSON.stringify(realCfg), 'utf8');
    const dataDir = path.join(tmpDir, 'zones-data');

    // 2. Full single-zone ingest (all 7 Malda divisions represented)
    const fullMaldaCsv = [
      'CCC_CODE,CONSUMER_ID,AMOUNT',
      '6611101,C1,100',
      '6611102,C2,200',
      '6612101,C3,300',
      '6613101,C4,400',
      '6621101,C5,500',
      '6622101,C6,600',
      '6631101,C7,700',
      '6632101,C8,800'
    ].join('\n');

    const r1 = await engine.ingestDataset({
      dataset: 'unbilled_test',
      csv: fullMaldaCsv,
      reportDate: '16-12-2026',
      configPath: cfgPath,
      dataDir,
      replaceScope: 'zone'
    });
    assert.strictEqual(r1.detectedScope, 'zone');
    assert.strictEqual(r1.zones.malda.rowsTotal, 8);
    assert.strictEqual(r1.unmappedRows, 0);

    const maldaGz = path.join(dataDir, 'malda', 'unbilled_test.csv.gz');
    assert.ok(fs.existsSync(maldaGz), 'malda .csv.gz created');
    assert.strictEqual(readGzLines(maldaGz).length, 9);

    // 3. CCC-wise scoped merge: update ONLY 6611101 (Manikchak), preserve all other 7 rows
    const cccUpdateCsv = [
      'CCC_CODE,CONSUMER_ID,AMOUNT',
      '6611101,C1_NEW_A,150',
      '6611101,C1_NEW_B,175'
    ].join('\n');

    const r2 = await engine.ingestDataset({
      dataset: 'unbilled_test',
      csv: cccUpdateCsv,
      reportDate: '16-12-2026',
      configPath: cfgPath,
      dataDir
    });
    assert.strictEqual(r2.detectedScope, 'ccc');
    assert.strictEqual(r2.zones.malda.rowsReplaced, 1);
    assert.strictEqual(r2.zones.malda.rowsKept, 7);
    assert.strictEqual(r2.zones.malda.rowsTotal, 9);
    const linesAfterCcc = readGzLines(maldaGz);
    assert.ok(linesAfterCcc.some((l) => l.includes('C2,200')), 'sibling CCC 6611102 preserved');
    assert.ok(!linesAfterCcc.some((l) => l.includes('C1,100')), 'old 6611101 row replaced');
    assert.ok(linesAfterCcc.some((l) => l.includes('C1_NEW_B,175')), 'new 6611101 row added');

    // 4. Division-wise scoped merge: upload division-level rows for Malda division (no CCC code) -> replaces 6611101 & 6611102, keeps other 6 divisions
    const divUpdateCsv = [
      'DIVISION,CONSUMER_ID,AMOUNT',
      'Malda,DIV_MALDA_1,999'
    ].join('\n');
    const r3 = await engine.ingestDataset({
      dataset: 'unbilled_test',
      csv: divUpdateCsv,
      reportDate: '16-12-2026',
      configPath: cfgPath,
      dataDir
    });
    assert.strictEqual(r3.detectedScope, 'division');
    assert.strictEqual(r3.zones.malda.rowsReplaced, 3); // 2 Manikchak + 1 Golapganj
    assert.strictEqual(r3.zones.malda.rowsKept, 6);
    assert.strictEqual(r3.zones.malda.rowsTotal, 7);

    // 5. Combined Multi-Zone ingest: rows for both malda (CCC 6612101) and zone2 (both CCCs of Siliguri)
    const multiZoneCsv = [
      'CCC_CODE,CONSUMER_ID,AMOUNT',
      '6612101,CHANCHAL_NEW,333',
      '7711101,SZO_1,111',
      '7711102,SZO_2,222',
      '9999999,UNKNOWN_OFFICE,0'
    ].join('\n');
    const r4 = await engine.ingestDataset({
      dataset: 'unbilled_test',
      csv: multiZoneCsv,
      reportDate: '16-12-2026',
      configPath: cfgPath,
      dataDir
    });
    assert.strictEqual(r4.detectedScope, 'multi-zone');
    assert.strictEqual(r4.unmappedRows, 1);
    assert.strictEqual(r4.zones.malda.scope, 'ccc');
    assert.strictEqual(r4.zones.malda.rowsReplaced, 1);
    assert.strictEqual(r4.zones.malda.rowsTotal, 7);
    assert.strictEqual(r4.zones.zone2.scope, 'zone');
    assert.strictEqual(r4.zones.zone2.rowsTotal, 2);

    // 6. Verify atomic manifest.json for both zones
    const mMalda = engine.readZoneManifest('malda', dataDir);
    const mZone2 = engine.readZoneManifest('zone2', dataDir);
    assert.strictEqual(mMalda.datasets.unbilled_test.rows, 7);
    assert.strictEqual(mMalda.datasets.unbilled_test.lastScope, 'ccc');
    assert.strictEqual(mZone2.datasets.unbilled_test.rows, 2);
    assert.strictEqual(mZone2.datasets.unbilled_test.lastScope, 'zone');

    // 7. Dry-run preview does not mutate files
    const prev = await engine.previewDataset({ csv: multiZoneCsv, configPath: cfgPath });
    assert.strictEqual(prev.detectedScope, 'multi-zone');
    assert.strictEqual(prev.zones.malda.incomingRows, 1);
    assert.strictEqual(prev.zones.zone2.incomingRows, 2);

    console.log('zone_snapshot_engine tests passed (zone, ccc, division, multi-zone, manifest, preview)');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
