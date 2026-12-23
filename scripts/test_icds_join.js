'use strict';

/**
 * ICDS Connection must load CACHE_ICDS_APLUS and CACHE_ICDS_A, not CACHE_ICDS.
 * Sample rows use the published sheet headers, including trailing spaces.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const hub = fs.readFileSync(path.join(ROOT, 'mzo_data_hub.js'), 'utf8');
const page = fs.readFileSync(path.join(ROOT, 'icds.html'), 'utf8');

assert.ok(hub.includes("key: 'CACHE_ICDS_APLUS'"));
assert.ok(hub.includes("key: 'CACHE_ICDS_A'"));
assert.ok(!/key:\s*'CACHE_ICDS'/.test(hub));
assert.ok(!page.includes("CACHE_ICDS'"));
assert.ok(page.includes("CACHE_ICDS_APLUS"));
assert.ok(page.includes("CACHE_ICDS_A"));
assert.ok(page.includes("/api/icds/updates"));
assert.ok(page.includes("/api/icds/update"));

function parseCsv(text) {
  const s = String(text || '');
  if (!s.trim()) return [];
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim().replace(/^\uFEFF/, ''));
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const obj = {};
    for (let c = 0; c < headers.length; c++) obj[headers[c]] = rows[r][c] != null ? rows[r][c] : '';
    out.push(obj);
  }
  return out;
}

function pick(row, keys) {
  for (const k of keys) {
    if (row[k] != null && String(row[k]).trim() !== '') return String(row[k]).trim();
  }
  const normMap = {};
  Object.keys(row).forEach((rk) => { normMap[rk.trim().toUpperCase()] = row[rk]; });
  for (const k of keys) {
    const v = normMap[k.toUpperCase()];
    if (v != null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

const sandbox = {
  window: {},
  document: { readyState: 'complete', getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
  localStorage: { getItem: () => JSON.stringify({ role: 'admin', Username: 'tester' }) },
  console
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'mzo_scope.js'), 'utf8'), sandbox);
const MzoScope = sandbox.MzoScope;
assert.ok(MzoScope && MzoScope.parentOfCcc, 'MzoScope loaded');
if (typeof MzoScope.loadZones === 'function') {
  MzoScope.loadZones(JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'zones.json'), 'utf8')));
}

function mapDistrictToRegion(rawDistrict, fallbackRegion) {
  const s = String(rawDistrict || '').trim();
  const u = s.toUpperCase();
  if (u.includes('DAKSHIN') || u.includes('SOUTH') || u === 'DD' || u.includes('BALURGHAT')) return 'Dakshin Dinajpur';
  if (u.includes('MALDA') || u.includes('MALDAH')) return 'Malda';
  if (u.includes('UTTAR') || u.includes('NORTH') || u === 'UD' || u.includes('RAIGANJ')) return 'Uttar Dinajpur';
  return s || fallbackRegion || '';
}

function enrichIcdsRow(row, priority) {
  const out = Object.assign({}, row);
  out.priority = priority;
  const code = pick(out, ['CCC CODE', 'CCC_CODE', 'CCC Code']);
  let cccName = pick(out, ['CCC NAME', 'CCC', 'CCC_NAME', 'SUPP_OFF']);
  let division = pick(out, ['DIVISION', 'DIV']);
  let region = mapDistrictToRegion(pick(out, ['REGION', 'DISTRICT']));
  if (code) {
    const named = MzoScope.cccNameOf(code);
    const parent = named ? MzoScope.parentOfCcc(named) : null;
    if (parent) {
      cccName = parent.ccc || cccName;
      division = parent.division || division;
      region = parent.region || region;
    } else if (named) {
      cccName = named;
    }
  }
  if (cccName) out['CCC NAME'] = cccName;
  if (division) out.DIVISION = division;
  if (region) out.REGION = region;
  return out;
}

const aplusCsv = [
  'DISTRICT,PROJECT,AWC NAME,AWC CODE,CCC CODE ,APPL_NO ,METER NUMBER ,WIRING DONE (Y/N),UPDATE DATE ',
  'DINAJPUR DAKSHIN,Balurghat Rural,Mosakpur,19331010217,6631101,,,No,23.12.2026'
].join('\n');
const aCsv = [
  'DISTRICT,PROJECT,AWC NAME,AWC CODE,CCC Code,APPL_NO ,METER NUMBER ,WIRING DONE (Y/N),UPDATE DATE ',
  'MALDAH,Malda Sadar,Sample AWC,19331019999,6611108,6000391055,IP123456,Yes,23.12.2026'
].join('\n');

const joined = parseCsv(aplusCsv).map((r) => enrichIcdsRow(r, 'A+'))
  .concat(parseCsv(aCsv).map((r) => enrichIcdsRow(r, 'A')));

assert.strictEqual(joined.length, 2);
assert.strictEqual(joined[0].priority, 'A+');
assert.strictEqual(joined[1].priority, 'A');
assert.strictEqual(joined[0]['CCC NAME'], 'Balurghat');
assert.strictEqual(joined[0].DIVISION, 'Balurghat');
assert.strictEqual(joined[0].REGION, 'Dakshin Dinajpur');
assert.strictEqual(joined[1]['CCC NAME'], 'Fulbari');
assert.strictEqual(joined[1].DIVISION, 'Malda');
assert.strictEqual(joined[1].REGION, 'Malda');
assert.ok(joined.every((r) => String(r['CCC NAME'] || '').trim()));

const scoped = MzoScope.filterRows(joined);
assert.strictEqual(scoped.length, 2);

console.log('test_icds_join: ok');
