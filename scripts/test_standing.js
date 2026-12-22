'use strict';
// Tests for mzo_standing.js (desktop home "How you stand" panel).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const S = require(path.join(root, 'mzo_standing.js'));

// mzo_scope.js is a browser script; give it a minimal window/document.
const sandbox = { window: {}, document: { readyState: 'complete', getElementById: () => null, querySelector: () => null }, localStorage: { getItem: () => null }, console };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'mzo_scope.js'), 'utf8'), sandbox);
const Scope = sandbox.MzoScope;
assert.ok(Scope && Scope.parentOfCcc, 'MzoScope loaded');

// Ranking: ties share a rank; "high" means bigger is better.
assert.deepStrictEqual(S.rankOf(5, [5, 3, 9, null], 'low'), { rank: 2, of: 3 });
assert.deepStrictEqual(S.rankOf(3, [3, 3, 9], 'low'), { rank: 1, of: 3 });
assert.deepStrictEqual(S.rankOf(9, [3, 3, 9], 'low'), { rank: 3, of: 3 });
assert.deepStrictEqual(S.rankOf(90, [80, 90, 95], 'high'), { rank: 2, of: 3 });
assert.strictEqual(S.rankOf(null, [1, 2], 'low'), null);
assert.strictEqual(S.tone({ rank: 1, of: 7 }), 'good');
assert.strictEqual(S.tone({ rank: 4, of: 7 }), 'mid');
assert.strictEqual(S.tone({ rank: 7, of: 7 }), 'bad');
assert.strictEqual(S.tone({ rank: 1, of: 2 }), 'neutral');
assert.deepStrictEqual([1, 2, 3, 4, 11, 12, 13, 21, 22].map(S.ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd']);
assert.strictEqual(S.fmt(25000000, 'money'), '₹2.50 Cr');
assert.strictEqual(S.fmt(350000, 'money'), '₹3.5 L');
assert.strictEqual(S.fmt(99.98, 'pct'), '99.98%');
assert.strictEqual(S.fmt(1995, 'count'), '1,995');

// Fixture rows (no personal data).
const nsc = [
  { APPL_NO: 'A1', SUPP_OFF: 'Fulbari', CCC_CODE: '6611108' },
  { APPL_NO: 'A1', SUPP_OFF: 'Fulbari', CCC_CODE: '6611108' }, // duplicate counted once
  { APPL_NO: 'A2', SUPP_OFF: 'Fulbari', CCC_CODE: '6611108' },
  { APPL_NO: 'A3', SUPP_OFF: 'Manikchak', CCC_CODE: '6611101' },
  { APPL_NO: 'A4', SUPP_OFF: 'Itahar', CCC_CODE: '6621101' },
  { APPL_NO: 'A5', SUPP_OFF: 'Chanchal', CCC_CODE: '' }
];
const loss = [
  { CCC: 'Fulbari', 'CUM. AT&C LOSS': '30.0', 'COLL. EFF.': '90', MONTH: '10', YEAR: '2026' },
  { CCC: 'Mathurapur', 'CUM. AT&C LOSS': '20.0', 'COLL. EFF.': '95', MONTH: '10', YEAR: '2026' },
  { CCC: 'Fulbari', 'CUM. AT&C LOSS': '99', 'COLL. EFF.': '10', MONTH: '9', YEAR: '2026' }, // older month ignored
  { CCC: 'Malda Div Total', 'CUM. AT&C LOSS': '25.0', 'COLL. EFF.': '92', MONTH: '10', YEAR: '2026' },
  { CCC: 'Raiganj Div Total', 'CUM. AT&C LOSS': '18.0', 'COLL. EFF.': '96', MONTH: '10', YEAR: '2026' },
  { CCC: 'Malda Region', 'CUM. AT&C LOSS': '24.0', 'COLL. EFF.': '93', MONTH: '10', YEAR: '2026' },
  { CCC: 'U/Dinajpur Region', 'CUM. AT&C LOSS': '19.0', 'COLL. EFF.': '95', MONTH: '10', YEAR: '2026' },
  { CCC: 'Malda Zone', 'CUM. AT&C LOSS': '21.5', 'COLL. EFF.': '94', MONTH: '10', YEAR: '2026', 'Update On': '30/11/2026' }
];
const capex = [
  { 'Cost Centre': 'C1', 'Net Balance Value': '1,00,000' },
  { 'Cost Centre': 'C2', 'Net Balance Value': '50000' },
  { 'Cost Centre': 'C3', 'Net Balance Value': '25000' },
  { 'Cost Centre': 'UNKNOWN', 'Net Balance Value': '5000' }
];
const costcenter = [
  { 'Cost Cen_Code': 'C1', 'Unit Name': 'FULBARI CCC', 'Division Name': 'Malda Division' },
  { 'Cost Cen_Code': 'C2', 'Unit Name': 'MALDA 33/11 KV SS', 'Division Name': 'Malda Division' },
  { 'Cost Cen_Code': 'C3', 'Unit Name': 'ITAHAR CCC', 'Division Name': 'Raiganj Division' }
];
const defective = [
  { CCC_CODE: '6611108', total: '4' }, { CCC_CODE: '6611108', total: '1' }, { CCC_CODE: '6621101', total: '2' },
  { CCC_CODE: '3445102', total: '900' } // another zone's office
];
const loadext = [{ 'CCC CODE': '6611108' }, { 'CCC CODE': '6610000' }, { 'CCC CODE': '6611400' }, { 'CCC CODE': '3445102' }];
const sources = { nsc, mc: [], loss, capex, costcenter, defective, loadext: null };
const T = S._internals;
const le = T.loadExtFigures(Scope, loadext);
assert.strictEqual(le.zone, 3, 'other zone left out');
assert.strictEqual(le.region.Malda, 3, 'region and division office rows count for Malda region');
assert.strictEqual(le.division.Malda, 2, 'division office (6611400) counts for Malda division, region office does not');
assert.strictEqual(le.ccc.Fulbari, 1);

function card(cards, key) { return cards.find((c) => c.key === key); }

// CCC login (Fulbari): peers are the CCCs of Malda division.
const cccScope = { level: 'ccc', cccs: new Set(['Fulbari']), divisions: new Set(['Malda']), regions: new Set(['Malda']) };
let cards = S.compute(Scope, cccScope, sources, {});
assert.strictEqual(card(cards, 'nsc').value, 2, 'duplicate APPL_NO counted once');
assert.strictEqual(card(cards, 'nsc').of, 9, 'ranked among the 9 Malda division CCCs');
assert.strictEqual(card(cards, 'nsc').rank, 9, 'most pending in the division = last');
assert.strictEqual(card(cards, 'atc').value, 30, 'latest month only');
assert.strictEqual(card(cards, 'atc').rankText, '2nd of 2', 'only CCCs with a loss row are ranked');
assert.strictEqual(card(cards, 'coll').rankText, '2nd of 2', 'higher collection efficiency is better');
assert.strictEqual(card(cards, 'capex').value, 100000, 'CCC unit value');
assert.strictEqual(card(cards, 'defective').value, 5);
assert.strictEqual(card(cards, 'mc').value, 0, 'no MC rows = 0 pending');
assert.strictEqual(card(cards, 'loadext').missing, true, 'not synced shows as missing');
assert.strictEqual(card(cards, 'loadext').display, '—');

// Division login (Malda): peers are all 7 divisions; values roll up.
const divScope = { level: 'division', cccs: new Set(), divisions: new Set(['Malda']), regions: new Set(['Malda']) };
cards = S.compute(Scope, divScope, sources, {});
assert.strictEqual(card(cards, 'nsc').value, 3, 'Fulbari 2 + Manikchak 1');
assert.strictEqual(card(cards, 'nsc').of, 7);
assert.strictEqual(card(cards, 'capex').value, 150000, 'division includes substation units');
assert.strictEqual(card(cards, 'atc').value, 25);
assert.strictEqual(card(cards, 'atc').rankText, '2nd of 2');

// Region login (Uttar Dinajpur = U/Dinajpur in the loss sheet).
const regScope = { level: 'region', cccs: new Set(), divisions: new Set(), regions: new Set(['Uttar Dinajpur']) };
cards = S.compute(Scope, regScope, sources, {});
assert.strictEqual(card(cards, 'atc').value, 19);
assert.strictEqual(card(cards, 'atc').rankText, '1st of 2');
assert.strictEqual(card(cards, 'nsc').value, 1);

// Admin / zone: totals plus best and worst division.
cards = S.compute(Scope, { unscoped: true, level: 'zone' }, Object.assign({}, sources, { loadext }), {});
assert.strictEqual(card(cards, 'nsc').value, 5, 'zone counts every unique application');
assert.strictEqual(card(cards, 'capex').value, 175000, 'zone leaves out unmapped cost centres');
assert.strictEqual(card(cards, 'defective').value, 7, 'other-zone meters left out of the zone total');
assert.strictEqual(card(cards, 'loadext').value, 3, 'region-office rows count in the zone');
assert.strictEqual(card(cards, 'atc').value, 21.5);
assert.strictEqual(card(cards, 'atc').best, 'Raiganj');
assert.strictEqual(card(cards, 'atc').worst, 'Malda');
assert.strictEqual(card(cards, 'atc').asOn, '30/11/2026');
assert.strictEqual(card(cards, 'nsc').rank, undefined, 'zone view has no rank');

// ---- Home "At a glance" cards ----
const n30 = T.nsc30Figures(Scope, [
  { APPL_NO: 'A1', CCC_CODE: '6611108', DelaySerial: '5' },
  { APPL_NO: 'A1', CCC_CODE: '6611108', DelaySerial: '5' }, // duplicate application
  { APPL_NO: 'A2', CCC_CODE: '6611108', DelaySerial: '4' }, // 15-30 days: not counted
  { APPL_NO: 'A3', CCC_CODE: '6612101', DelaySerial: '8' }
]);
assert.strictEqual(n30.zone, 2);
assert.strictEqual(n30.ccc.Fulbari, 1);
const m90 = T.mc90Figures(Scope, [
  { CCC_CODE: '6611108', 'Report Date': '01-12-2026', 'Meter Installation Date': '02-09-2026' }, // 90 days
  { CCC_CODE: '6611108', 'Report Date': '01-12-2026', 'Meter Installation Date': '03-09-2026' }, // 89 days
  { CCC_CODE: '6611108', 'Report Date': '01-12-2026', 'Meter Installation Date': '' }
]);
assert.strictEqual(m90.zone, 1, 'MC delayed = 90+ days, same as the page');
const d10 = T.def10Figures(Scope, [{ CCC_CODE: '6611108', over10: '4', total: '9' }, { CCC_CODE: '3445102', over10: '7' }]);
assert.strictEqual(d10.zone, 4, 'other zones left out');
const dk = T.docketFigures(Scope, [{ ccc_code: '6611108' }, { ccc_code: '6612101' }, { ccc_code: '3445102' }]);
assert.strictEqual(dk.zone, 2);
const cm = T.cmoFigures(Scope, [
  { District: 'Malda', 'Pending With': 'SE' },
  { District: 'Uttar Dinajpur', 'Pending With': 'DE' },
  { District: 'Dakshin Dinajpur', 'Pending With': 'Disposed / pending with HQ' },
  { District: 'Elsewhere', 'Pending With': 'X' }
]);
assert.strictEqual(cm.zone, 2);
assert.strictEqual(cm.region.Malda, 1);
assert.strictEqual(cm.region['Uttar Dinajpur'], 1);
const homeSrc = { nsc: [{ APPL_NO: 'A1', CCC_CODE: '6611108', DelaySerial: '6' }], mc: [], defective: [], cmo: [{ District: 'Malda', 'Pending With': 'SE' }], docket: [], dd: [] };
const homeCcc = S.compute(Scope, cccScope, homeSrc, {}, S.HOME_KEYS);
assert.deepStrictEqual(homeCcc.map((c) => c.key), S.HOME_KEYS);
assert.strictEqual(card(homeCcc, 'cmo').hidden, true, 'CMO hidden for CCC logins');
assert.strictEqual(card(homeCcc, 'nsc30').value, 1);
const homeReg = S.compute(Scope, { level: 'region', cccs: new Set(), divisions: new Set(), regions: new Set(['Malda']) }, homeSrc, {}, S.HOME_KEYS);
assert.strictEqual(card(homeReg, 'cmo').hidden, undefined);
assert.strictEqual(card(homeReg, 'cmo').value, 1);
assert.strictEqual(card(homeReg, 'cmo').rankText, '3rd of 3');
const homeZone = S.compute(Scope, { unscoped: true }, homeSrc, {}, S.HOME_KEYS);
assert.strictEqual(card(homeZone, 'cmo').value, 1);

// DD in next 7 days (Today + next 7 days, i.e. 0..7 days until DISCON_DT + 180d, OUTSTANDING > 0).
const ddNow = new Date(2026, 11, 14); // 2026-12-14 local
function disconForOffset(daysFromNow) {
  const d = new Date(ddNow);
  d.setDate(d.getDate() + daysFromNow - 180);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}
const ddRows = [
  { CCC_CODE: '6611108', DISCON_DT: disconForOffset(-1), OUTSTANDING: '50000' },  // overdue: excluded
  { CCC_CODE: '6611108', DISCON_DT: disconForOffset(0), OUTSTANDING: '120000' },  // due today: included (Fulbari)
  { CCC_CODE: '6611108', DISCON_DT: disconForOffset(7), OUTSTANDING: '30000' },   // due +7d: included (Fulbari)
  { CCC_CODE: '6611108', DISCON_DT: disconForOffset(8), OUTSTANDING: '90000' },   // due +8d: excluded
  { CCC_CODE: '6611108', DISCON_DT: disconForOffset(3), OUTSTANDING: '0' },       // cleared: excluded
  { CCC_CODE: '6621101', DISCON_DT: disconForOffset(2), OUTSTANDING: '200000' },  // Itahar (Raiganj): included
  { CCC_CODE: '3445102', DISCON_DT: disconForOffset(1), OUTSTANDING: '999999' }   // other zone: excluded
];
const dd7 = T.dd7Figures(Scope, ddRows, ddNow);
assert.strictEqual(dd7.zone, 3, 'counts 0..7d uncleared in Malda Zone only');
assert.strictEqual(dd7.amount.zone, 350000);
assert.strictEqual(dd7.ccc.Fulbari, 2);
assert.strictEqual(dd7.amount.ccc.Fulbari, 150000);
assert.strictEqual(dd7.division.Malda, 2);
assert.strictEqual(dd7.region['Uttar Dinajpur'], 1);
assert.strictEqual(dd7.amount.region['Uttar Dinajpur'], 200000);
const ddHomeCcc = S.compute(Scope, cccScope, { dd: ddRows, _now: ddNow }, {}, ['dd7']);
assert.strictEqual(ddHomeCcc[0].value, 2);
assert.strictEqual(ddHomeCcc[0].amount, 150000);
assert.strictEqual(ddHomeCcc[0].amountDisplay, '₹1.5 L');
const ddHomeZone = S.compute(Scope, { unscoped: true }, { dd: ddRows, _now: ddNow }, {}, ['dd7']);
assert.strictEqual(ddHomeZone[0].value, 3);
assert.strictEqual(ddHomeZone[0].amountDisplay, '₹3.5 L');

// rowsForCard() drill-down tests (counts match compute() and respect office scope).
const ddListCcc = S.rowsForCard(Scope, cccScope, 'dd7', ddRows, ddNow);
assert.strictEqual(ddListCcc.totalCount, 2);
assert.strictEqual(ddListCcc.rows.length, 2);
assert.strictEqual(ddListCcc.totalAmountDisplay, '₹1.5 L');
assert.strictEqual(ddListCcc.rows[0][4], '₹1,20,000', 'sorted by highest OSD first');

const nscListCcc = S.rowsForCard(Scope, cccScope, 'nsc30', [
  { APPL_NO: 'A1', NAME: 'Alpha', CCC_CODE: '6611108', DelaySerial: '6', DelayInSC: '45', NO_OF_POLES: '2' },
  { APPL_NO: 'A1', NAME: 'Alpha', CCC_CODE: '6611108', DelaySerial: '6', DelayInSC: '45', NO_OF_POLES: '2' },
  { APPL_NO: 'A2', NAME: 'Beta', CCC_CODE: '6611108', DelaySerial: '4', DelayInSC: '20', NO_OF_POLES: '0' },
  { APPL_NO: 'A3', NAME: 'Gamma', CCC_CODE: '6621101', DelaySerial: '7', DelayInSC: '90', NO_OF_POLES: '1' }
]);
assert.strictEqual(nscListCcc.tabs.length, 2);
assert.strictEqual(nscListCcc.tabs[0].key, 'nonPole7');
assert.strictEqual(nscListCcc.tabs[0].totalCount, 1);
assert.strictEqual(nscListCcc.tabs[0].rows[0][0], 'A2');
assert.strictEqual(nscListCcc.tabs[1].key, 'pole30');
assert.strictEqual(nscListCcc.tabs[1].totalCount, 1);
assert.strictEqual(nscListCcc.tabs[1].rows[0][0], 'A1');

const mcListCcc = S.rowsForCard(Scope, cccScope, 'mc90', [
  { APPL_NO: 'M1', FNAME: 'Ravi', LNAME: 'Das', CCC_CODE: '6611108', 'Report Date': '01-12-2026', 'Meter Installation Date': '01-09-2026' },
  { APPL_NO: 'M2', FNAME: 'Skip', CCC_CODE: '6611108', 'Report Date': '01-12-2026', 'Meter Installation Date': '10-10-2026' }
]);
assert.strictEqual(mcListCcc.totalCount, 1);
assert.strictEqual(mcListCcc.rows[0][1], 'Ravi Das');

const defListZone = S.rowsForCard(Scope, { unscoped: true }, 'def10', [
  { CCC_CODE: '6611108', over10: '4', total: '9' },
  { CCC_CODE: '6621101', over10: '0', total: '5' },
  { CCC_CODE: '3445102', over10: '7', total: '10' }
]);
assert.strictEqual(defListZone.totalCount, 4);
assert.strictEqual(defListZone.rows.length, 1);

const cmoListReg = S.rowsForCard(Scope, { level: 'region', cccs: new Set(), divisions: new Set(), regions: new Set(['Malda']) }, 'cmo', [
  { Name: 'P1', District: 'Malda', 'Pending With': 'SE', 'Grievance Since': '12' },
  { Name: 'P2', District: 'Malda', 'Pending With': 'Disposed / pending with HQ' },
  { Name: 'P3', District: 'Uttar Dinajpur', 'Pending With': 'DE' }
]);
assert.strictEqual(cmoListReg.totalCount, 1);
assert.strictEqual(cmoListReg.rows[0][0], 'P1');

const dkListCcc = S.rowsForCard(Scope, cccScope, 'docket', [
  { doc_no: 'D1', con_id: 'C1', PARTY_NAME: 'User1', ccc_code: '6611108', prob_type: 'No Power' },
  { doc_no: 'D2', con_id: 'C2', PARTY_NAME: 'User2', ccc_code: '6621101', prob_type: 'No Power' }
]);
assert.strictEqual(dkListCcc.totalCount, 1);
assert.strictEqual(dkListCcc.rows[0][0], 'D1');

// Top 20 Defaulters (Disconnection Tracker): excludes Fully Paid, takes top 20 by OSD per office.
const disconRows = [
  { CON_ID: 'FP1', NAME: 'Paid', CCC_CODE: '6611108', NOTOSD: '500000', 'PAID/DISCON DATE': '10.12.2026', 'FINAL PAID AMOUNT': '500000' }, // Fully Paid: excluded
  { CON_ID: 'DC1', NAME: 'Discon', CCC_CODE: '6611108', NOTOSD: '200000', 'PAID/DISCON DATE': '10.12.2026', 'FINAL PAID AMOUNT': '0' },    // Disconnected
  { CON_ID: 'PP1', NAME: 'Partial', CCC_CODE: '6611108', NOTOSD_UPD: '150000', 'PAID/DISCON DATE': '11.12.2026', 'FINAL PAID AMOUNT': '20000' }, // Partially Paid
  { CON_ID: 'OT1', NAME: 'OtherZone', CCC_CODE: '3445102', NOTOSD: '999999' } // Other zone: excluded
];
for (let i = 1; i <= 20; i++) {
  disconRows.push({ CON_ID: 'NA' + i, NAME: 'NoAct ' + i, CCC_CODE: '6611108', NOTOSD: String(i * 1000) });
}
const t20 = T.top20defFigures(Scope, disconRows);
// Top 20 in Fulbari: DC1 (200000) + PP1 (150000) + NA20..NA3 (20000+19000+...+3000 = 207000) = 557000
assert.strictEqual(t20.ccc.Fulbari, 557000, 'sums top 20 uncleared OSD only');
assert.strictEqual(t20.zone, 557000, 'other zone and Fully Paid excluded');
const t20Card = S.compute(Scope, cccScope, { disconnection: disconRows }, {}, ['top20def'])[0];
assert.strictEqual(t20Card.display, '₹5.6 L');
assert.strictEqual(t20Card.amountDisplay, '20 consumers · 18 no action');
const t20List = S.rowsForCard(Scope, cccScope, 'top20def', disconRows);
assert.strictEqual(t20List.totalCount, 20);
assert.strictEqual(t20List.rows[0][0], 'DC1');
assert.strictEqual(t20List.rows[1][0], 'PP1');
assert.strictEqual(t20List.rows[1][4], 'Partially Paid');

// Capex (Advance to Vendor) vendor-wise drill-down.
const capexRows = [
  { 'Cost Centre': 'C1', Vendor: 'V1', 'Net Balance Value': '1,00,000' },
  { 'Cost Centre': 'C2', Vendor: 'V1', 'Net Balance Value': '50,000' },
  { 'Cost Centre': 'C2', Vendor: 'V2', 'Net Balance Value': '2,00,000' },
  { 'Cost Centre': 'C3', Vendor: 'V2', 'Net Balance Value': '75,000' }
];
const vendorRows = [
  { VENDOR_NO: 'V1', NAME: 'Alpha Infra' },
  { VENDOR_NO: 'V2', NAME: 'Beta Power' }
];
const capListDiv = S.rowsForCard(Scope, divScope, 'capex', capexRows, null, { costcenter, vendors: vendorRows });
assert.strictEqual(capListDiv.totalCount, 2);
assert.strictEqual(capListDiv.totalAmount, 350000);
assert.strictEqual(capListDiv.rows[0][0], 'Beta Power', 'sorted by highest advance first');
assert.strictEqual(capListDiv.rows[0][1], '₹2,00,000');
assert.strictEqual(capListDiv.rows[1][0], 'Alpha Infra');
assert.strictEqual(capListDiv.rows[1][1], '₹1,50,000');
const capListCcc = S.rowsForCard(Scope, cccScope, 'capex', capexRows, null, { costcenter, vendors: vendorRows });
assert.strictEqual(capListCcc.totalCount, 1);
assert.strictEqual(capListCcc.totalAmount, 100000);

console.log('standing tests passed');
