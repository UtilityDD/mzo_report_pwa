#!/usr/bin/env node
'use strict';

/**
 * Stream-aggregates a raw Docket completion export (CSV or TSV, even 100MB+)
 * into a tiny FY x Month x CCC x Category x Problem Type summary (.csv.gz).
 * ZERO consumer IDs or docket numbers are kept.
 *
 * Usage:
 *   node scripts/build_docket_kpi.js <input.csv> [output.csv.gz]
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');
const Kpi = require('../lib/mzo_docket_kpi');

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath || !fs.existsSync(inputPath)) {
    console.error('Usage: node scripts/build_docket_kpi.js <input.csv> [output.csv.gz]');
    process.exit(1);
  }
  const outputPath = process.argv[3] || path.join(path.dirname(inputPath), 'docket_kpi.csv.gz');

  const agg = Kpi.createAggregator();
  const rl = readline.createInterface({
    input: fs.createReadStream(inputPath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  });

  let lineNo = 0;
  let delim = ',';
  let idx = null;
  for await (const line of rl) {
    if (!line) continue;
    lineNo++;
    if (lineNo === 1) {
      delim = Kpi.detectDelimiter(line);
      idx = agg.indexColumns(Kpi.splitLine(line, delim));
      if (idx.ccc < 0 || idx.crn < 0 || idx.close < 0) {
        console.error('Missing required headers (ccc_code, doc_crn_dt, doc_close_dt).');
        process.exit(1);
      }
      continue;
    }
    agg.addRow(Kpi.splitLine(line, delim), idx);
  }

  const res = agg.finalize();
  const csv = Kpi.buildCsv(res.rows);
  const gz = zlib.gzipSync(Buffer.from(csv, 'utf8'));
  fs.writeFileSync(outputPath, gz);

  let tot = 0, closed = 0, sumMins = 0, tech = 0, nonTech = 0;
  for (const r of res.rows) {
    tot += r.TOTAL;
    closed += r.CLOSED;
    sumMins += r.SUM_MINS;
    if (r.CATEGORY === 'TECH') tech += r.TOTAL;
    else nonTech += r.TOTAL;
  }

  console.log('Input rows:', res.meta.totalRows);
  console.log('Summary rows:', res.rows.length, '| FYs:', res.fys.join(', '));
  console.log('Output:', outputPath, `(${(gz.length / 1024).toFixed(1)} KB gzipped, ${(csv.length / 1024).toFixed(1)} KB raw)`);
  console.log('Totals:', { total: tot, closed, tech, nonTech, avgTime: Kpi.formatDuration(closed ? sumMins / closed : 0), negativeDuration: res.meta.negativeDuration, missingClose: res.meta.missingClose });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
