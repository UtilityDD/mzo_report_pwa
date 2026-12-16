'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const readline = require('readline');
const { Readable } = require('stream');

const DEFAULT_ZONES_CONFIG = String(
  process.env.MZO_ZONES_CONFIG || path.join(__dirname, '..', 'config', 'zones.json')
);
const DEFAULT_ZONES_DATA_DIR = String(
  process.env.MZO_ZONES_DATA_DIR || '/opt/mzo/data/zones'
);

const DATASET_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_INGEST_BYTES = Number(process.env.MZO_ZONES_MAX_BYTES || 40 * 1024 * 1024);

function normText(v) {
  return String(v || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function normHeader(v) {
  return String(v || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function digitsOnly(v) {
  return String(v || '').replace(/\D+/g, '');
}

function csvEsc(v) {
  const s = String(v == null ? '' : v);
  return /[,"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function sameHeaders(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (normHeader(a[i]) !== normHeader(b[i])) return false;
  }
  return true;
}

function remapRow(fields, fromNorm, targetNorm) {
  const map = new Map();
  for (let i = 0; i < fromNorm.length; i++) map.set(fromNorm[i], fields[i] == null ? '' : fields[i]);
  return targetNorm.map((h) => csvEsc(map.has(h) ? map.get(h) : '')).join(',');
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function loadZoneRegistry(configPath) {
  const filePath = configPath || DEFAULT_ZONES_CONFIG;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const zones = raw && raw.zones ? raw.zones : {};
  const byCccCode = new Map();
  const byDivPrefix = new Map();
  const byRegPrefix = new Map();
  const byZonePrefix = new Map();
  const byCccName = new Map();
  const byDivName = new Map();
  const byRegName = new Map();
  const byZoneName = new Map();
  const zoneDivisions = new Map();
  const divCccs = new Map();

  for (const [zoneId, z] of Object.entries(zones)) {
    const zId = String(z.id || zoneId).trim().toLowerCase();
    if (z.codePrefix) byZonePrefix.set(String(z.codePrefix).trim(), { zoneId: zId });
    [zId, z.name, z.shortName].forEach((n) => {
      const k = normText(n);
      if (k) byZoneName.set(k, { zoneId: zId });
    });

    const divSet = new Set();
    zoneDivisions.set(zId, divSet);

    const regions = z.regions || {};
    for (const [regName, r] of Object.entries(regions)) {
      if (r.prefix) byRegPrefix.set(String(r.prefix).trim(), { zoneId: zId, region: regName });
      const regNames = [regName].concat(Array.isArray(r.aliases) ? r.aliases : []);
      regNames.forEach((n) => {
        const k = normText(n);
        if (k && !byRegName.has(k)) byRegName.set(k, { zoneId: zId, region: regName });
      });

      const divisions = r.divisions || {};
      for (const [divName, d] of Object.entries(divisions)) {
        divSet.add(divName);
        if (d.prefix) byDivPrefix.set(String(d.prefix).trim(), { zoneId: zId, region: regName, division: divName });
        const dk = normText(divName);
        if (dk && !byDivName.has(dk)) byDivName.set(dk, { zoneId: zId, region: regName, division: divName });

        const cccSet = new Set();
        divCccs.set(zId + '|' + divName, cccSet);

        const cccs = Array.isArray(d.cccs) ? d.cccs : [];
        for (const c of cccs) {
          const codes = Array.isArray(c.codes) ? c.codes.map((x) => String(x).trim()).filter(Boolean) : [];
          const primaryCode = codes[0] || '';
          if (primaryCode) cccSet.add(primaryCode);
          const rec = { zoneId: zId, region: regName, division: divName, cccName: c.name, cccCode: primaryCode };
          for (const code of codes) byCccCode.set(code, rec);
          const ck = normText(c.name);
          if (ck && !byCccName.has(ck)) byCccName.set(ck, rec);
          const ckShort = ck.replace(/\s+ccc$/, '').replace(/\s+customer care cent(er|re)$/, '').trim();
          if (ckShort && !byCccName.has(ckShort)) byCccName.set(ckShort, rec);
        }
      }
    }
  }

  return {
    defaultZone: String(raw.defaultZone || Object.keys(zones)[0] || 'malda').toLowerCase(),
    zones,
    byCccCode,
    byDivPrefix,
    byRegPrefix,
    byZonePrefix,
    byCccName,
    byDivName,
    byRegName,
    byZoneName,
    zoneDivisions,
    divCccs
  };
}

function buildHeaderIndex(headerFields) {
  const norm = headerFields.map(normHeader);
  const find = (names) => {
    for (const n of names) {
      const idx = norm.indexOf(n);
      if (idx >= 0) return idx;
    }
    return -1;
  };
  return {
    codeIdx: find(['CCC_CODE', 'SUPP_OFF_CODE', 'OFFICE_CODE', 'OFFICE_ID', 'COST_CENTER', 'CC_CODE', 'CCC_ID']),
    divCodeIdx: find(['DIV_CODE', 'DIVISION_CODE']),
    cccIdx: find(['CCC', 'CCC_NAME', 'SUPP_OFF', 'OFFICE_NAME', 'CUSTOMER_CARE_CENTER', 'CUSTOMER_CARE_CENTRE']),
    divIdx: find(['DIVISION', 'DIV_NAME', 'DIV']),
    regIdx: find(['REGION', 'REG_NAME', 'CIRCLE', 'DISTRICT']),
    zoneIdx: find(['ZONE', 'ZONE_ID', 'ZONE_NAME'])
  };
}

function classifyRow(fields, hIdx, reg) {
  if (hIdx.codeIdx >= 0) {
    const d = digitsOnly(fields[hIdx.codeIdx]);
    if (d) {
      const exact = reg.byCccCode.get(d);
      if (exact) return { ...exact, mapped: true };
      if (d.length >= 4 && reg.byDivPrefix.has(d.slice(0, 4))) {
        const dp = reg.byDivPrefix.get(d.slice(0, 4));
        return { ...dp, cccName: '', cccCode: d.length >= 7 ? d : '', mapped: true };
      }
      if (d.length >= 3 && reg.byRegPrefix.has(d.slice(0, 3))) {
        const rp = reg.byRegPrefix.get(d.slice(0, 3));
        return { ...rp, division: '', cccName: '', cccCode: '', mapped: true };
      }
      if (d.length >= 2 && reg.byZonePrefix.has(d.slice(0, 2))) {
        const zp = reg.byZonePrefix.get(d.slice(0, 2));
        return { ...zp, region: '', division: '', cccName: '', cccCode: '', mapped: true };
      }
    }
  }
  if (hIdx.divCodeIdx >= 0) {
    const d = digitsOnly(fields[hIdx.divCodeIdx]);
    if (d.length >= 4 && reg.byDivPrefix.has(d.slice(0, 4))) {
      const dp = reg.byDivPrefix.get(d.slice(0, 4));
      return { ...dp, cccName: '', cccCode: '', mapped: true };
    }
  }
  if (hIdx.cccIdx >= 0) {
    const cRaw = normText(fields[hIdx.cccIdx])
      .replace(/\s+ccc$/, '')
      .replace(/\s+customer care cent(er|re)$/, '')
      .trim();
    if (cRaw && reg.byCccName.has(cRaw)) {
      return { ...reg.byCccName.get(cRaw), mapped: true };
    }
  }
  if (hIdx.divIdx >= 0) {
    const dRaw = normText(fields[hIdx.divIdx]).replace(/\s+division$/, '').trim();
    if (dRaw && reg.byDivName.has(dRaw)) {
      return { ...reg.byDivName.get(dRaw), cccName: '', cccCode: '', mapped: true };
    }
  }
  if (hIdx.regIdx >= 0) {
    const rRaw = normText(fields[hIdx.regIdx]).replace(/\s+region$/, '').trim();
    if (rRaw && reg.byRegName.has(rRaw)) {
      return { ...reg.byRegName.get(rRaw), division: '', cccName: '', cccCode: '', mapped: true };
    }
  }
  if (hIdx.zoneIdx >= 0) {
    const zRaw = normText(fields[hIdx.zoneIdx]);
    if (zRaw && reg.byZoneName.has(zRaw)) {
      return { ...reg.byZoneName.get(zRaw), region: '', division: '', cccName: '', cccCode: '', mapped: true };
    }
  }
  return { zoneId: '', region: '', division: '', cccName: '', cccCode: '', mapped: false };
}

function detectZoneGranularity(zoneId, zBucket, reg, overrideScope) {
  const ov = String(overrideScope || '').trim().toLowerCase();
  if (ov === 'zone' || ov === 'division' || ov === 'ccc') return ov;

  const expectedDivs = reg.zoneDivisions.get(zoneId) || new Set();
  const seenDivs = zBucket.divisions;
  const seenCccs = zBucket.cccs;

  // No division/CCC granularity at all -> zone-level replace
  if (seenDivs.size === 0 && seenCccs.size === 0) return 'zone';

  // All configured divisions of the zone are present -> check if each division is complete or division-level
  if (expectedDivs.size > 0 && seenDivs.size >= expectedDivs.size) {
    let allDivsFull = true;
    for (const d of expectedDivs) {
      const expC = reg.divCccs.get(zoneId + '|' + d) || new Set();
      const gotC = zBucket.cccsByDiv.get(d) || new Set();
      if (gotC.size > 0 && expC.size > 0 && gotC.size < Math.ceil(expC.size * 0.5)) {
        allDivsFull = false;
        break;
      }
    }
    if (allDivsFull) return 'zone';
  }

  // Division-level rows (no CCC codes at all) -> division scope
  if (seenCccs.size === 0 && seenDivs.size > 0) return 'division';

  // If every touched division has all of its configured CCCs -> division scope
  if (seenDivs.size > 0) {
    let everyTouchedDivComplete = true;
    for (const d of seenDivs) {
      const expC = reg.divCccs.get(zoneId + '|' + d) || new Set();
      const gotC = zBucket.cccsByDiv.get(d) || new Set();
      if (expC.size === 0 || gotC.size < expC.size) {
        everyTouchedDivComplete = false;
        break;
      }
    }
    if (everyTouchedDivComplete) return 'division';
  }

  return 'ccc';
}

function rowMatchesReplacementScope(cls, scope, zBucket) {
  if (scope === 'zone') return true;
  if (scope === 'division') {
    return !!(cls.division && zBucket.divisions.has(cls.division));
  }
  if (scope === 'ccc') {
    if (cls.cccCode && zBucket.cccs.has(cls.cccCode)) return true;
    if (!cls.cccCode && cls.cccName && zBucket.cccNames.has(normText(cls.cccName))) return true;
    return false;
  }
  return false;
}

async function readCsvInput(input) {
  const stream = typeof input === 'string'
    ? Readable.from([input])
    : Buffer.isBuffer(input)
      ? Readable.from([input])
      : input;
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const lines = [];
  let pending = '';
  let quoteCount = 0;

  for await (const rawLine of rl) {
    if (!pending && !rawLine.trim()) continue;
    pending = pending ? (pending + '\n' + rawLine) : rawLine;
    for (let i = 0; i < rawLine.length; i++) {
      if (rawLine[i] === '"') quoteCount++;
    }
    if (quoteCount % 2 === 0) {
      lines.push(pending);
      pending = '';
      quoteCount = 0;
    }
  }
  if (pending.trim()) lines.push(pending);
  return lines;
}

function writeGzipAtomically(targetPath, writeLinesFn) {
  return new Promise(async (resolve, reject) => {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tmpPath = targetPath + '.' + process.pid + '.' + Date.now() + '.tmp';
    const hash = crypto.createHash('sha256');
    const gzip = zlib.createGzip({ level: 6 });
    const out = fs.createWriteStream(tmpPath);

    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      try { gzip.destroy(); } catch (_) {}
      try { out.destroy(); } catch (_) {}
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      reject(err);
    };

    gzip.on('error', fail);
    out.on('error', fail);
    gzip.pipe(out);

    const writeChunk = (line) => {
      const buf = Buffer.from(line + '\n', 'utf8');
      hash.update(buf);
      if (!gzip.write(buf)) {
        return new Promise((r) => gzip.once('drain', r));
      }
      return null;
    };

    out.on('finish', () => {
      if (failed) return;
      try {
        const stat = fs.statSync(tmpPath);
        fs.renameSync(tmpPath, targetPath);
        resolve({ sha256: hash.digest('hex'), bytes: stat.size });
      } catch (err) {
        fail(err);
      }
    });

    try {
      await writeLinesFn(writeChunk);
      gzip.end();
    } catch (err) {
      fail(err);
    }
  });
}

function updateZoneManifest(zoneDir, zoneId, dataset, entry) {
  const manifestPath = path.join(zoneDir, 'manifest.json');
  let manifest = { zoneId, updatedAt: entry.updatedAt, datasets: {} };
  try {
    if (fs.existsSync(manifestPath)) {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        manifest = parsed;
        if (!manifest.datasets || typeof manifest.datasets !== 'object') manifest.datasets = {};
      }
    }
  } catch (_) {}
  manifest.zoneId = zoneId;
  manifest.updatedAt = entry.updatedAt;
  manifest.datasets[dataset] = entry;
  const tmpPath = manifestPath + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(tmpPath, manifestPath);
  return manifest;
}

async function analyzeCsv(csvInput, options) {
  const opts = options || {};
  const reg = opts.registry || loadZoneRegistry(opts.configPath);
  const lines = await readCsvInput(csvInput);
  if (lines.length < 2) throw new Error('CSV must include a header row and at least one data row.');

  const headerLine = lines[0].replace(/^\uFEFF/, '');
  const headerFields = parseCsvLine(headerLine);
  const hIdx = buildHeaderIndex(headerFields);

  const byZone = new Map();
  const unmappedLines = [];
  let unmappedRows = 0;

  function ensureZoneBucket(zoneId) {
    let z = byZone.get(zoneId);
    if (!z) {
      z = {
        zoneId,
        rows: [],
        divisions: new Set(),
        cccs: new Set(),
        cccNames: new Set(),
        cccsByDiv: new Map()
      };
      byZone.set(zoneId, z);
    }
    return z;
  }

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const fields = parseCsvLine(line);
    const cls = classifyRow(fields, hIdx, reg);
    if (!cls.mapped || !cls.zoneId) {
      unmappedRows++;
      unmappedLines.push(line);
      continue;
    }
    const z = ensureZoneBucket(cls.zoneId);
    z.rows.push(line);
    if (cls.division) {
      z.divisions.add(cls.division);
      if (!z.cccsByDiv.has(cls.division)) z.cccsByDiv.set(cls.division, new Set());
      if (cls.cccCode) z.cccsByDiv.get(cls.division).add(cls.cccCode);
    }
    if (cls.cccCode) z.cccs.add(cls.cccCode);
    if (cls.cccName) z.cccNames.add(normText(cls.cccName));
  }

  // When a full-zone ingest (or single-zone mirror with preserveUnmapped) has summary/alias rows
  // (e.g. "South Malda Div Total", "H.C. PUR", "Malda Zone"), preserve them in that zone so zero rows are lost.
  const preserveUnmapped = opts.preserveUnmapped === true || String(opts.replaceScope || '').toLowerCase() === 'zone';
  if (preserveUnmapped && unmappedLines.length > 0 && byZone.size <= 1) {
    const targetZone = byZone.size === 1
      ? Array.from(byZone.keys())[0]
      : String(opts.defaultZone || reg.defaultZone || 'malda').toLowerCase();
    const z = ensureZoneBucket(targetZone);
    for (let i = 0; i < unmappedLines.length; i++) z.rows.push(unmappedLines[i]);
    unmappedRows = 0;
  }

  if (byZone.size === 0) {
    throw new Error('No rows could be mapped to any configured zone in config/zones.json.');
  }

  const zoneSummaries = {};
  for (const [zoneId, z] of byZone.entries()) {
    const scope = detectZoneGranularity(zoneId, z, reg, opts.replaceScope);
    zoneSummaries[zoneId] = {
      scope,
      incomingRows: z.rows.length,
      divisions: Array.from(z.divisions).sort(),
      cccs: Array.from(z.cccs).sort()
    };
  }

  const detectedScope = byZone.size > 1
    ? 'multi-zone'
    : zoneSummaries[Array.from(byZone.keys())[0]].scope;

  return {
    reg,
    headerLine,
    headerFields,
    hIdx,
    totalInputRows: lines.length - 1,
    unmappedRows,
    detectedScope,
    byZone,
    zoneSummaries
  };
}

async function ingestDataset(opts) {
  const dataset = String((opts && opts.dataset) || '').trim().toLowerCase();
  if (!DATASET_RE.test(dataset)) {
    throw new Error('Invalid dataset name (use lowercase letters, digits, _ or -).');
  }
  const dataDir = String((opts && opts.dataDir) || DEFAULT_ZONES_DATA_DIR);
  const reportDate = String((opts && opts.reportDate) || '').trim();
  const analysis = await analyzeCsv(opts.csv, opts);
  const stamp = new Date().toISOString();
  const resultZones = {};

  for (const [zoneId, zBucket] of analysis.byZone.entries()) {
    const scope = analysis.zoneSummaries[zoneId].scope;
    const zoneDir = path.join(dataDir, zoneId);
    const targetGz = path.join(zoneDir, dataset + '.csv.gz');

    let rowsKept = 0;
    let rowsReplaced = 0;
    const rowsIncoming = zBucket.rows.length;

    const written = await writeGzipAtomically(targetGz, async (writeLine) => {
      let existingLines = null;
      let exHeaderFields = null;
      if (scope !== 'zone' && fs.existsSync(targetGz)) {
        const gunzip = fs.createReadStream(targetGz).pipe(zlib.createGunzip());
        existingLines = await readCsvInput(gunzip);
        if (existingLines.length > 0) {
          exHeaderFields = parseCsvLine(existingLines[0].replace(/^\uFEFF/, ''));
        }
      }

      const incomingNorm = analysis.headerFields.map(normHeader);
      let outHeaderFields = analysis.headerFields;
      let outHeaderLine = analysis.headerLine;
      let needsRemap = false;
      let exNorm = null;
      let outNorm = incomingNorm;

      if (exHeaderFields && exHeaderFields.length > 0 && !sameHeaders(exHeaderFields, analysis.headerFields)) {
        // Preserve existing columns and append any new incoming columns so partial uploads never corrupt column alignment
        exNorm = exHeaderFields.map(normHeader);
        const seen = new Set(exNorm);
        outHeaderFields = exHeaderFields.slice();
        for (let i = 0; i < analysis.headerFields.length; i++) {
          if (!seen.has(incomingNorm[i])) {
            seen.add(incomingNorm[i]);
            outHeaderFields.push(analysis.headerFields[i]);
          }
        }
        outNorm = outHeaderFields.map(normHeader);
        outHeaderLine = outHeaderFields.map(csvEsc).join(',');
        needsRemap = true;
      }

      let maybeDrain = writeLine(outHeaderLine);
      if (maybeDrain) await maybeDrain;

      // Preserve existing rows outside the incoming scope (when not a full zone replacement)
      if (existingLines && existingLines.length > 1) {
        const exIdx = buildHeaderIndex(exHeaderFields);
        for (let i = 1; i < existingLines.length; i++) {
          const exLine = existingLines[i];
          const exFields = parseCsvLine(exLine);
          const exCls = classifyRow(exFields, exIdx, analysis.reg);
          if (rowMatchesReplacementScope(exCls, scope, zBucket)) {
            rowsReplaced++;
          } else {
            rowsKept++;
            const outLine = needsRemap ? remapRow(exFields, exNorm, outNorm) : exLine;
            maybeDrain = writeLine(outLine);
            if (maybeDrain) await maybeDrain;
          }
        }
      } else if (scope === 'zone' && fs.existsSync(targetGz)) {
        rowsReplaced = -1;
      }

      for (let i = 0; i < zBucket.rows.length; i++) {
        const outLine = needsRemap
          ? remapRow(parseCsvLine(zBucket.rows[i]), incomingNorm, outNorm)
          : zBucket.rows[i];
        maybeDrain = writeLine(outLine);
        if (maybeDrain) await maybeDrain;
      }
    });

    const rowsTotal = rowsKept + rowsIncoming;
    const version = 'z:' + written.sha256.slice(0, 12);
    const entry = {
      file: dataset + '.csv.gz',
      version,
      sha256: written.sha256,
      rows: rowsTotal,
      bytes: written.bytes,
      reportDate,
      lastScope: scope,
      updatedAt: stamp
    };
    updateZoneManifest(zoneDir, zoneId, dataset, entry);

    resultZones[zoneId] = {
      scope,
      rowsKept,
      rowsReplaced,
      rowsIncoming,
      rowsTotal,
      version,
      bytes: written.bytes,
      sha256: written.sha256,
      divisions: analysis.zoneSummaries[zoneId].divisions,
      cccs: analysis.zoneSummaries[zoneId].cccs
    };
  }

  return {
    status: 'success',
    dataset,
    detectedScope: analysis.detectedScope,
    totalInputRows: analysis.totalInputRows,
    unmappedRows: analysis.unmappedRows,
    reportDate,
    updatedAt: stamp,
    zones: resultZones
  };
}

async function previewDataset(opts) {
  const analysis = await analyzeCsv(opts.csv, opts);
  return {
    status: 'success',
    detectedScope: analysis.detectedScope,
    totalInputRows: analysis.totalInputRows,
    unmappedRows: analysis.unmappedRows,
    zones: analysis.zoneSummaries
  };
}

function readZoneManifest(zoneId, dataDir) {
  const z = String(zoneId || 'malda').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const dir = String(dataDir || DEFAULT_ZONES_DATA_DIR);
  const manifestPath = path.join(dir, z, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return { zoneId: z, updatedAt: '', datasets: {} };
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

function jsonOut(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text)
  });
  res.end(text);
}

async function readBodyLimited(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Payload exceeds max size (' + maxBytes + ' bytes).');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function handle(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/zones-vm/manifest') {
    try {
      const zone = url.searchParams.get('zone') || 'malda';
      return jsonOut(res, 200, { status: 'success', manifest: readZoneManifest(zone) });
    } catch (err) {
      return jsonOut(res, 500, { status: 'error', error: err.message });
    }
  }

  if (req.method === 'POST' && (url.pathname === '/api/zones-vm/ingest' || url.pathname === '/api/zones-vm/preview')) {
    try {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      const rawBody = await readBodyLimited(req, MAX_INGEST_BYTES);
      let payload;
      if (ct.includes('application/json')) {
        payload = rawBody ? JSON.parse(rawBody) : {};
      } else {
        payload = {
          dataset: url.searchParams.get('dataset') || req.headers['x-dataset'] || '',
          reportDate: url.searchParams.get('reportDate') || req.headers['x-report-date'] || '',
          replaceScope: url.searchParams.get('replaceScope') || req.headers['x-replace-scope'] || '',
          csv: rawBody
        };
      }
      if (url.pathname === '/api/zones-vm/preview') {
        return jsonOut(res, 200, await previewDataset(payload));
      }
      return jsonOut(res, 200, await ingestDataset(payload));
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      const status = /Invalid dataset|CSV must include|No rows could be mapped|Payload exceeds/i.test(msg) ? 400 : 500;
      return jsonOut(res, status, { status: 'error', error: msg });
    }
  }

  return jsonOut(res, 404, { status: 'error', error: 'Not found.' });
}

module.exports = {
  loadZoneRegistry,
  parseCsvLine,
  classifyRow,
  analyzeCsv,
  previewDataset,
  ingestDataset,
  readZoneManifest,
  handle
};
