'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const mruLib = require('../lib/mzo_unbilled_mru');

const PORTION_TO_CCC = (mruLib && mruLib.PORTION_TO_CCC) || {};

function canonCcc(rawCcc, rawPortion, rawMru) {
  if (mruLib && typeof mruLib.canonCcc === 'function') {
    return mruLib.canonCcc(rawCcc, rawPortion, rawMru);
  }
  const c = String(rawCcc || '').replace(/^"|"$/g, '').trim().toUpperCase();
  if (/^\d{7}$/.test(c)) return c;
  if (c && PORTION_TO_CCC[c]) return PORTION_TO_CCC[c];
  const p = String(rawPortion || '').replace(/^"|"$/g, '').trim().toUpperCase();
  if (p && PORTION_TO_CCC[p]) return PORTION_TO_CCC[p];
  const m = String(rawMru || '').replace(/^"|"$/g, '').trim().toUpperCase();
  if (m.length >= 2 && PORTION_TO_CCC[m.slice(0, 2)]) return PORTION_TO_CCC[m.slice(0, 2)];
  return c;
}

const DATA_ROOT = String(process.env.MZO_ZONES_DATA_DIR || '/opt/mzo/data/zones');
const ZONE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, maxBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (_) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function zoneDir(zoneId) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw new Error('Invalid zone');
  return path.join(DATA_ROOT, z);
}

function readGzCsvLines(fp) {
  if (!fs.existsSync(fp)) return { header: '', lines: [] };
  const txt = zlib.gunzipSync(fs.readFileSync(fp)).toString('utf8');
  const raw = txt.split(/\r?\n/).filter((l) => l.trim());
  return { header: raw[0] || '', lines: raw.slice(1) };
}

function writeGzCsv(fp, header, lines) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const body = [header].concat(lines).join('\n');
  const gz = zlib.gzipSync(Buffer.from(body, 'utf8'), { level: 6 });
  const tmp = fp + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, gz);
  fs.renameSync(tmp, fp);
  return gz.length;
}

function firstCol(line) {
  const idx = line.indexOf(',');
  return (idx === -1 ? line : line.slice(0, idx)).replace(/^"|"$/g, '').trim();
}

// Resolves canonical 7-digit CCC code from a CSV row regardless of whether it was saved as 2-letter Portion or 7-digit code.
// Summary header: CCC_CODE,PORTION,MRU,...  |  Consumer header: CCC_CODE,MRU,...
function rowCccCode(line, isSummary) {
  const parts = line.split(',');
  const col0 = (parts[0] || '').replace(/^"|"$/g, '').trim();
  const col1 = (parts[1] || '').replace(/^"|"$/g, '').trim();
  const col2 = (parts[2] || '').replace(/^"|"$/g, '').trim();
  return isSummary ? canonCcc(col0, col1, col2) : canonCcc(col0, '', col1);
}

function replaceFirstCol(line, newCcc) {
  const idx = line.indexOf(',');
  return idx === -1 ? newCcc : (newCcc + line.slice(idx));
}

function updateManifest(dir, slug, rows, bytes, reportDate, version) {
  const fp = path.join(dir, 'manifest.json');
  let mf = { zone: path.basename(dir), datasets: {} };
  if (fs.existsSync(fp)) {
    try { mf = JSON.parse(fs.readFileSync(fp, 'utf8')) || mf; } catch (_) {}
  }
  if (!mf.datasets) mf.datasets = {};
  mf.datasets[slug] = {
    file: slug + '.csv.gz',
    rows,
    bytes,
    version,
    reportDate: reportDate || '',
    updatedAt: new Date().toISOString()
  };
  const tmp = fp + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(mf, null, 2), 'utf8');
  fs.renameSync(tmp, fp);
}

function recordDailyTrend(dir, summaryLines, reportDate) {
  const fp = path.join(dir, 'unbilled_detail_trends.json');
  let store = { days: [] };
  if (fs.existsSync(fp)) {
    try { store = JSON.parse(fs.readFileSync(fp, 'utf8')) || store; } catch (_) {}
  }
  if (!Array.isArray(store.days)) store.days = [];

  let dateIso = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  const dm = String(reportDate || '').match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (dm) dateIso = `${dm[3]}-${dm[2]}-${dm[1]}`;
  else if (/^\d{4}-\d{2}-\d{2}$/.test(String(reportDate || ''))) dateIso = reportDate;

  let zone = 0;
  const regions = {};
  const divisions = {};
  const cccs = {};

  for (let i = 0; i < summaryLines.length; i++) {
    const parts = summaryLines[i].split(',');
    const ccc = rowCccCode(summaryLines[i], true);
    const unb = Number(parts[5]) || 0;
    if (!ccc || !unb) continue;
    zone += unb;
    const reg = /^\d{7}$/.test(ccc) ? ccc.slice(0, 3) : ccc;
    const div = /^\d{7}$/.test(ccc) ? ccc.slice(0, 4) : ccc;
    if (reg) regions[reg] = (regions[reg] || 0) + unb;
    if (div) divisions[div] = (divisions[div] || 0) + unb;
    cccs[ccc] = (cccs[ccc] || 0) + unb;
  }

  const entry = { date: dateIso, zone, regions, divisions, cccs };
  const idx = store.days.findIndex((d) => d.date === dateIso);
  if (idx >= 0) store.days[idx] = entry;
  else store.days.push(entry);
  store.days.sort((a, b) => a.date.localeCompare(b.date));
  if (store.days.length > 400) store.days = store.days.slice(-400);

  const tmp = fp + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, fp);
}

async function handle(req, res, url) {
  const zoneId = String(url.searchParams.get('zone') || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(zoneId)) return sendJson(res, 400, { status: 'error', message: 'Invalid zone' });
  const dir = zoneDir(zoneId);

  if (req.method === 'GET' && url.pathname === '/api/unbilled-detail-vm/meta') {
    const mfPath = path.join(dir, 'manifest.json');
    let info = null;
    if (fs.existsSync(mfPath)) {
      try {
        const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
        info = mf && mf.datasets && mf.datasets.unbilled_detail_summary;
      } catch (_) {}
    }
    return sendJson(res, 200, { status: 'success', meta: info || {} });
  }

  if (req.method === 'GET' && url.pathname === '/api/unbilled-detail-vm/trends') {
    const fp = path.join(dir, 'unbilled_detail_trends.json');
    let days = [];
    if (fs.existsSync(fp)) {
      try { days = (JSON.parse(fs.readFileSync(fp, 'utf8')) || {}).days || []; } catch (_) {}
    }
    return sendJson(res, 200, { status: 'success', days });
  }

  if (req.method === 'POST' && url.pathname === '/api/unbilled-detail-vm/upsert') {
    let body;
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { status: 'error', message: e.message }); }

    const cccSet = new Set(
      (Array.isArray(body.cccCodes) ? body.cccCodes : [])
        .map((x) => canonCcc(x, '', ''))
        .filter(Boolean)
    );
    if (!cccSet.size) return sendJson(res, 400, { status: 'error', message: 'cccCodes is required.' });

    const sumCsv = body.summaryGzipBase64
      ? zlib.gunzipSync(Buffer.from(body.summaryGzipBase64, 'base64')).toString('utf8')
      : String(body.summaryCsv || '');
    const conCsv = body.consumersGzipBase64
      ? zlib.gunzipSync(Buffer.from(body.consumersGzipBase64, 'base64')).toString('utf8')
      : String(body.consumersCsv || '');

    const sumRaw = sumCsv.split(/\r?\n/).filter((l) => l.trim());
    if (sumRaw.length < 2) return sendJson(res, 400, { status: 'error', message: 'Empty summary CSV.' });
    const sumHeader = sumRaw[0];
    const sumIncoming = sumRaw.slice(1).map((l) => {
      const code = rowCccCode(l, true);
      if (code) cccSet.add(code);
      return code ? replaceFirstCol(l, code) : l;
    });

    const sumPath = path.join(dir, 'unbilled_detail_summary.csv.gz');
    const prevSum = readGzCsvLines(sumPath);
    // Normalize legacy 2-letter Portion keys on existing rows so re-uploading a CCC always replaces cleanly.
    const keptSum = prevSum.lines
      .map((l) => {
        const code = rowCccCode(l, true);
        return code ? replaceFirstCol(l, code) : l;
      })
      .filter((l) => !cccSet.has(rowCccCode(l, true)));
    const nextSum = keptSum.concat(sumIncoming);
    const version = String(Date.now());
    const reportDate = String(body.reportDate || '').trim();
    const sumBytes = writeGzCsv(sumPath, sumHeader, nextSum);
    updateManifest(dir, 'unbilled_detail_summary', nextSum.length, sumBytes, reportDate, version);

    const conRaw = conCsv.split(/\r?\n/).filter((l) => l.trim());
    const conHeader = conRaw[0] || 'CCC_CODE,MRU,CYCLE,CLASS,CA_NO,INST_NO,NAME,METER_NO,MR_STATUS,PLANNED_MR_DATE,OUTSORT,SBM_UPLOAD,MR_NOTE,REPORT_DATE';
    const conIncoming = conRaw.slice(1).map((l) => {
      const code = rowCccCode(l, false);
      return code ? replaceFirstCol(l, code) : l;
    });
    const conPath = path.join(dir, 'unbilled_detail_consumers.csv.gz');
    const prevCon = readGzCsvLines(conPath);
    const keptCon = prevCon.lines
      .map((l) => {
        const code = rowCccCode(l, false);
        return code ? replaceFirstCol(l, code) : l;
      })
      .filter((l) => !cccSet.has(rowCccCode(l, false)));
    const nextCon = keptCon.concat(conIncoming);
    const conBytes = writeGzCsv(conPath, conHeader, nextCon);
    updateManifest(dir, 'unbilled_detail_consumers', nextCon.length, conBytes, reportDate, version);

    recordDailyTrend(dir, nextSum, reportDate);

    return sendJson(res, 200, {
      status: 'success',
      version,
      cccsUpdated: cccSet.size,
      summaryRowsTotal: nextSum.length,
      consumerRowsTotal: nextCon.length,
      reportDate
    });
  }

  return sendJson(res, 404, { status: 'error', message: 'Not found' });
}

module.exports = { handle };
