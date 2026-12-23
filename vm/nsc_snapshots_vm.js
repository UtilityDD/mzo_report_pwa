'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ZONES_DIR = () => String(process.env.MZO_ZONES_DATA_DIR || '/opt/mzo/data/zones');
const ZONES_CONFIG_PATHS = [
  process.env.MZO_ZONES_CONFIG || '',
  '/opt/mzo/config/zones.json',
  path.join(__dirname, '..', 'config', 'zones.json')
].filter(Boolean);

const ZONE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_DATASETS = new Set(['nsc', 'pending_mc', 'defective', 'cmo', 'docket', 'capex']);

const DATASET_META = {
  nsc: { label: 'Pending NSC', secondaryLabel: '>30 Days' },
  pending_mc: { label: 'Pending Master Card', secondaryLabel: '>3 Months' },
  defective: { label: 'Defective Meter', secondaryLabel: '>10 Years' },
  cmo: { label: 'CMO Grievances', secondaryLabel: '>15 Days' },
  docket: { label: 'Open Dockets', secondaryLabel: '>48h Overdue' },
  capex: { label: 'Advance to Vendor (₹ Cr)', secondaryLabel: 'Items >180d' }
};

// Keep these sets aligned with docket.html (Critical / Technical fault classification).
const DOCKET_CRITICAL_FAULTS = new Set([
  'Conductor snap',
  'Breakage or uprooting of pole',
  'Flashing/Glowing',
  'Dis. transformer problem'
]);
const DOCKET_TECHNICAL_FAULTS = new Set([
  'Meter defective and No Power', 'Meter (Tampering)',
  'Service (main) problem', 'Service (main) problem (UG cable)', 'Service(main) problem(OH Line)',
  'Breakage or uprooting of pole', 'Flashing/Glowing', 'No power',
  'Dis. transformer problem', 'Voltage fluctuation', 'Insulator break at pole',
  'Earthing problem', 'Fuse problem', 'Alteration of Services',
  'Load Shedding Problem', 'Bird fault', 'Conductor snap',
  'LT wire problem', 'Sagging of wire', 'Single phasing',
  'Voltage complaint', 'Cable fault', 'Cable fault where RMU exists',
  'Cable fault where no RMU exists', 'Frequent tripping', 'Short circuit',
  'Problem in Shifting of Meter', 'Tree fault'
]);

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

// RFC-4180 multi-line CSV parser (handles quoted fields with embedded newlines like CMO remarks)
function parseCsvRows(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.length > 1 || (row.length === 1 && row[0].trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    if (row.length > 1 || (row.length === 1 && row[0].trim() !== '')) rows.push(row);
  }
  return rows;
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
    if (regObj.prefix) {
      // Regional Office bulk consumer code (<regionPrefix>0000), derived from config/zones.json.
      const code = String(regObj.prefix).padEnd(7, '0');
      const bulk = {
        code,
        region: regName,
        division: regName + ' Regional Bulk',
        name: regName + ' Regional Office (Bulk)',
        bulk: true
      };
      byCode[code] = bulk;
      byName[bulk.name.toLowerCase()] = bulk;
    }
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

function snapDir(zoneId, dataset) {
  const ds = String(dataset || 'nsc').trim().toLowerCase();
  if (ds === 'nsc') return path.join(ZONES_DIR(), zoneId, 'nsc_snapshots');
  return path.join(ZONES_DIR(), zoneId, 'trends', ds);
}

function mapOfficeRow(row, lookup) {
  const code = String(row.ccc || row.CCC_CODE || '').trim();
  if (code && lookup.byCode[code]) return lookup.byCode[code];
  const supp = String(row.supp || row.SUPP_OFF || '').trim().replace(/\s+ccc$/i, '').trim();
  if (supp && lookup.byName[supp.toLowerCase()]) return lookup.byName[supp.toLowerCase()];
  const divRaw = String(row.division || row.DIVN_NAME || '').trim().replace(/\s+division$/i, '').replace(/divisioin/i, '').trim();
  const divKey = divRaw.toLowerCase();
  if (divKey && lookup.divCanonical[divKey]) {
    const divName = lookup.divCanonical[divKey];
    const regName = lookup.divToRegion[divKey] || '';
    return { region: regName, division: divName, name: supp || code || divName, code };
  }
  return null;
}

function parseFlexibleDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function toIsoDate(d) {
  if (!d || isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function normalizeDateKey(raw) {
  const s = String(raw || '').trim();
  if (DATE_RE.test(s)) return s;
  const parsed = parseFlexibleDate(s);
  if (parsed) return toIsoDate(parsed);
  return new Date().toISOString().slice(0, 10);
}

// Docket snapshots are keyed by reportDate in IST (one file per calendar day).
function docketDateKey(raw) {
  const s = String(raw || '').trim();
  if (DATE_RE.test(s)) return s;
  const parsed = parseFlexibleDate(s);
  if (!parsed) return new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    return new Date(parsed.getTime() + 19800000).toISOString().slice(0, 10);
  }
  return toIsoDate(parsed);
}

function readZoneTrend(zoneId, dataset) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  const ds = String(dataset || 'nsc').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  if (!VALID_DATASETS.has(ds)) throw Object.assign(new Error('Invalid dataset: ' + ds), { status: 400 });

  const meta = DATASET_META[ds] || { label: ds, secondaryLabel: 'Aged' };
  const dir = snapDir(z, ds);
  const cacheKey = z + ':' + ds;
  if (!fs.existsSync(dir)) {
    return {
      status: 'success', zoneId: z, dataset: ds, label: meta.label, secondaryLabel: meta.secondaryLabel,
      days: [], zone: { total: [], over30: [] }, region: {}, division: {}, ccc: {}
    };
  }

  const files = fs.readdirSync(dir).filter((f) => DATE_RE.test(f.replace(/\.json$/, '')) && f.endsWith('.json')).sort();
  const sig = files.map((f) => {
    try { return f + ':' + fs.statSync(path.join(dir, f)).mtimeMs; } catch (_) { return f; }
  }).join('|');
  if (trendCache[cacheKey] && trendCache[cacheKey].sig === sig) return trendCache[cacheKey].data;

  const lookup = buildZoneLookup(z);
  const isCmo = ds === 'cmo';
  const days = [];
  const regionMap = Object.create(null);
  const divisionMap = Object.create(null);
  const cccMap = Object.create(null);

  const isDocket = ds === 'docket';
  const metricKeys = isDocket ? ['total', 'sla48', 'tech', 'crit', 'over30'] : ['total', 'over30'];
  const bucketOf = () => ({
    total: 0, over30: 0, sla48: 0, tech: 0, crit: 0,
    has: { total: false, over30: false, sla48: false, tech: false, crit: false }
  });
  const addRow = (bucket, o) => {
    bucket.total += Number(o.total) || 0;
    bucket.has.total = true;
    const legacyAged = Number(o.over30 != null ? o.over30 : o.aged) || 0;
    if (isDocket && o.sla48 != null) {
      bucket.sla48 += Number(o.sla48) || 0;
      bucket.has.sla48 = true;
    } else {
      bucket.over30 += legacyAged;
      bucket.has.over30 = true;
    }
    if (o.tech != null) { bucket.tech += Number(o.tech) || 0; bucket.has.tech = true; }
    if (o.crit != null) { bucket.crit += Number(o.crit) || 0; bucket.has.crit = true; }
  };
  const metricVal = (bucket, key) => {
    if (!bucket) return null;
    if (key === 'over30') {
      if (isDocket) return bucket.has.sla48 ? bucket.sla48 : (bucket.has.over30 ? bucket.over30 : null);
      return bucket.has.over30 ? bucket.over30 : null;
    }
    return bucket.has[key] ? bucket[key] : null;
  };
  const initSeries = (code) => {
    const s = { total: [], over30: [] };
    if (isDocket) { s.tech = []; s.crit = []; s.sla48 = []; }
    if (code !== undefined) s.code = code;
    return s;
  };

  const parsedDays = [];
  for (const file of files) {
    const dateKey = file.replace(/\.json$/, '');
    let doc;
    try { doc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch (_) { continue; }
    const working = (doc && doc.working) || doc || {};
    const offices = Array.isArray(working.offices) ? working.offices : [];
    const dayZone = bucketOf();
    const dayReg = Object.create(null);
    const dayDiv = Object.create(null);
    const dayCcc = Object.create(null);

    for (const o of offices) {
      let mapped;
      if (isCmo) {
        // CMO groups by District (stored in region) and Pending With (stored in division)
        mapped = {
          region: String(o.region || o.district || '').trim(),
          division: String(o.division || o.pendingWith || '').trim(),
          name: '',
          code: ''
        };
      } else {
        mapped = mapOfficeRow(o, lookup);
        if (!mapped) continue;
      }
      addRow(dayZone, o);

      if (mapped.region) {
        if (!dayReg[mapped.region]) dayReg[mapped.region] = bucketOf();
        addRow(dayReg[mapped.region], o);
        regionMap[mapped.region] = true;
      }
      if (mapped.division) {
        if (!dayDiv[mapped.division]) dayDiv[mapped.division] = bucketOf();
        addRow(dayDiv[mapped.division], o);
        divisionMap[mapped.division] = true;
      }
      if (mapped.name) {
        if (!dayCcc[mapped.name]) dayCcc[mapped.name] = bucketOf();
        addRow(dayCcc[mapped.name], o);
        cccMap[mapped.name] = mapped.code || cccMap[mapped.name] || '';
      }
    }

    if (dayZone.total <= 0 && offices.length === 0 && Number(working.total) > 0) addRow(dayZone, working);
    if (dayZone.total <= 0) continue;

    parsedDays.push({ dateKey, dayZone, dayReg, dayDiv, dayCcc });
  }

  const zoneOut = initSeries();
  const regionOut = {};
  const divisionOut = {};
  const cccOut = {};
  for (const r of Object.keys(regionMap)) regionOut[r] = initSeries();
  for (const d of Object.keys(divisionMap)) divisionOut[d] = initSeries();
  for (const c of Object.keys(cccMap)) cccOut[c] = initSeries(cccMap[c]);

  for (const pd of parsedDays) {
    days.push(pd.dateKey);
    for (const key of metricKeys) zoneOut[key].push(metricVal(pd.dayZone, key));
    for (const r of Object.keys(regionOut)) {
      for (const key of metricKeys) regionOut[r][key].push(metricVal(pd.dayReg[r], key));
    }
    for (const d of Object.keys(divisionOut)) {
      for (const key of metricKeys) divisionOut[d][key].push(metricVal(pd.dayDiv[d], key));
    }
    for (const c of Object.keys(cccOut)) {
      for (const key of metricKeys) cccOut[c][key].push(metricVal(pd.dayCcc[c], key));
    }
  }

  const data = {
    status: 'success',
    zoneId: z,
    zoneName: lookup.zoneName,
    dataset: ds,
    label: meta.label,
    secondaryLabel: meta.secondaryLabel,
    metrics: isDocket ? ['tech', 'crit', 'sla48'] : [],
    days,
    zone: zoneOut,
    region: regionOut,
    division: divisionOut,
    ccc: cccOut
  };
  trendCache[cacheKey] = { sig, data };
  return data;
}

function summarizeDatasetCsv(dataset, csvText, zoneId, explicitReportDate) {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return null;
  const headers = rows[0].map((h) => String(h || '').trim().toUpperCase());
  const idx = (names) => {
    for (const n of names) {
      const i = headers.indexOf(n.toUpperCase());
      if (i >= 0) return i;
    }
    return -1;
  };
  const lookup = buildZoneLookup(zoneId);
  const byKey = Object.create(null);
  let total = 0;
  let over30 = 0;
  let detectedDate = '';

  if (dataset === 'nsc') {
    const iCcc = idx(['CCC_CODE', 'CCC']);
    const iSupp = idx(['SUPP_OFF', 'CCC_NAME', 'OFFICE_NAME']);
    const iDiv = idx(['DIVN_NAME', 'DIVISION']);
    const iReg = idx(['REG', 'REGION']);
    const iDelay = idx(['DELAY_IN_SC', 'DELAY_DAYS', 'DELAY']);
    const iToday = idx(['TODAY', 'REPORT_DATE']);
    for (let i = 1; i < rows.length; i++) {
      const c = rows[i];
      if (!detectedDate && iToday >= 0 && c[iToday]) detectedDate = normalizeDateKey(c[iToday]);
      const mapped = mapOfficeRow({
        ccc: iCcc >= 0 ? c[iCcc] : '',
        supp: iSupp >= 0 ? c[iSupp] : '',
        division: iDiv >= 0 ? c[iDiv] : '',
        region: iReg >= 0 ? c[iReg] : ''
      }, lookup);
      if (!mapped) continue;
      const d = iDelay >= 0 ? Number(c[iDelay]) : NaN;
      const aged = Number.isFinite(d) && d > 30 ? 1 : 0;
      total++; over30 += aged;
      const k = mapped.code || mapped.name;
      if (!byKey[k]) byKey[k] = { ccc: mapped.code, region: mapped.region, division: mapped.division, supp: mapped.name, total: 0, over30: 0 };
      byKey[k].total++; byKey[k].over30 += aged;
    }
  } else if (dataset === 'pending_mc') {
    const iCcc = idx(['SUBSTR(A.SUPP_OFF,-7,7)', 'SUBSTR(A-SUPP_OFF,-7,7)', 'CCC_CODE']);
    const iSupp = idx(['CCC', 'SUPP_OFF']);
    const iDiv = idx(['DIVISION', 'DIVN']);
    const iReg = idx(['REGION']);
    const iRep = idx(['REPORT DATE', 'REPORT_DATE']);
    const iInst = idx(['METER INSTALLATION DATE', 'COLL_DATE']);
    let maxRepMs = 0;
    for (let i = 1; i < rows.length; i++) {
      const c = rows[i];
      const repD = iRep >= 0 ? parseFlexibleDate(c[iRep]) : null;
      if (repD && repD.getTime() > maxRepMs) { maxRepMs = repD.getTime(); detectedDate = toIsoDate(repD); }
    }
    const refMs = maxRepMs || (explicitReportDate ? (parseFlexibleDate(explicitReportDate) || new Date()).getTime() : Date.now());
    for (let i = 1; i < rows.length; i++) {
      const c = rows[i];
      const mapped = mapOfficeRow({
        ccc: iCcc >= 0 ? c[iCcc] : '',
        supp: iSupp >= 0 ? c[iSupp] : '',
        division: iDiv >= 0 ? c[iDiv] : '',
        region: iReg >= 0 ? c[iReg] : ''
      }, lookup);
      if (!mapped) continue;
      const instD = iInst >= 0 ? parseFlexibleDate(c[iInst]) : null;
      const aged = instD && ((refMs - instD.getTime()) / 86400000) > 90 ? 1 : 0;
      total++; over30 += aged;
      const k = mapped.code || mapped.name;
      if (!byKey[k]) byKey[k] = { ccc: mapped.code, region: mapped.region, division: mapped.division, supp: mapped.name, total: 0, over30: 0 };
      byKey[k].total++; byKey[k].over30 += aged;
    }
  } else if (dataset === 'defective') {
    const iCcc = idx(['CCC_CODE']);
    const iDiv = idx(['DIVISION']);
    const iReg = idx(['REGION']);
    const iRep = idx(['REPORT_AS_ON']);
    const iTot = idx(['TOTAL']);
    const iO10 = idx(['OVER10']);
    for (let i = 1; i < rows.length; i++) {
      const c = rows[i];
      if (!detectedDate && iRep >= 0 && c[iRep]) detectedDate = normalizeDateKey(c[iRep]);
      const mapped = mapOfficeRow({
        ccc: iCcc >= 0 ? c[iCcc] : '',
        division: iDiv >= 0 ? c[iDiv] : '',
        region: iReg >= 0 ? c[iReg] : ''
      }, lookup);
      if (!mapped) continue;
      const t = iTot >= 0 ? (Number(c[iTot]) || 0) : 1;
      const a = iO10 >= 0 ? (Number(c[iO10]) || 0) : 0;
      total += t; over30 += a;
      const k = mapped.code || mapped.name;
      if (!byKey[k]) byKey[k] = { ccc: mapped.code, region: mapped.region, division: mapped.division, supp: mapped.name, total: 0, over30: 0 };
      byKey[k].total += t; byKey[k].over30 += a;
    }
  } else if (dataset === 'cmo') {
    const iDist = idx(['DISTRICT']);
    const iPend = idx(['PENDING WITH']);
    const iRep = idx(['REPORT DATE']);
    const iSince = idx(['GRIEVANCE SINCE']);
    const allowedDistricts = new Set(['Malda', 'Uttar Dinajpur', 'Dakshin Dinajpur']);
    let maxRepMs = 0;
    for (let i = 1; i < rows.length; i++) {
      const c = rows[i];
      const dist = iDist >= 0 ? String(c[iDist] || '').trim() : '';
      if (zoneId === 'malda' && dist && !allowedDistricts.has(dist)) continue;
      const repD = iRep >= 0 ? parseFlexibleDate(c[iRep]) : null;
      if (repD && repD.getTime() > maxRepMs) { maxRepMs = repD.getTime(); detectedDate = toIsoDate(repD); }
      const pend = iPend >= 0 ? String(c[iPend] || '').trim() : '';
      if (!pend || pend === 'Disposed / pending with HQ') continue;
      const days = iSince >= 0 ? parseInt(c[iSince], 10) : NaN;
      const aged = !isNaN(days) && days >= 15 ? 1 : 0;
      total++; over30 += aged;
      const k = dist + '|' + pend;
      if (!byKey[k]) byKey[k] = { region: dist, division: pend, total: 0, over30: 0 };
      byKey[k].total++; byKey[k].over30 += aged;
    }
  } else if (dataset === 'docket') {
    const iCcc = idx(['CCC_CODE', 'CCC']);
    const iSupp = idx(['CCC_NAME', 'SUPP_OFF']);
    const iCrn = idx(['DOC_CRN_DT']);
    const iProb = idx(['PROB_TYPE', 'PROBLEM_TYPE']);
    // Compare local wall times at the actual IST upload time or end of a past reporting day.
    const nowIst = new Date(Date.now() + 19800000);
    const dateKey = docketDateKey(explicitReportDate);
    const refMs = Math.min(Date.parse(dateKey + 'T23:59:59Z'), nowIst.getTime());
    detectedDate = dateKey;
    let tech = 0, crit = 0, sla48 = 0;
    for (let i = 1; i < rows.length; i++) {
      const c = rows[i];
      const mapped = mapOfficeRow({
        ccc: iCcc >= 0 ? c[iCcc] : '',
        supp: iSupp >= 0 ? c[iSupp] : ''
      }, lookup);
      if (!mapped) continue;
      const prob = iProb >= 0 ? String(c[iProb] || '').trim() : '';
      const isCrit = DOCKET_CRITICAL_FAULTS.has(prob) ? 1 : 0;
      const isTech = DOCKET_TECHNICAL_FAULTS.has(prob) ? 1 : 0;
      const d = iCrn >= 0 ? parseFlexibleDate(c[iCrn]) : null;
      const created = d && Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
      const aged48 = d && (refMs - created) > 172800000 ? 1 : 0;
      total++;
      tech += isTech;
      crit += isCrit;
      sla48 += aged48;
      const k = mapped.code || mapped.name;
      if (!byKey[k]) byKey[k] = {
        ccc: mapped.code, region: mapped.region, division: mapped.division, supp: mapped.name,
        total: 0, tech: 0, crit: 0, sla48: 0
      };
      const row = byKey[k];
      row.total++; row.tech += isTech; row.crit += isCrit; row.sla48 += aged48;
    }
    over30 = sla48;
    return {
      reportDate: dateKey,
      working: {
        kind: dataset,
        total,
        over30,
        tech,
        crit,
        sla48,
        offices: Object.values(byKey)
      }
    };
  } else if (dataset === 'capex') {
    const iDt = idx(['REPORTING DATE', 'REPORTING_DATE']);
    const iCc = idx(['COST CENTRE', 'COST CENTER', 'COST_CENTRE', 'COST_CENTER']);
    const iVal = idx(['NET BALANCE VALUE', 'NET_BALANCE_VALUE']);
    const iAge = idx(['AGEING IN DAYS', 'AGEING_IN_DAYS', 'AGING_IN_DAYS']);
    let ccMap = null;
    try {
      // Repo root locally; the VM keeps the same JSON under data/snapshots.
      const ccPaths = [
        path.join(__dirname, '..', 'costcenter.json'),
        '/opt/mzo/data/snapshots/costcenter.json',
        path.join(__dirname, '..', 'data', 'costcenter.json')
      ];
      const ccPath = ccPaths.find((p) => fs.existsSync(p));
      if (ccPath) {
        const arr = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
        if (Array.isArray(arr)) {
          ccMap = Object.create(null);
          arr.forEach((x) => {
            const k = String(x.costCenter || x.COST_CENTER || x['Cost Cen_Code'] || x.code || '').trim();
            if (k) ccMap[k] = { division: String(x.division || x.DIVISION || x['Division Name'] || '').trim(), unit: String(x.unit || x.UNIT || x['Unit Name'] || x.name || '').trim() };
          });
        }
      }
    } catch (_) {}
    let totalRupees = 0;
    for (let i = 1; i < rows.length; i++) {
      const c = rows[i];
      if (!detectedDate && iDt >= 0 && c[iDt]) detectedDate = String(c[iDt]).trim();
      const rawVal = iVal >= 0 ? Number(String(c[iVal] || '0').replace(/,/g, '')) : 0;
      if (!isFinite(rawVal) || rawVal === 0) continue;
      const cc = iCc >= 0 ? String(c[iCc] || '').trim() : '';
      const mapped = mapOfficeRow({ ccc: cc, supp: cc }, lookup);
      const fromCc = ccMap && cc ? ccMap[cc] : null;
      const divFromCc = fromCc && fromCc.division
        ? mapOfficeRow({ division: fromCc.division }, lookup)
        : null;
      const region = (mapped && mapped.region) || (divFromCc && divFromCc.region) || '';
      const division = (mapped && mapped.division) || (divFromCc && divFromCc.division) || (fromCc && fromCc.division) || cc || 'Other';
      const supp = (mapped && mapped.name) || (fromCc && fromCc.unit) || cc || 'Other';
      const code = (mapped && mapped.code) || cc;
      const age = iAge >= 0 ? (Number(String(c[iAge] || '0').replace(/,/g, '')) || 0) : 0;
      totalRupees += rawVal;
      const aged = age > 180 ? 1 : 0;
      over30 += aged;
      const k = code || supp;
      if (!byKey[k]) byKey[k] = { ccc: code, region, division, supp, total: 0, over30: 0 };
      byKey[k].total += rawVal;
      byKey[k].over30 += aged;
    }
    total = Math.round((totalRupees / 1e7) * 100) / 100;
    Object.values(byKey).forEach((o) => { o.total = Math.round((o.total / 1e7) * 100) / 100; });
  }

  return {
    reportDate: normalizeDateKey(explicitReportDate || detectedDate),
    working: {
      kind: dataset,
      total,
      over30,
      offices: Object.values(byKey)
    }
  };
}

function recordSnapshot(zoneId, dataset, reportDate, csvText) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  const ds = String(dataset || 'nsc').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  if (!VALID_DATASETS.has(ds)) throw Object.assign(new Error('Invalid dataset: ' + ds), { status: 400 });

  const sum = summarizeDatasetCsv(ds, csvText, z, reportDate);
  if (!sum || !sum.working || !sum.working.total) {
    throw Object.assign(new Error('No valid zone rows to snapshot for ' + ds), { status: 400 });
  }
  const dateKey = sum.reportDate;
  const dir = snapDir(z, ds);
  fs.mkdirSync(dir, { recursive: true });
  const doc = {
    reportDate: dateKey,
    at: new Date().toISOString(),
    working: sum.working
  };
  const tmp = path.join(dir, `.${dateKey}.json.tmp.${process.pid}`);
  const target = path.join(dir, `${dateKey}.json`);
  const overwritten = fs.existsSync(target);
  fs.writeFileSync(tmp, JSON.stringify(doc), 'utf8');
  // One file per calendar day: a second publish on the same day replaces that day's snapshot.
  fs.renameSync(tmp, target);
  delete trendCache[z + ':' + ds];
  return { dataset: ds, reportDate: dateKey, overwritten, total: sum.working.total, over30: sum.working.over30, offices: sum.working.offices.length };
}

function recordSnapshotFromGz(zoneId, dataset, reportDate) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  const ds = String(dataset || '').trim().toLowerCase();
  if (!VALID_DATASETS.has(ds)) return null;
  const gzPath = path.join(ZONES_DIR(), z, ds + '.csv.gz');
  if (!fs.existsSync(gzPath)) return null;
  const csvText = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');
  return recordSnapshot(z, ds, reportDate || '', csvText);
}

function deleteSnapshot(zoneId, dataset, dateKey) {
  const z = String(zoneId || 'malda').trim().toLowerCase();
  const ds = String(dataset || 'nsc').trim().toLowerCase();
  if (!ZONE_RE.test(z)) throw Object.assign(new Error('Invalid zoneId'), { status: 400 });
  if (!VALID_DATASETS.has(ds)) throw Object.assign(new Error('Invalid dataset: ' + ds), { status: 400 });
  const d = String(dateKey || '').trim();
  if (!DATE_RE.test(d)) throw Object.assign(new Error('Invalid date (YYYY-MM-DD required).'), { status: 400 });
  const target = path.join(snapDir(z, ds), `${d}.json`);
  let deleted = false;
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
    deleted = true;
  }
  delete trendCache[z + ':' + ds];
  return { dataset: ds, date: d, deleted };
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text;
}

async function handle(req, res, url) {
  try {
    const p = url.pathname;
    const trendPathDs = /^\/api\/zones-vm\/trends\/([a-z_]+)$/.exec(p);
    if (req.method === 'GET' && (p === '/api/zones-vm/nsc-snapshots' || p === '/api/zones-vm/trends' || trendPathDs)) {
      const zoneId = url.searchParams.get('zone') || url.searchParams.get('zoneId') || 'malda';
      const dataset = p === '/api/zones-vm/nsc-snapshots' ? 'nsc' : (trendPathDs ? trendPathDs[1] : (url.searchParams.get('dataset') || 'nsc'));
      return jsonOut(res, 200, readZoneTrend(zoneId, dataset));
    }
    if (req.method === 'POST' && (p === '/api/zones-vm/nsc-snapshots/record' || p === '/api/zones-vm/trends/record')) {
      const zoneId = url.searchParams.get('zone') || url.searchParams.get('zoneId') || 'malda';
      const dataset = p === '/api/zones-vm/nsc-snapshots/record' ? 'nsc' : (url.searchParams.get('dataset') || 'nsc');
      const reportDate = url.searchParams.get('reportDate') || '';
      const raw = await readBody(req);
      let csvText = raw, rd = reportDate, zid = zoneId, ds = dataset;
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (ct.includes('application/json')) {
        const body = raw ? JSON.parse(raw) : {};
        csvText = body.csvText || '';
        rd = body.reportDate || rd;
        zid = body.zoneId || zid;
        ds = body.dataset || ds;
      }
      const out = recordSnapshot(zid, ds, rd, csvText);
      return jsonOut(res, 200, { status: 'success', ...out });
    }
    if (req.method === 'POST' && p === '/api/zones-vm/trends/seed-from-gz') {
      const zoneId = url.searchParams.get('zone') || url.searchParams.get('zoneId') || 'malda';
      const reqDs = url.searchParams.get('dataset') || '';
      const list = reqDs ? [reqDs] : ['pending_mc', 'defective', 'cmo', 'docket'];
      const results = {};
      for (const ds of list) {
        try {
          results[ds] = recordSnapshotFromGz(zoneId, ds, '') || { skipped: true };
        } catch (err) {
          results[ds] = { error: err.message };
        }
      }
      return jsonOut(res, 200, { status: 'success', zoneId, results });
    }
    if (req.method === 'POST' && (p === '/api/zones-vm/nsc-snapshots/delete' || p === '/api/zones-vm/trends/delete')) {
      const raw = await readBody(req);
      const body = raw ? JSON.parse(raw) : {};
      const ds = p === '/api/zones-vm/nsc-snapshots/delete' ? 'nsc' : (body.dataset || 'nsc');
      const out = deleteSnapshot(body.zoneId || 'malda', ds, body.date);
      return jsonOut(res, 200, { status: 'success', ...out });
    }
    return jsonOut(res, 404, { status: 'error', error: 'Not found.' });
  } catch (err) {
    const status = err && err.status >= 400 && err.status < 600 ? err.status : 500;
    return jsonOut(res, status, { status: 'error', error: String(err && err.message ? err.message : err) });
  }
}

module.exports = {
  VALID_DATASETS,
  parseCsvRows,
  readZoneTrend,
  recordSnapshot,
  recordSnapshotFromGz,
  deleteSnapshot,
  handle
};
