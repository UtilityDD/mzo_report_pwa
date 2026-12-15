#!/usr/bin/env node
'use strict';
/**
 * Streaming SAP Unbilled Report Processor (handles 8,00,000+ consumer rows).
 *
 * Reads all *.txt / *.TXT files in the input folder (default: E:\Codes\MZO Data Hub\Unbilled Report)
 * and maps 2-char Portion prefix -> 7-digit CCC code using OFFICE CODE DEATILS.xlsx (Sheet1).
 *
 * Business rules:
 *   - CCC: first 2 chars of Portion -> BILL OFF CD in OFFICE CODE DEATILS.xlsx -> CCC CODE
 *   - Cycle: last 3 chars of Portion -> QPR = Quarterly, MPR = Monthly
 *   - Class: Tariff Type (Dom, Com, Ind, Agri, Misc)
 *   - Smart Meter: Meter Number starting with IJ, IL, IT, PP
 *   - Status:
 *       Billing Doc No. blank AND Invoice No. blank -> Unbilled
 *       Billing Doc No. present AND Invoice No. blank -> Needs Attention
 *       Invoice No. present -> Billed (excluded from unbilled totals)
 *
 * Outputs (in <inputDir>\Output\):
 *   1. Unbilled_Summary_Upload.csv           (tiny CSV for upload.html -> MZO Reports UI)
 *   2. Unbilled_Summary_CCC.csv              (CCC-wise pivot summary for WhatsApp / Excel)
 *   3. Division_Wise\<Division>_Unbilled.csv (streamed consumer-wise unbilled per division)
 *   4. Needs_Attention\<Division>_Needs_Attention.csv + ALL_Needs_Attention.csv
 *   5. Unbilled_Detail_Under1000.csv         (consumer-wise rows ONLY for CCCs with <1000 unbilled, for UI drill-down)
 *   6. Validation_Alerts.txt                 (missing CCCs, missing divisions, missing Qtr/Mon, abnormal vs previous day)
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');

const DEFAULT_INPUT_DIR = 'E:\\Codes\\MZO Data Hub\\Unbilled Report';
const SMART_PREFIX_RE = /^(IJ|IL|IT|PP)/i;
const DRILLDOWN_CCC_LIMIT = 1000;
const ABNORMAL_PCT_THRESHOLD = 0.30; // 30% change vs previous run
const ABNORMAL_MIN_DELTA = 50;

const DIV_PREFIX_MAP = {
  '6611': { division: 'Malda', region: 'Malda' },
  '6612': { division: 'Chanchal', region: 'Malda' },
  '6613': { division: 'Gazole', region: 'Malda' },
  '6621': { division: 'Raiganj', region: 'Raiganj' },
  '6622': { division: 'Islampur', region: 'Raiganj' },
  '6631': { division: 'Balurghat', region: 'Balurghat' },
  '6632': { division: 'Buniadpur', region: 'Balurghat' }
};

function divRegionOfCode(cccCode) {
  const s = String(cccCode || '').trim();
  const hit = DIV_PREFIX_MAP[s.slice(0, 4)];
  return hit || { division: 'Unknown', region: 'Unknown' };
}

function csvEsc(v) {
  const s = String(v == null ? '' : v);
  return /[,"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function safeFileName(name) {
  return String(name || 'Unknown').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Unknown';
}

function normClass(raw) {
  const u = String(raw || '').trim().toUpperCase();
  if (!u) return 'Misc';
  if (u === 'D' || u.startsWith('DOM')) return 'Dom';
  if (u === 'C' || u.startsWith('COM')) return 'Com';
  if (u === 'I' || u.startsWith('IND')) return 'Ind';
  if (u === 'A' || u.startsWith('AGRI')) return 'Agri';
  return 'Misc';
}

function parseOfficeMappingXlsx(xlsxPath) {
  if (!fs.existsSync(xlsxPath)) {
    throw new Error('Office mapping Excel not found: ' + xlsxPath);
  }
  // Use PowerShell ZipFile with FileShare.ReadWrite copy so it works even if open in Excel.
  const psScript = `
    $src = '${xlsxPath.replace(/'/g, "''")}'
    $tmp = [System.IO.Path]::GetTempFileName() + '.xlsx'
    $fsIn = [System.IO.File]::Open($src, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    $fsOut = [System.IO.File]::Create($tmp)
    $fsIn.CopyTo($fsOut); $fsIn.Close(); $fsOut.Close()
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($tmp)
    $ss = @()
    $ssE = $zip.GetEntry('xl/sharedStrings.xml')
    if ($ssE) { $sr = New-Object System.IO.StreamReader($ssE.Open()); [xml]$x = $sr.ReadToEnd(); $sr.Close(); foreach ($si in $x.sst.si) { $ss += $si.InnerText } }
    $shE = $zip.GetEntry('xl/worksheets/sheet1.xml')
    $sr = New-Object System.IO.StreamReader($shE.Open()); [xml]$sx = $sr.ReadToEnd(); $sr.Close()
    $out = @()
    foreach ($row in $sx.worksheet.sheetData.row) {
      $vals = @{}
      foreach ($c in $row.c) {
        $col = ($c.r -replace '[0-9]','')
        $v = $c.v
        if ($c.t -eq 's' -and $v -ne $null) { $v = $ss[[int]$v] }
        $vals[$col] = [string]$v
      }
      $out += ($vals['A'] + "\`t" + $vals['B'] + "\`t" + $vals['C'])
    }
    $zip.Dispose()
    Remove-Item -Force $tmp -ErrorAction SilentlyContinue
    $out -join "\`n"
  `;
  const raw = execFileSync('powershell', ['-NoProfile', '-Command', psScript], { encoding: 'utf8' });
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  const byTwoChar = new Map();
  const expectedCccs = new Map();
  for (let i = 1; i < lines.length; i++) {
    const [cccCodeRaw, billOffRaw, officeNameRaw] = lines[i].split('\t');
    const cccCode = String(cccCodeRaw || '').trim();
    const billOff = String(billOffRaw || '').trim().toUpperCase();
    const officeName = String(officeNameRaw || '').trim()
      .replace(/\s*CUSTOMER CARE CENT(ER|RE)\s*$/i, '')
      .trim();
    if (!cccCode || !billOff) continue;
    const isCcc = /^66\d{5}$/.test(cccCode) && !cccCode.endsWith('000');
    const dr = divRegionOfCode(cccCode);
    const info = { cccCode, billOff, officeName: officeName || cccCode, isCcc, division: dr.division, region: dr.region };
    byTwoChar.set(billOff, info);
    if (isCcc) expectedCccs.set(cccCode, info);
  }
  return { byTwoChar, expectedCccs };
}

function createWriterPool(dirPath, headerLine) {
  fs.mkdirSync(dirPath, { recursive: true });
  const streams = new Map();
  return {
    write(key, line) {
      let s = streams.get(key);
      if (!s) {
        const fp = path.join(dirPath, key);
        s = fs.createWriteStream(fp, { encoding: 'utf8' });
        s.write(headerLine + '\n');
        streams.set(key, s);
      }
      s.write(line + '\n');
    },
    async closeAll() {
      const promises = [];
      for (const s of streams.values()) {
        promises.push(new Promise((resolve) => s.end(resolve)));
      }
      await Promise.all(promises);
    }
  };
}

async function processTxtFile(filePath, ctx) {
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  });

  let colIdx = null;
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;

    // Extract SAP report execution date and MR period from header lines
    if (!colIdx) {
      const mExec = line.match(/Report Execution Date:\s*([0-9./-]+)/i);
      if (mExec && !ctx.reportDate) ctx.reportDate = mExec[1].replace(/\./g, '-');
      const mMr = line.match(/Scheduled MR Date from\s+([0-9./-]+)\s+to\s+([0-9./-]+)/i);
      if (mMr && !ctx.mrPeriod) ctx.mrPeriod = `${mMr[1]} to ${mMr[2]}`;

      if (line.startsWith('|') && /Portion/i.test(line) && /Tariff Type/i.test(line)) {
        const cols = line.split('|').slice(1, -1).map((c) => c.trim().toUpperCase());
        colIdx = {
          portion: cols.findIndex((c) => c === 'PORTION'),
          tariff: cols.findIndex((c) => c.includes('TARIFF')),
          conId: cols.findIndex((c) => c.includes('CONTRACT ACCOUNT')),
          instNo: cols.findIndex((c) => c.includes('INSTALLATION')),
          name: cols.findIndex((c) => c === 'NAME'),
          address: cols.findIndex((c) => c === 'ADDRESS'),
          meterNo: cols.findIndex((c) => c.includes('METER NUMBER')),
          mrStat: cols.findIndex((c) => c.includes('METER READING STATUS')),
          billDoc: cols.findIndex((c) => c.includes('BILLING DOC')),
          invNo: cols.findIndex((c) => c.includes('INVOICE NO')),
          plannedMr: cols.findIndex((c) => c.includes('PLANNED MR')),
          mrDate: cols.findIndex((c) => c === 'METER READING DATE'),
          mrNote: cols.findIndex((c) => c.includes('MR NOTE'))
        };
      }
      continue;
    }

    if (!line.startsWith('|') || /^\|-+\|$/.test(line)) continue;
    const parts = line.split('|').slice(1, -1);
    if (parts.length < 10) continue;

    const get = (idx) => (idx >= 0 && idx < parts.length ? parts[idx].trim() : '');
    const portion = get(colIdx.portion).toUpperCase();
    if (!portion || portion === 'PORTION' || portion.startsWith('*')) continue;

    const conId = get(colIdx.conId);
    const instNo = get(colIdx.instNo);
    const dedupKey = conId || instNo;
    if (dedupKey) {
      if (ctx.seenConsumers.has(dedupKey)) {
        ctx.duplicateCount++;
        continue;
      }
      ctx.seenConsumers.add(dedupKey);
    }

    ctx.totalRows++;
    const off2 = portion.slice(0, 2);
    const suffix3 = portion.slice(-3);
    const cycle = suffix3 === 'QPR' ? 'Quarterly' : (suffix3 === 'MPR' ? 'Monthly' : 'Other');
    const tariffRaw = get(colIdx.tariff);
    const baseClass = normClass(tariffRaw);
    const meterNo = get(colIdx.meterNo);
    const isSmart = SMART_PREFIX_RE.test(meterNo);
    const billDoc = get(colIdx.billDoc);
    const invNo = get(colIdx.invNo);

    const mapped = ctx.officeMap.byTwoChar.get(off2);
    if (!mapped) {
      ctx.unmappedPrefixes.set(off2, (ctx.unmappedPrefixes.get(off2) || 0) + 1);
    }
    const cccCode = mapped ? mapped.cccCode : ('UNMAPPED_' + off2);
    const cccName = mapped ? mapped.officeName : off2;
    const division = mapped ? mapped.division : 'Unknown';
    const region = mapped ? mapped.region : 'Unknown';

    ctx.presentCccs.add(cccCode);
    if (division !== 'Unknown') ctx.presentDivisions.add(division);
    if (!ctx.cyclesByCcc.has(cccCode)) ctx.cyclesByCcc.set(cccCode, new Set());
    ctx.cyclesByCcc.get(cccCode).add(cycle);
    ctx.presentCycles.add(cycle);

    // Status classification
    let status = 'Billed';
    if (!invNo) {
      status = billDoc ? 'Needs Attention' : 'Unbilled';
    }
    if (status === 'Billed') {
      ctx.billedCount++;
      continue;
    }

    const isNeedsAttn = status === 'Needs Attention';
    if (isNeedsAttn) ctx.needsAttentionTotal++;
    else ctx.unbilledTotal++;
    if (isSmart) ctx.smartUnbilledTotal++;

    // Aggregate summary bucket: CCC_CODE | BILL_CYCLE | BASE_CLASS | SMART_FLAG
    const sumKey = `${cccCode}|${cycle}|${baseClass}|${isSmart ? 'Smart' : 'Non-Smart'}`;
    let bucket = ctx.summaryBuckets.get(sumKey);
    if (!bucket) {
      bucket = { cccCode, cccName, division, region, cycle, baseClass, smartFlag: isSmart ? 'Smart' : 'Non-Smart', unbilled: 0, needsAttn: 0 };
      ctx.summaryBuckets.set(sumKey, bucket);
    }
    if (isNeedsAttn) bucket.needsAttn++;
    else bucket.unbilled++;

    ctx.cccTotals.set(cccCode, (ctx.cccTotals.get(cccCode) || 0) + 1);

    const detailRow = [
      cccCode, cccName, division, portion, cycle, tariffRaw, baseClass,
      conId, instNo, get(colIdx.name), meterNo, isSmart ? 'Smart' : 'Non-Smart',
      status, billDoc, invNo, get(colIdx.plannedMr), get(colIdx.mrDate), get(colIdx.mrStat), get(colIdx.mrNote)
    ].map(csvEsc).join(',');

    // Stream directly to Division-wise unbilled CSV
    ctx.divWriters.write(`${safeFileName(division)}_Unbilled.csv`, detailRow);

    // Stream Needs Attention rows to Division-wise + ALL CSV
    if (isNeedsAttn) {
      ctx.attnWriters.write(`${safeFileName(division)}_Needs_Attention.csv`, detailRow);
      ctx.attnWriters.write('ALL_Needs_Attention.csv', detailRow);
    }

    // Keep in-memory drill-down sample ONLY while CCC count stays <= DRILLDOWN_CCC_LIMIT
    if (!ctx.overLimitCccs.has(cccCode)) {
      let arr = ctx.drilldownByCcc.get(cccCode);
      if (!arr) { arr = []; ctx.drilldownByCcc.set(cccCode, arr); }
      if (arr.length < DRILLDOWN_CCC_LIMIT) {
        arr.push(detailRow);
      } else {
        // Exceeded 1000 -> drop from in-memory drilldown to keep RAM tiny
        ctx.drilldownByCcc.delete(cccCode);
        ctx.overLimitCccs.add(cccCode);
      }
    }
  }
}

async function main() {
  const inputDir = path.resolve(process.argv[2] || DEFAULT_INPUT_DIR);
  const outDir = path.join(inputDir, 'Output');
  const stateFile = path.join(outDir, '.state', 'history_prev_run.json');
  const xlsxPath = path.join(inputDir, 'OFFICE CODE DEATILS.xlsx');

  if (!fs.existsSync(inputDir)) {
    throw new Error('Input folder not found: ' + inputDir);
  }

  const officeMap = parseOfficeMappingXlsx(xlsxPath);
  const txtFiles = fs.readdirSync(inputDir)
    .filter((f) => /\.txt$/i.test(f))
    .sort()
    .map((f) => path.join(inputDir, f));

  if (!txtFiles.length) {
    throw new Error('No .TXT files found in ' + inputDir);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const detailHeader = 'CCC_CODE,CCC_NAME,DIVISION,PORTION,BILL_CYCLE,TARIFF_TYPE,BASE_CLASS,CON_ID,INST_NO,NAME,METER_NO,METER_TYPE,STATUS,BILLING_DOC_NO,INVOICE_NO,PLANNED_MR_DATE,MR_DATE,MR_STATUS,MR_NOTE';
  const divWriters = createWriterPool(path.join(outDir, 'Division_Wise'), detailHeader);
  const attnWriters = createWriterPool(path.join(outDir, 'Needs_Attention'), detailHeader);

  const ctx = {
    officeMap,
    reportDate: '',
    mrPeriod: '',
    totalRows: 0,
    duplicateCount: 0,
    billedCount: 0,
    unbilledTotal: 0,
    needsAttentionTotal: 0,
    smartUnbilledTotal: 0,
    seenConsumers: new Set(),
    presentCccs: new Set(),
    presentDivisions: new Set(),
    presentCycles: new Set(),
    cyclesByCcc: new Map(),
    unmappedPrefixes: new Map(),
    summaryBuckets: new Map(),
    cccTotals: new Map(),
    drilldownByCcc: new Map(),
    overLimitCccs: new Set(),
    divWriters,
    attnWriters
  };

  const t0 = Date.now();
  for (const fp of txtFiles) {
    await processTxtFile(fp, ctx);
  }
  await divWriters.closeAll();
  await attnWriters.closeAll();

  const todayDmy = [
    String(new Date().getDate()).padStart(2, '0'),
    String(new Date().getMonth() + 1).padStart(2, '0'),
    new Date().getFullYear()
  ].join('-');
  const reportDate = ctx.reportDate || todayDmy;

  // 1. Write UI Upload Summary CSV (Unbilled_Summary_Upload.csv)
  const uploadLines = ['CCC_CODE,BILL_CYCLE,BASE_CLASS,SMART_FLAG,UNBILLED_COUNT,NEEDS_ATTENTION_COUNT,REPORT_DATE,MR_PERIOD'];
  const sortedBuckets = Array.from(ctx.summaryBuckets.values()).sort((a, b) =>
    a.cccCode.localeCompare(b.cccCode) || a.cycle.localeCompare(b.cycle) || a.baseClass.localeCompare(b.baseClass) || a.smartFlag.localeCompare(b.smartFlag)
  );
  for (const b of sortedBuckets) {
    uploadLines.push([
      b.cccCode, b.cycle, b.baseClass, b.smartFlag,
      b.unbilled, b.needsAttn, reportDate, ctx.mrPeriod
    ].map(csvEsc).join(','));
  }
  fs.writeFileSync(path.join(outDir, 'Unbilled_Summary_Upload.csv'), uploadLines.join('\n'), 'utf8');

  // 2. Write CCC-wise Pivot Summary CSV (Unbilled_Summary_CCC.csv)
  const cccPivot = new Map();
  for (const b of sortedBuckets) {
    if (!cccPivot.has(b.cccCode)) {
      cccPivot.set(b.cccCode, {
        cccCode: b.cccCode, cccName: b.cccName, division: b.division,
        monthly: 0, quarterly: 0, smart: 0, nonSmart: 0, unbilled: 0, needsAttn: 0, total: 0
      });
    }
    const p = cccPivot.get(b.cccCode);
    const tot = b.unbilled + b.needsAttn;
    if (b.cycle === 'Quarterly') p.quarterly += tot; else p.monthly += tot;
    if (b.smartFlag === 'Smart') p.smart += tot; else p.nonSmart += tot;
    p.unbilled += b.unbilled;
    p.needsAttn += b.needsAttn;
    p.total += tot;
  }
  const cccLines = ['CCC_CODE,CCC_NAME,DIVISION,MONTHLY,QUARTERLY,SMART_METER,NON_SMART,UNBILLED_ONLY,NEEDS_ATTENTION,TOTAL_UNBILLED,DRILLDOWN_ELIGIBLE'];
  for (const p of Array.from(cccPivot.values()).sort((a, b) => b.total - a.total)) {
    cccLines.push([
      p.cccCode, p.cccName, p.division, p.monthly, p.quarterly, p.smart, p.nonSmart,
      p.unbilled, p.needsAttn, p.total, p.total < DRILLDOWN_CCC_LIMIT ? 'YES' : 'NO (>=1000)'
    ].map(csvEsc).join(','));
  }
  fs.writeFileSync(path.join(outDir, 'Unbilled_Summary_CCC.csv'), cccLines.join('\n'), 'utf8');

  // 3. Write Consumer Drill-down CSV ONLY for CCCs with < 1000 unbilled
  const drillLines = [detailHeader];
  let drillCccCount = 0;
  for (const [cccCode, rows] of ctx.drilldownByCcc.entries()) {
    if (rows.length < DRILLDOWN_CCC_LIMIT) {
      drillCccCount++;
      for (const r of rows) drillLines.push(r);
    }
  }
  fs.writeFileSync(path.join(outDir, 'Unbilled_Detail_Under1000.csv'), drillLines.join('\n'), 'utf8');

  // 4. Build Validation Alerts (missing CCC, missing Division, missing Qtr/Mon, abnormal change vs previous run)
  const alerts = [];
  const allExpectedDivs = Array.from(new Set(Object.values(DIV_PREFIX_MAP).map((x) => x.division)));
  const missingDivs = allExpectedDivs.filter((d) => !ctx.presentDivisions.has(d));
  if (missingDivs.length) {
    alerts.push(`[ALERT] Missing Divisions (${missingDivs.length}/${allExpectedDivs.length}): ${missingDivs.join(', ')}`);
  }

  const missingCccs = [];
  for (const [code, info] of officeMap.expectedCccs.entries()) {
    if (!ctx.presentCccs.has(code)) missingCccs.push(`${info.officeName} (${code}/${info.billOff})`);
  }
  if (missingCccs.length) {
    alerts.push(`[ALERT] Missing CCCs (${missingCccs.length}/${officeMap.expectedCccs.size}): ${missingCccs.slice(0, 12).join(', ')}${missingCccs.length > 12 ? ` ... +${missingCccs.length - 12} more` : ''}`);
  }

  if (!ctx.presentCycles.has('Quarterly')) alerts.push('[ALERT] Missing Quarterly (QPR) data across all files!');
  if (!ctx.presentCycles.has('Monthly')) alerts.push('[ALERT] Missing Monthly (MPR) data across all files!');

  const cccsMissingCycle = [];
  for (const [code, cycSet] of ctx.cyclesByCcc.entries()) {
    const miss = [];
    if (!cycSet.has('Monthly')) miss.push('MPR');
    if (!cycSet.has('Quarterly')) miss.push('QPR');
    if (miss.length) {
      const info = officeMap.expectedCccs.get(code);
      cccsMissingCycle.push(`${info ? info.officeName : code} missing ${miss.join('/')}`);
    }
  }
  if (cccsMissingCycle.length) {
    alerts.push(`[WARN] CCCs missing a billing cycle (${cccsMissingCycle.length}): ${cccsMissingCycle.slice(0, 10).join('; ')}${cccsMissingCycle.length > 10 ? ` ... +${cccsMissingCycle.length - 10} more` : ''}`);
  }

  if (ctx.unmappedPrefixes.size) {
    const unm = Array.from(ctx.unmappedPrefixes.entries()).map(([k, v]) => `${k} (${v} rows)`).join(', ');
    alerts.push(`[ALERT] Unmapped 2-char Portion codes not in OFFICE CODE DEATILS.xlsx: ${unm}`);
  }

  // Compare with previous run for abnormal spikes/drops
  const grandUnbilled = ctx.unbilledTotal + ctx.needsAttentionTotal;
  if (fs.existsSync(stateFile)) {
    try {
      const prev = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const prevTotal = Number(prev.grandUnbilled) || 0;
      if (prevTotal > 0) {
        const diff = grandUnbilled - prevTotal;
        const pct = Math.abs(diff) / prevTotal;
        if (pct >= ABNORMAL_PCT_THRESHOLD && Math.abs(diff) >= ABNORMAL_MIN_DELTA) {
          alerts.push(`[ALERT] Abnormal Zone total change vs previous run (${prev.reportDate}): ${prevTotal.toLocaleString('en-IN')} -> ${grandUnbilled.toLocaleString('en-IN')} (${diff > 0 ? '+' : ''}${(pct * 100).toFixed(1)}%)`);
        }
      }
      const prevCccs = prev.cccTotals || {};
      const abnormalCccs = [];
      for (const [code, cur] of ctx.cccTotals.entries()) {
        const old = Number(prevCccs[code]) || 0;
        if (old > 0) {
          const d = cur - old;
          const p = Math.abs(d) / old;
          if (p >= ABNORMAL_PCT_THRESHOLD && Math.abs(d) >= ABNORMAL_MIN_DELTA) {
            const info = officeMap.expectedCccs.get(code);
            abnormalCccs.push(`${info ? info.officeName : code}: ${old}->${cur} (${d > 0 ? '+' : ''}${(p * 100).toFixed(0)}%)`);
          }
        }
      }
      if (abnormalCccs.length) {
        alerts.push(`[ALERT] Abnormal CCC changes vs previous run (${abnormalCccs.length}): ${abnormalCccs.slice(0, 8).join('; ')}`);
      }
    } catch (_) {}
  }

  // Save current run state for next day comparison
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({
    savedAt: new Date().toISOString(),
    reportDate,
    mrPeriod: ctx.mrPeriod,
    grandUnbilled,
    cccTotals: Object.fromEntries(ctx.cccTotals)
  }, null, 2), 'utf8');

  const summaryText = [
    `SAP Unbilled Processing Complete (${((Date.now() - t0) / 1000).toFixed(2)}s)`,
    `Input folder: ${inputDir} (${txtFiles.length} .TXT files)`,
    `Report Date: ${reportDate} | MR Period: ${ctx.mrPeriod || 'N/A'}`,
    `Records read: ${ctx.totalRows.toLocaleString('en-IN')} (duplicates skipped: ${ctx.duplicateCount}, billed skipped: ${ctx.billedCount})`,
    `Unbilled (Doc & Inv blank): ${ctx.unbilledTotal.toLocaleString('en-IN')}`,
    `Needs Attention (Doc present, Inv blank): ${ctx.needsAttentionTotal.toLocaleString('en-IN')}`,
    `Smart Meter Unbilled (IJ/IL/IT/PP): ${ctx.smartUnbilledTotal.toLocaleString('en-IN')}`,
    `Summary Upload CSV: ${path.join(outDir, 'Unbilled_Summary_Upload.csv')} (${sortedBuckets.length} rows)`,
    `Drill-down CSV (<1000/CCC): ${drillCccCount} CCCs (${drillLines.length - 1} rows)`,
    `Division-wise CSVs: ${path.join(outDir, 'Division_Wise')}`,
    `Needs Attention CSVs: ${path.join(outDir, 'Needs_Attention')}`,
    '',
    '=== VALIDATION ALERTS ===',
    ...(alerts.length ? alerts : ['No alerts — all divisions, CCCs, and billing cycles present.'])
  ].join('\n');

  fs.writeFileSync(path.join(outDir, 'Validation_Alerts.txt'), summaryText + '\n', 'utf8');
  console.log(summaryText);
}

main().catch((err) => {
  console.error('[SAP Unbilled] FAILED:', err.message);
  process.exit(1);
});
