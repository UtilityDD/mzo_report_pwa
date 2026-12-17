'use strict';

const fs = require('fs');
const path = require('path');
const { parseCsvLine } = require('./zone_snapshot_engine');

const ZONES_DIR = () => String(process.env.MZO_ZONES_DATA_DIR || '/opt/mzo/data/zones');
const ZONES_CONFIG_PATHS = [
  process.env.MZO_ZONES_CONFIG || '',
  '/opt/mzo/config/zones.json',
  path.join(__dirname, '..', 'config', 'zones.json')
].filter(Boolean);

const ZONE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

let cachedZonesConfig = null;
const trendCache = Object.create(null);

function jsonOut(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text)
  });
  res.end(text);
}

function loadZonesConfig() {
  if (cachedZonesConfig) return cachedZonesConfig;
  for (const p of ZONES_CONFIG_PATHS) {
    try {
      if (fs.existsSync(p)) {
        cachedZonesConfig = JSON.parse(fs.readFileSync(p, 'utf8'));
        return cachedZonesConfig;
      }
    } catch (_) {}
  }
  return { defaultZone: 'malda', zones: {} };
}

function buildZoneLookup(zoneId) {
  const cfg = loadZonesConfig();
  const z = cfg && cfg.zones && cfg.zones[zoneId];
  const byCode = Object.create(null);
  const byName = Object.create(null);
  const divToRegion = Object.create(null);
  const regionCanonical = Object.create(null);
  const divCanonical = Object.create(null);
  if (!z || !z.regions) return { byCode, byName, divToRegion, regionCanonical, divCanonical, zoneName: zoneId };

  for (const [regName, regObj] of Object.entries(z.regions)) {
    regionCanonical[regName.toLowerCase()] = regName;
    if (Array.isArray(regObj.aliases)) {
      for (const a of regObj.aliases) regionCanonical[String(a).toLowerCase()] = regName;
    }
    const divs = regObj && regObj.divisions ? regObj.divisions : {};
    for (const [divName, divObj] of Object.entries(divs)) {
      divCanonical[divName.toLowerCase()] = divName;
      divToRegion[divName.toLowerCase()] = regName;
      const cccs = Array.isArray(divObj && divObj.cccs) ? divObj.cccs : [];
      for (const ccc of cccs) {
        const info = { region: regName, division: divName, name: ccc.name, code: String((ccc.codes && ccc.codes[0]) || '') };
        byName[ccc.name.toLowerCase()] = info;
        for (const c of (ccc.codes || [])) {
          byCode[String(c).trim()] = info;
        }
      }
    }
  }
  return { byCode, byName, divToRegion, regionCanonical, divCanonical, zoneName: z.name || zoneId };
}

function snapDir(zoneId) {
  return path.join(ZONES_DIR(), zoneId, 'nsc_snapshots');
}

function mapOfficeRow(row, lookup) {
  const code = String(row.ccc || row.CCC_CODE || '').trim();
  if (code && lookup.byCode[code]) return lookup.byCode[code];
  const supp = String(row.supp || row.SUPP_OFF || '').trim().replace(/\s+ccc$/i, '').trim();
  if (supp && lookup.byName[supp.toLowerCase()]) return lookup.byName[supp.toLowerCase()];
  // Fallback: only accept if division belongs to this zone
  const divRaw = String(row.division || row.DIVN_NAME || '').trim().replace(/\s+division$/i, '').trim();
  const divKey = divRaw.toLowerCase();
  if (divKey && lookup.divCanonical[divKey]) {
    const divName = lookup.divCanonical[divKey];
    const regName = lookup.divToRegion[divKey] || '';
    return { region: regName, division: divName, name: supp || code || divName, code };
  }
  return null;
}

function readZoneTrend(zoneId) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  const dir = snapDir(z);
  if (!fs.existsSync(dir)) {
    return { status: 'success', zoneId: z, days: [], zone: { total: [], over30: [] }, region: {}, division: {}, ccc: {} };
  }

  const files = fs.readdirSync(dir).filter((f) => DATE_RE.test(f.replace(/\.json$/, '')) && f.endsWith('.json')).sort();
  const sig = files.map((f) => {
    try { return f + ':' + fs.statSync(path.join(dir, f)).mtimeMs; } catch (_) { return f; }
  }).join('|');
  if (trendCache[z] && trendCache[z].sig === sig) return trendCache[z].data;

  const lookup = buildZoneLookup(z);
  const days = [];
  const zoneTotal = [];
  const zoneOver30 = [];
  const regionMap = Object.create(null);
  const divisionMap = Object.create(null);
  const cccMap = Object.create(null);

  const parsedDays = [];
  for (const file of files) {
    const dateKey = file.replace(/\.json$/, '');
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch (_) {
      continue;
    }
    const working = (doc && doc.working) || doc || {};
    const offices = Array.isArray(working.offices) ? working.offices : [];
    const dayReg = Object.create(null);
    const dayDiv = Object.create(null);
    const dayCcc = Object.create(null);
    let zTot = 0;
    let zO30 = 0;

    for (const o of offices) {
      const mapped = mapOfficeRow(o, lookup);
      if (!mapped) continue; // strictly exclude other zones
      const tot = Number(o.total) || 0;
      const o30 = Number(o.over30) || 0;
      zTot += tot;
      zO30 += o30;

      if (mapped.region) {
        if (!dayReg[mapped.region]) dayReg[mapped.region] = { total: 0, over30: 0 };
        dayReg[mapped.region].total += tot;
        dayReg[mapped.region].over30 += o30;
        regionMap[mapped.region] = true;
      }
      if (mapped.division) {
        if (!dayDiv[mapped.division]) dayDiv[mapped.division] = { total: 0, over30: 0 };
        dayDiv[mapped.division].total += tot;
        dayDiv[mapped.division].over30 += o30;
        divisionMap[mapped.division] = true;
      }
      if (mapped.name) {
        if (!dayCcc[mapped.name]) dayCcc[mapped.name] = { total: 0, over30: 0, code: mapped.code || '' };
        dayCcc[mapped.name].total += tot;
        dayCcc[mapped.name].over30 += o30;
        cccMap[mapped.name] = mapped.code || cccMap[mapped.name] || '';
      }
    }

    if (zTot <= 0 && offices.length === 0 && Number(working.total) > 0) {
      zTot = Number(working.total) || 0;
      zO30 = Number(working.over30) || 0;
    }
    if (zTot <= 0) continue;

    parsedDays.push({ dateKey, zTot, zO30, dayReg, dayDiv, dayCcc });
  }

  const regionOut = {};
  const divisionOut = {};
  const cccOut = {};
  for (const r of Object.keys(regionMap)) regionOut[r] = { total: [], over30: [] };
  for (const d of Object.keys(divisionMap)) divisionOut[d] = { total: [], over30: [] };
  for (const c of Object.keys(cccMap)) cccOut[c] = { code: cccMap[c], total: [], over30: [] };

  for (const pd of parsedDays) {
    days.push(pd.dateKey);
    zoneTotal.push(pd.zTot);
    zoneOver30.push(pd.zO30);
    for (const r of Object.keys(regionOut)) {
      const hit = pd.dayReg[r];
      regionOut[r].total.push(hit ? hit.total : null);
      regionOut[r].over30.push(hit ? hit.over30 : null);
    }
    for (const d of Object.keys(divisionOut)) {
      const hit = pd.dayDiv[d];
      divisionOut[d].total.push(hit ? hit.total : null);
      divisionOut[d].over30.push(hit ? hit.over30 : null);
    }
    for (const c of Object.keys(cccOut)) {
      const hit = pd.dayCcc[c];
      cccOut[c].total.push(hit ? hit.total : null);
      cccOut[c].over30.push(hit ? hit.over30 : null);
    }
  }

  const data = {
    status: 'success',
    zoneId: z,
    zoneName: lookup.zoneName,
    days,
    zone: { total: zoneTotal, over30: zoneOver30 },
    region: regionOut,
    division: divisionOut,
    ccc: cccOut
  };
  trendCache[z] = { sig, data };
  return data;
}

function summarizeNscCsv(csvText, zoneId) {
  const lookup = buildZoneLookup(zoneId);
  const lines = String(csvText || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return null;
  const headers = parseCsvLine(lines[0]).map((h) => h.trim().toUpperCase());
  const idx = (names) => {
    for (const n of names) {
      const i = headers.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const iCcc = idx(['CCC_CODE', 'CCC']);
  const iSupp = idx(['SUPP_OFF', 'CCC_NAME', 'OFFICE_NAME']);
  const iDiv = idx(['DIVN_NAME', 'DIVISION']);
  const iReg = idx(['REG', 'REGION']);
  const iDelay = idx(['DELAY_IN_SC', 'DELAY_DAYS', 'DELAY']);
  const iPole = idx(['NO_OF_POLES', 'POLES', 'POLE_COUNT']);

  const byOffice = Object.create(null);
  let total = 0;
  let over30 = 0;
  let pole = 0;
  let poleOver30 = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const cccCode = iCcc >= 0 ? String(cols[iCcc] || '').trim() : '';
    const supp = iSupp >= 0 ? String(cols[iSupp] || '').trim() : '';
    const div = iDiv >= 0 ? String(cols[iDiv] || '').trim() : '';
    const reg = iReg >= 0 ? String(cols[iReg] || '').trim() : '';
    const mapped = mapOfficeRow({ ccc: cccCode, supp, division: div, region: reg }, lookup);
    if (!mapped) continue;

    const delayDays = iDelay >= 0 ? Number(cols[iDelay]) : NaN;
    const isOver30 = Number.isFinite(delayDays) && delayDays > 30;
    const poles = iPole >= 0 ? Number(cols[iPole]) : 0;
    const hasPole = Number.isFinite(poles) && poles > 0;

    total++;
    if (isOver30) over30++;
    if (hasPole) {
      pole++;
      if (isOver30) poleOver30++;
    }

    const key = mapped.code || mapped.name;
    if (!byOffice[key]) {
      byOffice[key] = {
        ccc: mapped.code || cccCode,
        region: mapped.region,
        division: mapped.division,
        supp: mapped.name,
        total: 0,
        over30: 0,
        pole: 0,
        poleOver30: 0
      };
    }
    byOffice[key].total++;
    if (isOver30) byOffice[key].over30++;
    if (hasPole) {
      byOffice[key].pole++;
      if (isOver30) byOffice[key].poleOver30++;
    }
  }

  return {
    kind: 'working',
    total,
    over30,
    pole,
    poleOver30,
    offices: Object.values(byOffice).sort((a, b) => String(a.ccc).localeCompare(String(b.ccc)))
  };
}

function normalizeDateKey(raw) {
  const s = String(raw || '').trim();
  if (DATE_RE.test(s)) return s;
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return new Date().toISOString().slice(0, 10);
}

function recordSnapshot(zoneId, reportDate, csvText) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  const dateKey = normalizeDateKey(reportDate);
  const working = summarizeNscCsv(csvText, z);
  if (!working || !working.total) {
    throw Object.assign(new Error('No valid zone rows to snapshot.'), { status: 400 });
  }
  const dir = snapDir(z);
  fs.mkdirSync(dir, { recursive: true });
  const doc = {
    reportDate: dateKey,
    at: new Date().toISOString(),
    working
  };
  const tmp = path.join(dir, `.${dateKey}.json.tmp.${process.pid}`);
  const target = path.join(dir, `${dateKey}.json`);
  fs.writeFileSync(tmp, JSON.stringify(doc), 'utf8');
  fs.renameSync(tmp, target);
  delete trendCache[z];
  return { reportDate: dateKey, total: working.total, over30: working.over30, offices: working.offices.length };
}

function deleteSnapshot(zoneId, dateKey) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  const d = String(dateKey || '').trim();
  if (!DATE_RE.test(d)) throw Object.assign(new Error('Invalid date (YYYY-MM-DD required).'), { status: 400 });
  const target = path.join(snapDir(z), `${d}.json`);
  let deleted = false;
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
    deleted = true;
  }
  delete trendCache[z];
  return { date: d, deleted };
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text;
}

async function handle(req, res, url) {
  try {
    if (req.method === 'GET' && url.pathname === '/api/zones-vm/nsc-snapshots') {
      const zoneId = url.searchParams.get('zone') || url.searchParams.get('zoneId') || 'malda';
      const data = readZoneTrend(zoneId);
      return jsonOut(res, 200, data);
    }
    if (req.method === 'POST' && url.pathname === '/api/zones-vm/nsc-snapshots/record') {
      const zoneId = url.searchParams.get('zone') || url.searchParams.get('zoneId') || 'malda';
      const reportDate = url.searchParams.get('reportDate') || '';
      const raw = await readBody(req);
      let csvText = raw;
      let rd = reportDate;
      let zid = zoneId;
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (ct.includes('application/json')) {
        const body = raw ? JSON.parse(raw) : {};
        csvText = body.csvText || '';
        rd = body.reportDate || rd;
        zid = body.zoneId || zid;
      }
      const out = recordSnapshot(zid, rd, csvText);
      return jsonOut(res, 200, { status: 'success', ...out });
    }
    if (req.method === 'POST' && url.pathname === '/api/zones-vm/nsc-snapshots/delete') {
      const raw = await readBody(req);
      const body = raw ? JSON.parse(raw) : {};
      const out = deleteSnapshot(body.zoneId || 'malda', body.date);
      return jsonOut(res, 200, { status: 'success', ...out });
    }
    return jsonOut(res, 404, { status: 'error', error: 'Not found.' });
  } catch (err) {
    const status = err && err.status >= 400 && err.status < 600 ? err.status : 500;
    return jsonOut(res, status, { status: 'error', error: String(err && err.message ? err.message : err) });
  }
}

module.exports = {
  readZoneTrend,
  recordSnapshot,
  deleteSnapshot,
  handle
};
