#!/usr/bin/env node
'use strict';
/**
 * Push DbVisualizer Unbilled Consumers CSV export(s) to the published Google Sheet
 * via the lib/unbilled_upload.gs Web App.
 *
 * Accepts either:
 *   1) Pre-grouped summary CSV (from scripts/unbilled_summary_dbvis.sql):
 *        npm run sync:unbilled -- C:\MZO_Exports\unbilled_summary.csv
 *   2) Raw exports from ISUDATA.CURR_MON_UNBIL_REPORT / CURR_3MON_UNBIL_REPORT:
 *        npm run sync:unbilled -- --monthly C:\MZO_Exports\mon.csv --quarterly C:\MZO_Exports\qtr.csv
 *
 * Required env vars:
 *   UNBILLED_SHEET_SCRIPT_URL  (Apps Script Web App URL)
 *   UNBILLED_SHEET_SECRET      (matches UNBILLED_SECRET Script Property)
 *
 * Optional:
 *   --out <path.csv>           Write the normalized summary CSV locally (and skip upload if --dry-run)
 *   --dry-run                  Summarize and print stats without posting to Google Sheets
 */

const fs = require('fs');
const path = require('path');

function parseCsvLine(line) {
  if (line.indexOf('"') === -1) return line.split(',').map((s) => s.trim());
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
    } else if (ch === ',' && !inQ) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function readCsvFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((h) => h.toUpperCase());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseCsvLine(lines[i]);
    if (vals.length !== headers.length) continue;
    const obj = {};
    for (let k = 0; k < headers.length; k++) obj[headers[k]] = vals[k];
    rows.push(obj);
  }
  return rows;
}

function normClass(raw) {
  const s = String(raw || '').trim();
  const u = s.toUpperCase();
  if (!u) return 'Misc';
  if (u === 'D' || u === 'DOM' || u.startsWith('DOMESTIC')) return 'Dom';
  if (u === 'C' || u === 'COM' || u.startsWith('COMMERCIAL')) return 'Com';
  if (u === 'I' || u === 'IND' || u.startsWith('INDUSTRIAL')) return 'Ind';
  if (u === 'A' || u === 'AGRI' || u.startsWith('AGRI')) return 'Agri';
  return s;
}

function normCycle(raw, fallback) {
  const u = String(raw || fallback || '').trim().toUpperCase();
  if (u.includes('3MON') || u.includes('QUART') || u.includes('QTR')) return 'Quarterly';
  if (u.includes('MON')) return 'Monthly';
  return fallback || 'Monthly';
}

function pick(row, keys) {
  for (const k of keys) {
    if (row[k] != null && String(row[k]).trim() !== '') return String(row[k]).trim();
  }
  return '';
}

function todayDmy() {
  const d = new Date();
  return [
    String(d.getDate()).padStart(2, '0'),
    String(d.getMonth() + 1).padStart(2, '0'),
    d.getFullYear()
  ].join('-');
}

function aggregate(inputs) {
  const buckets = new Map();
  let reportDate = '';
  let inputRows = 0;

  for (const { rows, defaultCycle } of inputs) {
    for (const r of rows) {
      inputRows++;
      const ccc = pick(r, ['CCC_CODE', 'OFFICE_CODE', 'SUPP_OFF_CODE', 'CCC']);
      if (!ccc || !ccc.startsWith('66')) continue;
      const cycle = normCycle(pick(r, ['BILL_CYCLE', 'CYCLE', 'BILL_TYPE']), defaultCycle);
      const cls = normClass(pick(r, ['BASE_CLASS', 'CLASS', 'CONN_CLASS', 'TARIFF_CLASS', 'CATEGORY']));
      const cntRaw = pick(r, ['UNBILLED_COUNT', 'COUNT', 'CNT', 'TOTAL']);
      const cnt = cntRaw !== '' ? (parseInt(cntRaw.replace(/,/g, ''), 10) || 0) : 1;
      if (cnt <= 0) continue;
      const rd = pick(r, ['REPORT_DATE', 'AS_ON', 'DATE']);
      if (rd && !reportDate) reportDate = rd;

      const key = `${ccc}|${cycle}|${cls}`;
      buckets.set(key, (buckets.get(key) || 0) + cnt);
    }
  }

  if (!reportDate) reportDate = todayDmy();
  const outRows = Array.from(buckets.entries())
    .map(([key, count]) => {
      const [ccc, cycle, cls] = key.split('|');
      return { ccc, cycle, cls, count, reportDate };
    })
    .sort((a, b) => a.ccc.localeCompare(b.ccc) || a.cycle.localeCompare(b.cycle) || a.cls.localeCompare(b.cls));

  const esc = (v) => {
    const s = String(v == null ? '' : v);
    return /[,"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csvLines = ['CCC_CODE,BILL_CYCLE,BASE_CLASS,UNBILLED_COUNT,REPORT_DATE'];
  let monTotal = 0, qtrTotal = 0;
  for (const r of outRows) {
    if (r.cycle === 'Quarterly') qtrTotal += r.count;
    else monTotal += r.count;
    csvLines.push([r.ccc, r.cycle, r.cls, r.count, r.reportDate].map(esc).join(','));
  }

  return {
    csv: csvLines.join('\n'),
    inputRows,
    summaryRows: outRows.length,
    monTotal,
    qtrTotal,
    reportDate
  };
}

async function main() {
  const args = process.argv.slice(2);
  let summaryFile = '';
  let monthlyFile = '';
  let quarterlyFile = '';
  let outFile = '';
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--monthly' && args[i + 1]) monthlyFile = args[++i];
    else if (a === '--quarterly' && args[i + 1]) quarterlyFile = args[++i];
    else if (a === '--out' && args[i + 1]) outFile = args[++i];
    else if (a === '--dry-run') dryRun = true;
    else if (!a.startsWith('--') && !summaryFile) summaryFile = a;
  }

  const inputs = [];
  if (summaryFile) inputs.push({ rows: readCsvFile(path.resolve(summaryFile)), defaultCycle: 'Monthly' });
  if (monthlyFile) inputs.push({ rows: readCsvFile(path.resolve(monthlyFile)), defaultCycle: 'Monthly' });
  if (quarterlyFile) inputs.push({ rows: readCsvFile(path.resolve(quarterlyFile)), defaultCycle: 'Quarterly' });

  if (!inputs.length) {
    console.error('Usage:\n  npm run sync:unbilled -- <summary.csv>\n  npm run sync:unbilled -- --monthly <mon.csv> --quarterly <qtr.csv>');
    process.exit(1);
  }

  const result = aggregate(inputs);
  console.log(`[sync:unbilled] read=${result.inputRows} -> summaryRows=${result.summaryRows} (Monthly=${result.monTotal}, Quarterly=${result.qtrTotal}, ReportDate=${result.reportDate})`);

  if (!result.summaryRows) {
    console.error('[sync:unbilled] No Malda Zone (66*) rows found. Check CCC_CODE column.');
    process.exit(1);
  }

  if (outFile) {
    fs.writeFileSync(path.resolve(outFile), result.csv, 'utf8');
    console.log(`[sync:unbilled] wrote local CSV: ${path.resolve(outFile)}`);
  }

  if (dryRun) return;

  const url = String(process.env.UNBILLED_SHEET_SCRIPT_URL || '').trim();
  const secret = String(process.env.UNBILLED_SHEET_SECRET || '').trim();
  if (!url || !secret) {
    console.error('[sync:unbilled] Set UNBILLED_SHEET_SCRIPT_URL and UNBILLED_SHEET_SECRET (or pass --out <file.csv> --dry-run to generate a CSV for manual paste).');
    process.exit(1);
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ secret, csv: result.csv }),
    redirect: 'follow'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status !== 'success') {
    throw new Error(data.error || `Apps Script HTTP ${res.status}`);
  }
  console.log(`[sync:unbilled] published ${data.rows} rows to Google Sheet at ${data.updatedAt}`);
}

main().catch((err) => {
  console.error('[sync:unbilled] FAILED:', err.message);
  process.exit(1);
});
