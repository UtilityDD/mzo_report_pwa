/**
 * mzo_standing.js: "How you stand" figures for the desktop home.
 * Pure functions: rows in, cards out. Counting follows each report page:
 *   Pending NSC   = unique APPL_NO (nsc.html normalizeNscRows)
 *   Pending MC    = rows (pending_mc.html)
 *   AT&C / Coll.  = latest month CUM. AT&C LOSS / COLL. EFF. (performance_index.html findLoss)
 *   Advance       = sum Net Balance Value by cost centre unit (capex_all.html)
 *   Defective     = sum of `total` (consumer/defective_meter.html)
 *   Load Ext.     = rows (pending_load_extension.html)
 * Ranking: raw values, ties share a rank (1, 1, 3). Peers: CCC -> CCCs of its
 * division, division -> all divisions, region -> all regions, zone -> totals.
 */
(function (global) {
  'use strict';

  var CARDS = [
    { key: 'nsc', label: 'Pending NSC', better: 'low', kind: 'count', page: 'nsc.html', title: 'Pending NSC' },
    { key: 'mc', label: 'Pending Master Card', better: 'low', kind: 'count', page: 'pending_mc.html', title: 'Pending Master Card' },
    { key: 'atc', label: 'AT&C Loss', better: 'low', kind: 'pct', page: 'loss.html', title: 'Losses' },
    { key: 'coll', label: 'Collection efficiency', better: 'high', kind: 'pct', page: 'loss.html', title: 'Losses' },
    { key: 'capex', label: 'Advance to Vendor', better: 'low', kind: 'money', page: 'capex_all.html', title: 'Capex Summary' },
    { key: 'defective', label: 'Defective meters', better: 'low', kind: 'count', page: 'consumer/defective_meter.html', title: 'Defective Meter' },
    { key: 'loadext', label: 'Pending Load Extension', better: 'low', kind: 'count', page: 'pending_load_extension.html', title: 'Pending Load Extension' },
    // Home "At a glance" cards (HOME_KEYS). Counting matches each report page.
    { key: 'nsc30', label: 'Pending NSC > 30 days', better: 'low', kind: 'count', page: 'nsc.html', title: 'Pending NSC' },
    { key: 'mc90', label: 'Pending Master Card > 3 months', better: 'low', kind: 'count', page: 'pending_mc.html', title: 'Pending Master Card' },
    { key: 'def10', label: 'Def Meter>10y', better: 'low', kind: 'count', page: 'consumer/defective_meter.html', title: 'Defective Meter' },
    { key: 'cmo', label: 'CMO grievances pending', better: 'low', kind: 'count', page: 'cmo.html', title: 'CMO Grievances', regionOnly: true },
    { key: 'docket', label: 'Docket calls pending', better: 'low', kind: 'count', page: 'docket.html', title: 'Docket Calls' },
    { key: 'dd7', label: 'DD in next 7 days', better: 'low', kind: 'count', page: 'dd/upcomingDD.html', title: 'Upcoming DD' },
    { key: 'top20def', label: 'Top 20 Defaulters', better: 'low', kind: 'money', page: 'disconnection.html', title: 'Disconnection Tracker' }
  ];
  var HOME_KEYS = ['nsc30', 'mc90', 'def10', 'cmo', 'docket', 'dd7', 'top20def', 'capex'];

  function str(v) { return v == null ? '' : String(v).trim(); }
  function num(v) {
    var n = parseFloat(str(v).replace(/[,%₹\s]/g, ''));
    return isFinite(n) ? n : null;
  }
  function pick(row, keys) {
    for (var i = 0; i < keys.length; i++) {
      var v = str(row && row[keys[i]]);
      if (v) return v;
    }
    return '';
  }

  // ---------- office tree ----------
  function tree(scopeApi) {
    var H = (scopeApi && scopeApi.HIERARCHY) || {};
    var regions = Object.keys(H);
    var divisions = [];
    var divRegion = {};
    var cccsByDiv = {};
    regions.forEach(function (r) {
      Object.keys(H[r].divisions).forEach(function (d) {
        divisions.push(d);
        divRegion[d] = r;
        cccsByDiv[d] = H[r].divisions[d].cccs.slice();
      });
    });
    return { regions: regions, divisions: divisions, divRegion: divRegion, cccsByDiv: cccsByDiv };
  }

  function resolveCcc(scopeApi, row, codeKeys, nameKeys) {
    var code = pick(row, codeKeys);
    var name = pick(row, nameKeys);
    var p = null;
    if (code && scopeApi.parentOfCcc) p = scopeApi.parentOfCcc(code);
    if (!p && name && scopeApi.parentOfCcc) p = scopeApi.parentOfCcc(name);
    if (!p && code) p = officeOfCode(scopeApi, code);
    return p;
  }

  // Office codes that are not a CCC (e.g. 6610000 region office, 6611400 division
  // office) still belong to a division or region by prefix. Other zones' codes
  // (e.g. 34xxxxx) return null and are left out of every figure.
  function officeOfCode(scopeApi, raw) {
    var code = String(raw).trim().replace(/\.0+$/, '');
    if (!/^66[1-9]\d{4}$/.test(code)) return null;
    var H = scopeApi.HIERARCHY || {};
    var regions = Object.keys(H);
    for (var r = 0; r < regions.length; r++) {
      var divs = H[regions[r]].divisions;
      var names = Object.keys(divs);
      for (var d = 0; d < names.length; d++) {
        var pre = String(divs[names[d]].prefix || '');
        if (pre && code.slice(0, 4) === pre) return { region: regions[r], division: names[d], ccc: '' };
      }
      for (var d2 = 0; d2 < names.length; d2++) {
        var pre2 = String(divs[names[d2]].prefix || '');
        if (pre2 && code.slice(0, 3) === pre2.slice(0, 3)) return { region: regions[r], division: '', ccc: '' };
      }
    }
    return null;
  }

  // Sum a per-row amount into ccc / division / region / zone buckets.
  // Zone = rows that belong to a Malda Zone office.
  function tally(scopeApi, rows, opts) {
    var out = { ccc: {}, division: {}, region: {}, zone: 0 };
    (rows || []).forEach(function (row) {
      var amount = opts.amount ? opts.amount(row) : 1;
      if (!amount) return;
      var p = resolveCcc(scopeApi, row, opts.codeKeys || [], opts.nameKeys || []);
      if (!p || !p.region) return;
      out.zone += amount;
      if (p.ccc) out.ccc[p.ccc] = (out.ccc[p.ccc] || 0) + amount;
      if (p.division) out.division[p.division] = (out.division[p.division] || 0) + amount;
      out.region[p.region] = (out.region[p.region] || 0) + amount;
    });
    return out;
  }

  // ---------- per-source figures ----------
  function nscFigures(scopeApi, rows) {
    var seen = Object.create(null);
    var unique = (rows || []).filter(function (r) {
      var a = str(r && r.APPL_NO).toLowerCase();
      if (!a || seen[a]) return false;
      seen[a] = true;
      return true;
    });
    return tally(scopeApi, unique, {
      codeKeys: ['CCC_CODE', 'CCC CODE'],
      nameKeys: ['SUPP_OFF', 'CCC']
    });
  }

  function nscHasPole(r) {
    if (r && r._hasPole != null) return !!r._hasPole;
    var raw = str(r && r.NO_OF_POLES);
    var n = parseInt(raw, 10);
    return raw !== '' && raw !== '0' && !isNaN(n) && n > 0;
  }

  function nscDelaySerial(r) {
    var s = parseInt(r && (r._delaySerial != null ? r._delaySerial : r.DelaySerial), 10);
    if (!isNaN(s) && s > 0) return s;
    var d = num(r && (r.DelayInSC || r.DELAY_IN_SC || r.Delay));
    if (d == null) return 0;
    if (d > 30) return 5;
    if (d > 7) return 3;
    return 1;
  }

  // NSC page "More than 1 month" = DelaySerial 5..8.
  function nsc30Figures(scopeApi, rows) {
    return nscFigures(scopeApi, (rows || []).filter(function (r) {
      var s = nscDelaySerial(r);
      return s >= 5 && s <= 8;
    }));
  }

  // Home NSC KPI split: Non-Pole >7d (DelaySerial 3..8) and Pole >30d (DelaySerial 5..8).
  function nscNonPole7Figures(scopeApi, rows) {
    return nscFigures(scopeApi, (rows || []).filter(function (r) {
      if (nscHasPole(r)) return false;
      var s = nscDelaySerial(r);
      return s >= 3 && s <= 8;
    }));
  }

  function nscPole30Figures(scopeApi, rows) {
    return nscFigures(scopeApi, (rows || []).filter(function (r) {
      if (!nscHasPole(r)) return false;
      var s = nscDelaySerial(r);
      return s >= 5 && s <= 8;
    }));
  }

  // Pending MC page date parser (d-m-yyyy or anything Date understands).
  function mcDate(d) {
    if (!d || typeof d !== 'string') return null;
    var p = d.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})(?:\s+.*)?$/);
    if (p) return new Date(parseInt(p[3], 10), parseInt(p[2], 10) - 1, parseInt(p[1], 10));
    var x = new Date(d);
    return isNaN(x) ? null : x;
  }
  // Pending MC page "Delayed" KPI: 90+ days from meter installation to report date.
  function mc90Figures(scopeApi, rows) {
    return mcFigures(scopeApi, (rows || []).filter(function (r) {
      var a = mcDate(r && r['Report Date']), b = mcDate(r && r['Meter Installation Date']);
      return a && b && Math.round((a - b) / 86400000) >= 90;
    }));
  }

  function def10Figures(scopeApi, rows) {
    return tally(scopeApi, rows, { codeKeys: ['CCC_CODE'], nameKeys: [], amount: function (r) { return num(r.over10) || 0; } });
  }

  function docketFigures(scopeApi, rows) {
    return tally(scopeApi, rows, { codeKeys: ['ccc_code', 'CCC_CODE'], nameKeys: ['ccc_name'] });
  }

  // Upcoming DD: DISCON_DT (YYYYMMDD) + 180 days, uncleared (OUTSTANDING > 0), due today through +7 days.
  function parseYmd8(v) {
    var s = str(v).replace(/\.0+$/, '');
    if (!/^\d{8}$/.test(s)) return null;
    var d = new Date(parseInt(s.slice(0, 4), 10), parseInt(s.slice(4, 6), 10) - 1, parseInt(s.slice(6, 8), 10));
    return isNaN(d.getTime()) ? null : d;
  }
  function dd7Figures(scopeApi, rows, now) {
    var today = now ? new Date(now) : new Date();
    today.setHours(0, 0, 0, 0);
    var out = { ccc: {}, division: {}, region: {}, zone: 0 };
    var amt = { ccc: {}, division: {}, region: {}, zone: 0 };
    (rows || []).forEach(function (r) {
      var osd = num(r && r.OUTSTANDING);
      if (!osd || osd <= 0) return;
      var discon = parseYmd8(r && r.DISCON_DT);
      if (!discon) return;
      var due = new Date(discon);
      due.setDate(due.getDate() + 180);
      var days = Math.ceil((due.getTime() - today.getTime()) / 86400000);
      if (days < 0 || days > 7) return;
      var p = resolveCcc(scopeApi, r, ['CCC_CODE', 'OFFICE_CODE'], ['CCC_NAME', 'CCC']);
      if (!p || !p.region) return;
      out.zone += 1;
      amt.zone += osd;
      if (p.ccc) { out.ccc[p.ccc] = (out.ccc[p.ccc] || 0) + 1; amt.ccc[p.ccc] = (amt.ccc[p.ccc] || 0) + osd; }
      if (p.division) { out.division[p.division] = (out.division[p.division] || 0) + 1; amt.division[p.division] = (amt.division[p.division] || 0) + osd; }
      out.region[p.region] = (out.region[p.region] || 0) + 1;
      amt.region[p.region] = (amt.region[p.region] || 0) + osd;
    });
    out.amount = amt;
    return out;
  }

  // Disconnection Tracker: active defaulters (excluding Fully Paid), top 20 by NOTOSD/NOTOSD_UPD.
  function parseDisconRow(scopeApi, r) {
    if (!r) return null;
    var osd = num(r.NOTOSD);
    if (osd == null || osd <= 0) osd = num(r.NOTOSD_UPD);
    if (!osd || osd <= 0) return null;
    var paidRaw = str(r['FINAL PAID AMOUNT']);
    var paid = num(paidRaw) || 0;
    var hasPaid = paidRaw !== '' && paidRaw.toLowerCase() !== '#n/a' && paidRaw !== '0';
    var dateStr = str(r['PAID/DISCON DATE']);
    var hasDate = false;
    if (dateStr && dateStr.toLowerCase() !== '#n/a' && dateStr !== '0') {
      var dp = dateStr.split('.');
      if (dp.length === 3) {
        var dt = new Date(parseInt(dp[2], 10), parseInt(dp[1], 10) - 1, parseInt(dp[0], 10));
        hasDate = !isNaN(dt.getTime());
      }
    }
    var status = 'No Action Taken';
    if (hasDate) {
      if (!hasPaid) status = 'Disconnected';
      else status = paid >= osd ? 'Fully Paid' : 'Partially Paid';
    }
    if (status === 'Fully Paid') return null;
    var unitName = str(r.UNIT_NAME).replace(/\s+CCC$/i, '').trim();
    var p = resolveCcc(scopeApi, { CCC_CODE: r.CCC_CODE, UNIT_NAME: unitName }, ['CCC_CODE'], ['UNIT_NAME']);
    if (!p || !p.region) return null;
    return {
      id: str(r.CON_ID) || '—',
      name: str(r.NAME) || '—',
      office: p.ccc || p.division || unitName || '—',
      cls: str(r.CLASS_DESC || r['TARIFF CLASS']) || '—',
      status: status,
      osd: osd,
      p: p
    };
  }

  function sumTop20(arr) {
    if (!arr || !arr.length) return { total: 0, count: 0, noAction: 0 };
    var sorted = arr.slice().sort(function (a, b) { return b.osd - a.osd; }).slice(0, 20);
    var total = 0, noAction = 0;
    for (var i = 0; i < sorted.length; i++) {
      total += sorted[i].osd;
      if (sorted[i].status === 'No Action Taken') noAction++;
    }
    return { total: total, count: sorted.length, noAction: noAction };
  }

  function top20defFigures(scopeApi, rows) {
    var buckets = { zone: [], region: {}, division: {}, ccc: {} };
    (rows || []).forEach(function (r) {
      var d = parseDisconRow(scopeApi, r);
      if (!d) return;
      var item = { osd: d.osd, status: d.status };
      buckets.zone.push(item);
      if (!buckets.region[d.p.region]) buckets.region[d.p.region] = [];
      buckets.region[d.p.region].push(item);
      if (d.p.division) {
        if (!buckets.division[d.p.division]) buckets.division[d.p.division] = [];
        buckets.division[d.p.division].push(item);
      }
      if (d.p.ccc) {
        if (!buckets.ccc[d.p.ccc]) buckets.ccc[d.p.ccc] = [];
        buckets.ccc[d.p.ccc].push(item);
      }
    });
    var z = sumTop20(buckets.zone);
    var out = { ccc: {}, division: {}, region: {}, zone: z.total, meta: { ccc: {}, division: {}, region: {}, zone: z } };
    ['region', 'division', 'ccc'].forEach(function (lvl) {
      Object.keys(buckets[lvl]).forEach(function (name) {
        var s = sumTop20(buckets[lvl][name]);
        out[lvl][name] = s.total;
        out.meta[lvl][name] = s;
      });
    });
    return out;
  }

  // CMO sheet has only a District; district = region. Pending = not disposed.
  function cmoFigures(scopeApi, rows) {
    var H = (scopeApi && scopeApi.HIERARCHY) || {};
    var out = { ccc: {}, division: {}, region: {}, zone: 0 };
    (rows || []).forEach(function (r) {
      if (str(r && r['Pending With']) === 'Disposed / pending with HQ') return;
      var d = str(r && r.District).toLowerCase();
      if (!d) return;
      var reg = Object.keys(H).filter(function (k) {
        return k.toLowerCase() === d || (H[k].aliases || []).indexOf(d) >= 0;
      })[0];
      if (!reg) return;
      out.zone += 1;
      out.region[reg] = (out.region[reg] || 0) + 1;
    });
    return out;
  }

  function mcFigures(scopeApi, rows) {
    return tally(scopeApi, rows, {
      codeKeys: ['SUBSTR(A.SUPP_OFF,-7,7)', 'CCC_CODE'],
      nameKeys: ['CCC', 'SUPP_OFF']
    });
  }

  function loadExtFigures(scopeApi, rows) {
    return tally(scopeApi, rows, { codeKeys: ['CCC CODE', 'CCC_CODE', 'CCC Code', 'ccc_code'], nameKeys: [] });
  }

  function defectiveFigures(scopeApi, rows) {
    return tally(scopeApi, rows, {
      codeKeys: ['CCC_CODE'],
      nameKeys: [],
      amount: function (r) { return num(r.total) || 0; }
    });
  }

  function capexFigures(scopeApi, rows, costcenter) {
    var T = tree(scopeApi);
    var unitOf = {};
    (costcenter || []).forEach(function (e) {
      if (e && e['Cost Cen_Code']) unitOf[str(e['Cost Cen_Code'])] = { unit: str(e['Unit Name']), division: str(e['Division Name']) };
    });
    var out = { ccc: {}, division: {}, region: {}, zone: 0 };
    (rows || []).forEach(function (r) {
      var v = num(r['Net Balance Value']);
      if (!v) return;
      var u = unitOf[str(r['Cost Centre'])];
      if (!u) return;
      var div = scopeApi.divisionNameOf ? scopeApi.divisionNameOf(u.division) : '';
      if (div && T.divRegion[div]) {
        out.zone += v;
        out.division[div] = (out.division[div] || 0) + v;
        var reg = T.divRegion[div];
        out.region[reg] = (out.region[reg] || 0) + v;
      }
      var m = u.unit.match(/^(.*?)\s+CCC$/i);
      if (m) {
        var p = scopeApi.parentOfCcc ? scopeApi.parentOfCcc(m[1]) : null;
        if (p) out.ccc[p.ccc] = (out.ccc[p.ccc] || 0) + v;
      }
    });
    return out;
  }

  // Loss sheet: one row per CCC plus "<Div> Div Total", "<Region> Region", zone rows.
  var CCC_LOSS_ALIASES = {
    gazole: ['gazole', 'gazol'], manikchak: ['mathurapur', 'manikchak'],
    baishnabnagar: ['baisnabnagar', 'baishnabnagar'], mokdumpur: ['mokdampur', 'mokdumpur'],
    harishchandrapur: ['h.c. pur', 'hc pur', 'harishchandrapur', 'h.c.pur'], bamongola: ['bamangola', 'bamongola'],
    kaliyaganj: ['kaliaganj', 'kaliyaganj'], karandighi: ['karandeghi', 'karandighi'],
    goalpokher: ['goalpokhar', 'goalpokher'], kumarganj: ['kumargunj', 'kumarganj'], kusmandi: ['kushmundi', 'kusmandi']
  };
  var REGION_LOSS = {
    Malda: [/^malda\s+region$/i, /^malda$/i],
    'Uttar Dinajpur': [/^u\/dinajpur\s+region$/i, /^uttar\s+dinajpur/i, /^raiganj\s+region$/i],
    'Dakshin Dinajpur': [/^d\/dinajpur\s+region$/i, /^dakshin\s+dinajpur/i, /^balurghat\s+region$/i],
    Raiganj: [/^u\/dinajpur\s+region$/i, /^uttar\s+dinajpur/i],
    Balurghat: [/^d\/dinajpur\s+region$/i, /^dakshin\s+dinajpur/i]
  };
  function squash(s) { return s.toLowerCase().replace(/[^a-z0-9]/g, ''); }

  function lossFigures(scopeApi, rows, field) {
    var T = tree(scopeApi);
    var latestY = 0, latestM = 0, updated = '';
    (rows || []).forEach(function (r) {
      var y = parseInt(r.YEAR, 10), m = parseInt(r.MONTH, 10);
      if (isNaN(y) || isNaN(m)) return;
      if (y > latestY || (y === latestY && m > latestM)) { latestY = y; latestM = m; updated = str(r['Update On'] || r['UPDATE ON']); }
    });
    var latest = (rows || []).filter(function (r) { return parseInt(r.YEAR, 10) === latestY && parseInt(r.MONTH, 10) === latestM; });
    latest.forEach(function (r) { if (!updated) updated = str(r['Update On'] || r['UPDATE ON']); });
    function val(r) { return r ? num(r[field]) : null; }
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var out = { ccc: {}, division: {}, region: {}, zone: null, asOn: updated || (latestM ? (MONTHS[latestM - 1] + ' ' + latestY) : '') };
    var cccRows = latest.filter(function (r) { return !/div\s+total/i.test(r.CCC) && !/region|zone/i.test(r.CCC); });
    T.divisions.forEach(function (d) {
      T.cccsByDiv[d].forEach(function (c) {
        var aliases = CCC_LOSS_ALIASES[c.toLowerCase()] || [c.toLowerCase()];
        var row = cccRows.find(function (r) {
          var n = str(r.CCC).toLowerCase();
          return aliases.some(function (a) { return n === a || squash(n) === squash(a); });
        });
        var v = val(row);
        if (v != null) out.ccc[c] = v;
      });
      var dre = new RegExp('^' + d.toLowerCase().replace('gazole', 'gazole?') + '\\s+div', 'i');
      var drow = latest.find(function (r) { return dre.test(str(r.CCC)); });
      if (drow) out.division[d] = val(drow);
    });
    T.regions.forEach(function (rg) {
      var pats = REGION_LOSS[rg] || [new RegExp('^' + rg + '\\s+region$', 'i')];
      var rrow = latest.find(function (r) { return pats.some(function (p) { return p.test(str(r.CCC)); }); });
      if (rrow) out.region[rg] = val(rrow);
    });
    var zrow = latest.find(function (r) { return /zone/i.test(str(r.CCC)); });
    out.zone = val(zrow);
    return out;
  }

  // ---------- ranking ----------
  function rankOf(value, peerValues, better) {
    var vals = peerValues.filter(function (v) { return v != null; });
    if (value == null || !vals.length) return null;
    var ahead = vals.filter(function (v) { return better === 'high' ? v > value : v < value; }).length;
    return { rank: ahead + 1, of: vals.length };
  }

  function tone(r) {
    if (!r || r.of < 3) return 'neutral';
    var f = (r.rank - 1) / (r.of - 1);
    return f <= 1 / 3 ? 'good' : (f >= 2 / 3 ? 'bad' : 'mid');
  }

  function ordinal(n) {
    var s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  function fmt(value, kind) {
    if (value == null) return '—';
    if (kind === 'pct') return value.toFixed(2) + '%';
    if (kind === 'money') {
      if (value >= 1e7) return '₹' + (value / 1e7).toFixed(2) + ' Cr';
      if (value >= 1e5) return '₹' + (value / 1e5).toFixed(1) + ' L';
      return '₹' + Math.round(value).toLocaleString('en-IN');
    }
    return Math.round(value).toLocaleString('en-IN');
  }

  // Unit the login sees: { level, name } or { level:'zone' }.
  function unitOfScope(scope) {
    if (!scope || scope.unscoped || scope.level === 'zone') return { level: 'zone', name: '' };
    var first = function (set) { return set && set.size ? Array.from(set)[0] : ''; };
    var lvl = scope.level;
    var name = lvl === 'ccc' ? first(scope.cccs) : (lvl === 'division' ? first(scope.divisions) : first(scope.regions));
    var multi = (lvl === 'ccc' ? scope.cccs : (lvl === 'division' ? scope.divisions : scope.regions));
    return { level: lvl, name: name, multiple: !!(multi && multi.size > 1) };
  }

  /**
   * sources: { nsc, mc, loss, capex, costcenter, defective, loadext } (arrays or null)
   * asOn:    { nsc: '...', ... } optional date strings per card
   */
  function compute(scopeApi, scope, sources, asOn, keys) {
    var T = tree(scopeApi);
    var unit = unitOfScope(scope);
    var figs = {};
    if (sources.nsc) figs.nsc = nscFigures(scopeApi, sources.nsc);
    if (sources.mc) figs.mc = mcFigures(scopeApi, sources.mc);
    if (sources.loss) { figs.atc = lossFigures(scopeApi, sources.loss, 'CUM. AT&C LOSS'); figs.coll = lossFigures(scopeApi, sources.loss, 'COLL. EFF.'); }
    if (sources.capex && sources.costcenter) figs.capex = capexFigures(scopeApi, sources.capex, sources.costcenter);
    if (sources.defective) figs.defective = defectiveFigures(scopeApi, sources.defective);
    if (sources.loadext) figs.loadext = loadExtFigures(scopeApi, sources.loadext);
    if (sources.nsc) {
      figs.nsc30 = nsc30Figures(scopeApi, sources.nsc);
      figs.nsc30.split = {
        nonPole7: nscNonPole7Figures(scopeApi, sources.nsc),
        pole30: nscPole30Figures(scopeApi, sources.nsc)
      };
    }
    if (sources.mc) figs.mc90 = mc90Figures(scopeApi, sources.mc);
    if (sources.defective) figs.def10 = def10Figures(scopeApi, sources.defective);
    if (sources.cmo) figs.cmo = cmoFigures(scopeApi, sources.cmo);
    if (sources.docket) figs.docket = docketFigures(scopeApi, sources.docket);
    if (sources.dd) figs.dd7 = dd7Figures(scopeApi, sources.dd, sources._now);
    if (sources.disconnection) figs.top20def = top20defFigures(scopeApi, sources.disconnection);

    var isRate = function (c) { return c.kind === 'pct'; };
    var list = keys ? keys.map(function (k) { return CARDS.find(function (c) { return c.key === k; }); }).filter(Boolean) : CARDS;
    return list.map(function (c) {
      var f = figs[c.key];
      var srcKey = { nsc30: 'nsc', mc90: 'mc', def10: 'defective', dd7: 'dd', top20def: 'disconnection' }[c.key] || c.key;
      var card = { key: c.key, label: c.label, page: c.page, title: c.title, better: c.better, asOn: (asOn && (asOn[c.key] || asOn[srcKey])) || (f && f.asOn) || '' };
      // Region-only data (CMO): not shown to CCC or division logins.
      if (c.regionOnly && (unit.level === 'ccc' || unit.level === 'division')) { card.hidden = true; return card; }
      if (!f) { card.missing = true; card.display = '—'; return card; }
      // Counts: an office with no rows has 0 pending. Rates: no row means unknown.
      var get = function (level, name) {
        var v = f[level][name];
        return v == null ? (isRate(c) ? null : 0) : v;
      };
      var value, peers = [], peerNames = [];
      if (unit.level === 'zone') {
        value = f.zone;
        var zl = c.regionOnly ? 'region' : 'division';
        peerNames = c.regionOnly ? T.regions : T.divisions;
        peers = peerNames.map(function (d) { return get(zl, d); });
        var known = peerNames.map(function (d, i) { return { d: d, v: peers[i] }; }).filter(function (x) { return x.v != null; });
        known.sort(function (a, b) { return c.better === 'high' ? b.v - a.v : a.v - b.v; });
        if (known.length > 1) { card.best = known[0].d; card.worst = known[known.length - 1].d; }
      } else {
        value = get(unit.level, unit.name);
        if (unit.level === 'ccc') {
          var p = scopeApi.parentOfCcc ? scopeApi.parentOfCcc(unit.name) : null;
          peerNames = p ? T.cccsByDiv[p.division] : [];
          card.peerGroup = p ? p.division + ' division' : '';
        } else if (unit.level === 'division') {
          peerNames = T.divisions; card.peerGroup = 'divisions';
        } else {
          peerNames = T.regions; card.peerGroup = 'regions';
        }
        peers = peerNames.map(function (n) { return get(unit.level, n); });
        if (!unit.multiple) {
          var r = rankOf(value, peers, c.better);
          if (r) { card.rank = r.rank; card.of = r.of; card.rankText = ordinal(r.rank) + ' of ' + r.of; card.tone = tone(r); }
        }
      }
      card.value = value;
      card.display = fmt(value, c.kind);
      if (f.split) {
        var np7 = unit.level === 'zone' ? f.split.nonPole7.zone : (f.split.nonPole7[unit.level][unit.name] || 0);
        var p30 = unit.level === 'zone' ? f.split.pole30.zone : (f.split.pole30[unit.level][unit.name] || 0);
        card.splitItems = [
          { key: 'nonPole7', label: 'Non-Pole >7d', value: np7, display: fmt(np7, 'count') },
          { key: 'pole30', label: 'Pole >30d', value: p30, display: fmt(p30, 'count') }
        ];
      }
      if (f.amount) {
        var amtVal = unit.level === 'zone' ? f.amount.zone : (f.amount[unit.level][unit.name] || 0);
        card.amount = amtVal;
        card.amountDisplay = fmt(amtVal, 'money');
      } else if (f.meta) {
        var mVal = unit.level === 'zone' ? f.meta.zone : (f.meta[unit.level][unit.name] || { count: 0, noAction: 0 });
        if (mVal.count) {
          card.amountDisplay = mVal.count + ' consumers' + (mVal.noAction ? ' · ' + mVal.noAction + ' no action' : '');
        }
      }
      if (value == null) card.missing = true;
      return card;
    });
  }

  /**
   * Brief strip for a report page (browser only). host: element.
   * opts.rank: a card from compute() (rankText/tone/peerGroup or best/worst).
   * opts.actions: [{ label, count | value, tone:'bad'|'warn'|'ok', active, onClick }]
   *   value (text) is shown instead of count. Actions with count 0 and no value
   *   are dropped; if none remain, opts.allClear is shown.
   * opts.title: heading before the actions (default "Needs action").
   * opts.links: [{ label, icon, onClick }] quiet buttons at the end.
   */
  function renderBrief(host, opts) {
    if (!host || typeof document === 'undefined') return;
    opts = opts || {};
    var mk = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    host.textContent = '';
    host.classList.add('mzo-brief');
    var r = opts.rank;
    if (r && !r.missing && (r.rankText || r.best)) {
      var rk = mk('div', 'mzo-brief-rank' + (r.tone ? ' tone-' + r.tone : ''));
      if (r.rankText) {
        rk.appendChild(mk('span', null, opts.rankLabel || 'Rank'));
        rk.appendChild(mk('b', null, r.rankText));
        if (r.peerGroup) rk.appendChild(mk('span', null, 'in ' + r.peerGroup));
      } else {
        rk.appendChild(mk('span', null, 'Best'));
        rk.appendChild(mk('b', null, r.best));
        rk.appendChild(mk('span', null, '· Worst'));
        rk.appendChild(mk('b', null, r.worst));
      }
      host.appendChild(rk);
    }
    var acts = (opts.actions || []).filter(function (a) { return a && (a.value != null || a.count > 0); });
    host.appendChild(mk('span', 'mzo-brief-title', opts.title || 'Needs action'));
    var box = mk('div', 'mzo-brief-acts');
    if (!acts.length) box.appendChild(mk('span', 'mzo-brief-none', opts.allClear || 'Nothing overdue'));
    acts.forEach(function (a) {
      var b = mk('button', 'mzo-act mzo-act--' + (a.tone || 'warn') + (a.active ? ' is-active' : ''));
      b.type = 'button';
      b.setAttribute('aria-pressed', a.active ? 'true' : 'false');
      b.title = a.active ? 'Showing these. Click to clear.' : 'Show these';
      b.appendChild(mk('span', null, a.label));
      b.appendChild(mk('b', null, a.value != null ? String(a.value) : Math.round(a.count).toLocaleString('en-IN')));
      if (a.onClick) b.addEventListener('click', a.onClick);
      box.appendChild(b);
    });
    (opts.links || []).forEach(function (l) {
      var b = mk('button', 'mzo-act mzo-act--quiet');
      b.type = 'button';
      if (l.icon) { var i = mk('i', l.icon); i.setAttribute('aria-hidden', 'true'); b.appendChild(i); }
      b.appendChild(mk('span', null, l.label));
      if (l.onClick) b.addEventListener('click', l.onClick);
      box.appendChild(b);
    });
    host.appendChild(box);
    host.hidden = false;
  }

  /** Rank card for one measure, from the page's own unfiltered rows. */
  function rankFor(scopeApi, key, sources) {
    if (!scopeApi || !scopeApi.getScope) return null;
    var cards = compute(scopeApi, scopeApi.getScope(), sources, {});
    for (var i = 0; i < cards.length; i++) if (cards[i].key === key) return cards[i];
    return null;
  }

  function inScope(scope, p) {
    if (!p || !p.region) return false;
    if (!scope || scope.unscoped || scope.level === 'zone') return true;
    if (scope.level === 'region') return !!(scope.regions && scope.regions.has(p.region));
    if (scope.level === 'division') return !!(p.division && scope.divisions && scope.divisions.has(p.division));
    if (scope.level === 'ccc') return !!(p.ccc && scope.cccs && scope.cccs.has(p.ccc));
    return false;
  }

  function fmtDateDmy(d) {
    if (!d || isNaN(d.getTime())) return '—';
    return String(d.getDate()).padStart(2, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + d.getFullYear();
  }

  function nonEmptyFields(pairs) {
    return (pairs || []).filter(function (p) {
      return p && p[1] != null && String(p[1]).trim() !== '' && String(p[1]).trim() !== '—';
    });
  }

  function makeCardDetail(title, subtitle, badge, sections, note) {
    return {
      type: 'card',
      title: title || 'Details',
      subtitle: subtitle || '',
      badge: badge || '',
      sections: (sections || []).map(function (s) {
        return { heading: s.heading, fields: nonEmptyFields(s.fields) };
      }).filter(function (s) { return s.fields.length > 0; }),
      note: note || ''
    };
  }

  /**
   * Filtered rows for a home KPI card modal, matching compute() exactly.
   * Returns { columns, rows, details?, tabs?, totalCount, totalAmount, note }.
   */
  function rowsForCard(scopeApi, scope, cardKey, rawRows, now, extra) {
    var list = Array.isArray(rawRows) ? rawRows : [];
    if (cardKey === 'nsc30') {
      var seen = Object.create(null);
      var np7 = [];
      var p30 = [];
      list.forEach(function (r) {
        var s = nscDelaySerial(r);
        var hasPole = nscHasPole(r);
        var isNp7 = !hasPole && s >= 3 && s <= 8;
        var isP30 = hasPole && s >= 5 && s <= 8;
        if (!isNp7 && !isP30) return;
        var a = str(r && r.APPL_NO);
        var ak = a.toLowerCase();
        if (!ak || seen[ak]) return;
        seen[ak] = true;
        var p = resolveCcc(scopeApi, r, ['CCC_CODE', 'CCC CODE'], ['SUPP_OFF', 'CCC']);
        if (!inScope(scope, p)) return;
        var delayDays = num(r && (r.DelayInSC || r.DELAY_IN_SC || r.Delay));
        var delayLabel = pick(r, ['DelayRange', 'DELAY_RANGE']) || (delayDays != null ? (Math.round(delayDays) + ' d') : ('Band ' + s));
        var poles = hasPole ? (parseInt(str(r && r.NO_OF_POLES), 10) || 1) : 0;
        var cname = pick(r, ['NAME', 'CON_NAME', 'CONSUMER_NAME']) || '—';
        var office = p.ccc || p.division || pick(r, ['SUPP_OFF', 'CCC']) || '—';
        var cls = pick(r, ['CONN_CLASS', 'CLASS', 'BASE_CLASS']) || '—';
        var detail = makeCardDetail(
          cname,
          'Appl No: ' + a + ' · ' + office,
          hasPole ? ('Pole (' + poles + ') · ' + delayLabel) : ('Non-Pole · ' + delayLabel),
          [
            {
              heading: 'Consumer Details',
              fields: [
                ['Application No', a],
                ['Consumer Name', cname],
                ['Phone', pick(r, ['PHONE_NO', 'MOBILE', 'MOBILE_NO', 'PHONE'])],
                ['Address', pick(r, ['ADDRESS', 'ADDR', 'PREMISES_ADDR'])],
                ['Class / Phase', [cls, pick(r, ['CONN_PHASE', 'PHASE', 'APPLIED_PHASE'])].filter(Boolean).join(' · ')],
                ['Applied Load', pick(r, ['LOAD_APPLIED', 'APPLIED_LOAD', 'LOAD', 'CON_LOAD'])]
              ]
            },
            {
              heading: 'Office & Execution',
              fields: [
                ['CCC', p.ccc || pick(r, ['SUPP_OFF', 'CCC'])],
                ['Division', p.division || pick(r, ['DIVN_NAME', 'DIVISION'])],
                ['Region', p.region || pick(r, ['REGION'])],
                ['No. of Poles', hasPole ? String(poles) : '0 (Non-Pole)'],
                ['Agency / WO', pick(r, ['AGENCY_NAME', 'AGENCY']) || 'WO not issued'],
                ['Collection Date', pick(r, ['COLL_DATE', 'QUOTATION_DATE'])],
                ['Delay', delayDays != null ? (Math.round(delayDays) + ' days (' + delayLabel + ')') : delayLabel],
                ['Status / Stage', pick(r, ['STATUS', 'STAGE', 'REMARKS', 'PENDING_REASON'])]
              ]
            }
          ]
        );
        var item = {
          sortKey: delayDays != null ? delayDays : s * 1000,
          cells: [a, cname, office, cls, hasPole ? String(poles) : '0', delayLabel],
          detail: detail
        };
        if (isNp7) np7.push(item);
        if (isP30) p30.push(item);
      });
      np7.sort(function (x, y) { return y.sortKey - x.sortKey; });
      p30.sort(function (x, y) { return y.sortKey - x.sortKey; });
      var np7Rows = np7.map(function (x) { return x.cells; });
      var np7Details = np7.map(function (x) { return x.detail; });
      var p30Rows = p30.map(function (x) { return x.cells; });
      var p30Details = p30.map(function (x) { return x.detail; });
      return {
        columns: [
          { label: 'Appl No' },
          { label: 'Consumer' },
          { label: 'Office' },
          { label: 'Class' },
          { label: 'Poles', align: 'right' },
          { label: 'Delay', align: 'right' }
        ],
        tabs: [
          { key: 'nonPole7', label: 'Non-Pole >7d', rows: np7Rows, details: np7Details, totalCount: np7Rows.length },
          { key: 'pole30', label: 'Pole >30d', rows: p30Rows, details: p30Details, totalCount: p30Rows.length }
        ],
        rows: np7Rows,
        details: np7Details,
        totalCount: np7Rows.length
      };
    }

    if (cardKey === 'mc90') {
      var mcOut = [];
      list.forEach(function (r) {
        var a = mcDate(r && r['Report Date']), b = mcDate(r && r['Meter Installation Date']);
        if (!a || !b) return;
        var days = Math.round((a - b) / 86400000);
        if (days < 90) return;
        var p = resolveCcc(scopeApi, r, ['SUBSTR(A.SUPP_OFF,-7,7)', 'CCC_CODE'], ['CCC', 'SUPP_OFF']);
        if (!inScope(scope, p)) return;
        var appl = pick(r, ['APPL_NO', 'CON_ID']) || '—';
        var fullName = [str(r && r.FNAME), str(r && r.LNAME)].filter(Boolean).join(' ') || pick(r, ['NAME', 'CONSUMER_NAME']) || '—';
        var office = p.ccc || p.division || pick(r, ['CCC', 'SUPP_OFF']) || '—';
        var instDt = str(r && r['Meter Installation Date']) || '—';
        var detail = makeCardDetail(
          fullName,
          'Appl No: ' + appl + ' · ' + office,
          days.toLocaleString('en-IN') + ' days delayed',
          [
            {
              heading: 'Consumer & Connection',
              fields: [
                ['Application No', appl],
                ['Consumer ID', pick(r, ['CON_ID', 'CONSUMER_ID'])],
                ['Consumer Name', fullName],
                ['Phone', pick(r, ['PHONE', 'MOBILE', 'PHONE_NO'])],
                ['Class', pick(r, ['CONN_CLASS', 'CLASS', 'BASE_CLASS'])],
                ['Meter No', pick(r, ['METER_NO', 'METER NO', 'MTR_NO'])]
              ]
            },
            {
              heading: 'Office & Timeline',
              fields: [
                ['CCC', p.ccc || pick(r, ['CCC', 'SUPP_OFF'])],
                ['Division', p.division],
                ['Region', p.region],
                ['Meter Installation Date', instDt],
                ['Report Date', str(r && r['Report Date'])],
                ['Pending Delay', days.toLocaleString('en-IN') + ' days'],
                ['Agency / Remarks', pick(r, ['AGENCY', 'AGENCY_NAME', 'REMARKS', 'STATUS'])]
              ]
            }
          ]
        );
        mcOut.push({
          sortKey: days,
          cells: [appl, fullName, office, instDt, days.toLocaleString('en-IN') + ' d'],
          detail: detail
        });
      });
      mcOut.sort(function (x, y) { return y.sortKey - x.sortKey; });
      return {
        columns: [
          { label: 'Appl No' },
          { label: 'Consumer' },
          { label: 'Office' },
          { label: 'Installed' },
          { label: 'Delay', align: 'right' }
        ],
        rows: mcOut.map(function (x) { return x.cells; }),
        details: mcOut.map(function (x) { return x.detail; }),
        totalCount: mcOut.length
      };
    }

    if (cardKey === 'def10') {
      var byOff = Object.create(null);
      var totalOver10 = 0;
      list.forEach(function (r) {
        var o10 = num(r && r.over10) || 0;
        if (o10 <= 0) return;
        var p = resolveCcc(scopeApi, r, ['CCC_CODE'], []);
        if (!inScope(scope, p)) return;
        var tot = num(r && r.total) || 0;
        var offName = p.ccc || p.division || p.region;
        var key = (p.division || '') + '|' + offName;
        if (!byOff[key]) {
          byOff[key] = {
            office: offName, division: p.division || p.region, region: p.region || '',
            code: str(r && r.CCC_CODE), over10: 0, total: 0,
            b0_1: 0, b1_3: 0, b3_5: 0, b5_10: 0, dom: 0, com: 0, ind: 0, agri: 0
          };
        }
        var o = byOff[key];
        o.over10 += o10;
        o.total += tot;
        o.b0_1 += num(r && (r.lt1 || r.y0_1 || r['0_1'])) || 0;
        o.b1_3 += num(r && (r.y1_3 || r['1_3'])) || 0;
        o.b3_5 += num(r && (r.y3_5 || r['3_5'])) || 0;
        o.b5_10 += num(r && (r.y5_10 || r['5_10'])) || 0;
        o.dom += num(r && (r.dom || r.DOM)) || 0;
        o.com += num(r && (r.com || r.COM)) || 0;
        o.ind += num(r && (r.ind || r.IND)) || 0;
        o.agri += num(r && (r.agri || r.AGRI)) || 0;
        totalOver10 += o10;
      });
      var defRows = Object.keys(byOff).map(function (k) { return byOff[k]; });
      defRows.sort(function (x, y) { return y.over10 - x.over10; });
      return {
        columns: [
          { label: 'Office' },
          { label: 'Division' },
          { label: '>10y Def', align: 'right' },
          { label: 'Total Def', align: 'right' }
        ],
        rows: defRows.map(function (x) {
          return [x.office, x.division, Math.round(x.over10).toLocaleString('en-IN'), Math.round(x.total).toLocaleString('en-IN')];
        }),
        details: defRows.map(function (x) {
          var pct = x.total ? ((x.over10 / x.total) * 100).toFixed(1) + '%' : '—';
          return makeCardDetail(
            x.office + ' — Defective Meters',
            [x.division ? (x.division + ' Division') : '', x.code ? ('Code ' + x.code) : ''].filter(Boolean).join(' · '),
            Math.round(x.over10).toLocaleString('en-IN') + ' (>10y)',
            [
              {
                heading: 'Summary Counts',
                fields: [
                  ['Defective > 10 Years', Math.round(x.over10).toLocaleString('en-IN')],
                  ['Total Defective Meters', Math.round(x.total).toLocaleString('en-IN')],
                  ['Share > 10 Years', pct],
                  ['Region', x.region]
                ]
              },
              {
                heading: 'Age Band Breakdown',
                fields: [
                  ['0 – 1 Year', x.b0_1 ? Math.round(x.b0_1).toLocaleString('en-IN') : ''],
                  ['1 – 3 Years', x.b1_3 ? Math.round(x.b1_3).toLocaleString('en-IN') : ''],
                  ['3 – 5 Years', x.b3_5 ? Math.round(x.b3_5).toLocaleString('en-IN') : ''],
                  ['5 – 10 Years', x.b5_10 ? Math.round(x.b5_10).toLocaleString('en-IN') : '']
                ]
              },
              {
                heading: 'Class Breakdown',
                fields: [
                  ['Domestic', x.dom ? Math.round(x.dom).toLocaleString('en-IN') : ''],
                  ['Commercial', x.com ? Math.round(x.com).toLocaleString('en-IN') : ''],
                  ['Industrial', x.ind ? Math.round(x.ind).toLocaleString('en-IN') : ''],
                  ['Agriculture', x.agri ? Math.round(x.agri).toLocaleString('en-IN') : '']
                ]
              }
            ],
            'Count-only office summary — open Defective Meter for full age/class analysis.'
          );
        }),
        totalCount: Math.round(totalOver10),
        note: 'Click any office for breakdown (open Defective Meter for full details).'
      };
    }

    if (cardKey === 'cmo') {
      var unit = unitOfScope(scope);
      if (unit.level === 'ccc' || unit.level === 'division') {
        return { columns: [], rows: [], totalCount: 0 };
      }
      var H = (scopeApi && scopeApi.HIERARCHY) || {};
      var cmoOut = [];
      list.forEach(function (r) {
        if (str(r && r['Pending With']) === 'Disposed / pending with HQ') return;
        var d = str(r && r.District).toLowerCase();
        if (!d) return;
        var reg = Object.keys(H).filter(function (k) {
          return k.toLowerCase() === d || (H[k].aliases || []).indexOf(d) >= 0;
        })[0];
        if (!inScope(scope, { region: reg })) return;
        var since = pick(r, ['Grievance Since', 'Pending Since', 'Live Since', 'Days', 'Age']);
        var sinceNum = num(since);
        var ageDisp = since ? (sinceNum != null ? Math.round(sinceNum) + ' d' : since) : '—';
        var compName = pick(r, ['Name', 'Applicant Name', 'Complainant']) || '—';
        var dist = str(r && r.District) || reg;
        var pendingWith = str(r && r['Pending With']) || '—';
        var desc = pick(r, ['Grievance Description', 'Description', 'Subject', 'Category']) || '—';
        var detail = makeCardDetail(
          compName,
          [dist, pendingWith].filter(Boolean).join(' · '),
          ageDisp !== '—' ? ('Pending ' + ageDisp) : 'Pending',
          [
            {
              heading: 'Complainant & Location',
              fields: [
                ['Complainant', compName],
                ['Grievance ID / Docket', pick(r, ['Grievance ID', 'Docket No', 'ID', 'Ref No', 'Reference No'])],
                ['Mobile / Phone', pick(r, ['Mobile', 'Mobile No', 'Phone', 'Contact No'])],
                ['District', dist],
                ['Office / CCC / Division', pick(r, ['CCC', 'Office', 'Division', 'Pending With'])],
                ['Pending With', pendingWith]
              ]
            },
            {
              heading: 'Timeline & Category',
              fields: [
                ['Grievance Date / Since', pick(r, ['Grievance Date', 'Date', 'Received Date', 'Grievance Since'])],
                ['Pending Age', ageDisp],
                ['Category / Subject', pick(r, ['Category', 'Subject', 'Type'])],
                ['Report Date', pick(r, ['Report Date'])]
              ]
            }
          ],
          [desc !== '—' ? ('Grievance: ' + desc) : '', pick(r, ['Action Taken', 'Remarks', 'Status']) ? ('Remarks: ' + pick(r, ['Action Taken', 'Remarks', 'Status'])) : ''].filter(Boolean).join('\n\n')
        );
        cmoOut.push({
          sortKey: sinceNum != null ? sinceNum : -1,
          cells: [compName, dist, pendingWith, ageDisp, desc],
          detail: detail
        });
      });
      cmoOut.sort(function (x, y) { return y.sortKey - x.sortKey; });
      return {
        columns: [
          { label: 'Name' },
          { label: 'District' },
          { label: 'Pending With' },
          { label: 'Age', align: 'right' },
          { label: 'Details' }
        ],
        rows: cmoOut.map(function (x) { return x.cells; }),
        details: cmoOut.map(function (x) { return x.detail; }),
        totalCount: cmoOut.length
      };
    }

    if (cardKey === 'docket') {
      var dkOut = [];
      var dkDetails = [];
      list.forEach(function (r) {
        var p = resolveCcc(scopeApi, r, ['ccc_code', 'CCC_CODE'], ['ccc_name']);
        if (!inScope(scope, p)) return;
        var docNo = pick(r, ['doc_no', 'DOCKET_NO']) || '—';
        var conId = pick(r, ['con_id', 'CON_ID']) || '—';
        var party = pick(r, ['PARTY_NAME', 'NAME']) || '—';
        var office = p.ccc || p.division || pick(r, ['ccc_name']) || '—';
        var prob = pick(r, ['prob_type', 'PROB_TYPE']) || '—';
        var created = pick(r, ['doc_crn_dt', 'CREATED_AT']) || '—';
        dkOut.push([docNo, conId, party, office, prob, created]);
        dkDetails.push(makeCardDetail(
          party,
          'Docket: ' + docNo + ' · ' + office,
          prob,
          [
            {
              heading: 'Docket Information',
              fields: [
                ['Docket No', docNo],
                ['Consumer ID', conId],
                ['Party Name', party],
                ['Mobile / Phone', pick(r, ['mob_no', 'MOBILE_NO', 'PHONE', 'contact_no'])],
                ['Address', pick(r, ['ADDRESS', 'address', 'LOC_DESC'])]
              ]
            },
            {
              heading: 'Fault & Office',
              fields: [
                ['CCC', p.ccc || pick(r, ['ccc_name'])],
                ['Division', p.division],
                ['Problem Type', prob],
                ['Sub-Problem', pick(r, ['sub_prob_type', 'SUB_PROB_TYPE', 'prob_desc'])],
                ['Created On', created],
                ['Status', pick(r, ['status', 'STATUS', 'doc_stat'])]
              ]
            }
          ],
          pick(r, ['remarks', 'REMARKS', 'complaint_desc', 'COMPLAINT_DESC'])
        ));
      });
      return {
        columns: [
          { label: 'Doc No' },
          { label: 'Con ID' },
          { label: 'Party' },
          { label: 'Office' },
          { label: 'Problem' },
          { label: 'Created' }
        ],
        rows: dkOut,
        details: dkDetails,
        totalCount: dkOut.length
      };
    }

    if (cardKey === 'dd7') {
      var today = now ? new Date(now) : new Date();
      today.setHours(0, 0, 0, 0);
      var ddOut = [];
      var totalAmt = 0;
      list.forEach(function (r) {
        var osd = num(r && r.OUTSTANDING);
        if (!osd || osd <= 0) return;
        var discon = parseYmd8(r && r.DISCON_DT);
        if (!discon) return;
        var due = new Date(discon);
        due.setDate(due.getDate() + 180);
        var days = Math.ceil((due.getTime() - today.getTime()) / 86400000);
        if (days < 0 || days > 7) return;
        var p = resolveCcc(scopeApi, r, ['CCC_CODE', 'OFFICE_CODE'], ['CCC_NAME', 'CCC']);
        if (!inScope(scope, p)) return;
        totalAmt += osd;
        var conId = pick(r, ['CON_ID', 'CONSUMER_ID', 'CON_NO']) || '—';
        var cname = pick(r, ['NAME', 'CONSUMER_NAME']) || '—';
        var office = p.ccc || p.division || pick(r, ['CCC_NAME', 'CCC_CODE']) || '—';
        var dueStr = fmtDateDmy(due) + (days === 0 ? ' (Today)' : ' (+' + days + 'd)');
        var osdStr = '₹' + Math.round(osd).toLocaleString('en-IN');
        var detail = makeCardDetail(
          cname,
          'Con ID: ' + conId + ' · ' + office,
          osdStr + ' · ' + (days === 0 ? 'Due Today' : ('In ' + days + 'd')),
          [
            {
              heading: 'Consumer Details',
              fields: [
                ['Consumer ID', conId],
                ['Name', cname],
                ['Mobile / Phone', pick(r, ['MOBILE', 'MOBILE_NO', 'PHONE', 'PHONE_NO'])],
                ['Address', pick(r, ['ADDRESS', 'ADDR'])],
                ['Class / Tariff', pick(r, ['BASE_CLASS', 'CLASS', 'TARIFF', 'CONN_CLASS'])],
                ['Meter No', pick(r, ['METER_NO', 'MTR_NO'])]
              ]
            },
            {
              heading: 'Disconnection & Due',
              fields: [
                ['CCC', p.ccc || pick(r, ['CCC_NAME', 'CCC_CODE'])],
                ['Division', p.division],
                ['Disconnection Date', fmtDateDmy(discon)],
                ['DD Due Date (180d)', dueStr],
                ['Outstanding (OSD)', osdStr],
                ['MRU / Portion', pick(r, ['MRU', 'PORTION'])]
              ]
            }
          ]
        );
        ddOut.push({
          sortKey: osd,
          cells: [conId, cname, office, dueStr, osdStr],
          detail: detail
        });
      });
      ddOut.sort(function (x, y) { return y.sortKey - x.sortKey; });
      return {
        columns: [
          { label: 'Con ID' },
          { label: 'Consumer' },
          { label: 'Office' },
          { label: 'DD Due' },
          { label: 'OSD', align: 'right' }
        ],
        rows: ddOut.map(function (x) { return x.cells; }),
        details: ddOut.map(function (x) { return x.detail; }),
        totalCount: ddOut.length,
        totalAmount: totalAmt,
        totalAmountDisplay: fmt(totalAmt, 'money')
      };
    }

    if (cardKey === 'top20def') {
      var topOut = [];
      list.forEach(function (r) {
        var d = parseDisconRow(scopeApi, r);
        if (!d || !inScope(scope, d.p)) return;
        d.raw = r;
        topOut.push(d);
      });
      topOut.sort(function (x, y) { return y.osd - x.osd; });
      var slice = topOut.slice(0, 20);
      var sumAmt = 0;
      slice.forEach(function (d) { sumAmt += d.osd; });
      return {
        columns: [
          { label: 'Con ID' },
          { label: 'Consumer' },
          { label: 'Office' },
          { label: 'Class' },
          { label: 'Status' },
          { label: 'OSD', align: 'right' }
        ],
        rows: slice.map(function (d) {
          return [d.id, d.name, d.office, d.cls, d.status, '₹' + Math.round(d.osd).toLocaleString('en-IN')];
        }),
        details: slice.map(function (d) {
          var r = d.raw || {};
          var osdStr = '₹' + Math.round(d.osd).toLocaleString('en-IN');
          return makeCardDetail(
            d.name,
            'Con ID: ' + d.id + ' · ' + d.office,
            osdStr + ' · ' + d.status,
            [
              {
                heading: 'Defaulter Details',
                fields: [
                  ['Consumer ID', d.id],
                  ['Consumer Name', d.name],
                  ['Mobile / Phone', pick(r, ['MOBILE', 'MOBILE_NO', 'PHONE', 'PHONE_NO'])],
                  ['Address', pick(r, ['ADDRESS', 'ADDR'])],
                  ['Class', d.cls],
                  ['Outstanding (OSD)', osdStr]
                ]
              },
              {
                heading: 'Office & Action Status',
                fields: [
                  ['CCC', d.p && d.p.ccc || d.office],
                  ['Division', d.p && d.p.division],
                  ['Action Status', d.status],
                  ['Disconnection Date', pick(r, ['DISCON_DT', 'DISCONNECTION_DATE', 'DATE'])],
                  ['Payment / Paid Amt', pick(r, ['PAID_AMT', 'PAYMENT_AMT', 'AMOUNT_PAID'])],
                  ['Notice / Follow-up', pick(r, ['REMARKS', 'ACTION_TAKEN', 'FOLLOWUP'])]
                ]
              }
            ]
          );
        }),
        totalCount: slice.length,
        totalAmount: sumAmt,
        totalAmountDisplay: fmt(sumAmt, 'money'),
        note: 'Top 20 uncleared defaulters by OSD (click any row for details).'
      };
    }

    if (cardKey === 'capex') {
      var T = tree(scopeApi);
      var costcenter = (extra && extra.costcenter) || [];
      var vendors = (extra && extra.vendors) || [];
      var unitOf = Object.create(null);
      costcenter.forEach(function (e) {
        if (e && e['Cost Cen_Code']) {
          unitOf[str(e['Cost Cen_Code'])] = { unit: str(e['Unit Name']), division: str(e['Division Name']) };
        }
      });
      var vendorNameOf = Object.create(null);
      vendors.forEach(function (v) {
        if (v && v.VENDOR_NO && v.NAME) vendorNameOf[str(v.VENDOR_NO)] = str(v.NAME);
      });
      var byVendor = Object.create(null);
      var grandTotal = 0;
      list.forEach(function (r) {
        var val = num(r && r['Net Balance Value']);
        if (!val) return;
        var u = unitOf[str(r && r['Cost Centre'])];
        if (!u) return;
        var div = scopeApi.divisionNameOf ? scopeApi.divisionNameOf(u.division) : '';
        var reg = div ? (T.divRegion[div] || '') : '';
        var ccc = '';
        var m = u.unit.match(/^(.*?)\s+CCC$/i);
        if (m) {
          var pc = scopeApi.parentOfCcc ? scopeApi.parentOfCcc(m[1]) : null;
          if (pc) { ccc = pc.ccc; if (!div) div = pc.division; if (!reg) reg = pc.region; }
        }
        if (!inScope(scope, { region: reg, division: div, ccc: ccc })) return;
        var vCode = str(r && r.Vendor);
        var vName = (vCode && vendorNameOf[vCode]) || (vCode ? ('Vendor ' + vCode) : 'Unknown Vendor');
        if (!byVendor[vName]) byVendor[vName] = { name: vName, code: vCode, value: 0, entries: [] };
        byVendor[vName].value += val;
        byVendor[vName].entries.push({
          val: val,
          po: pick(r, ['Purchasing Document', 'PO Number', 'PO No', 'Document Number', 'Order']) || '—',
          desc: pick(r, ['Short Text', 'Material Description', 'Work Description', 'Project Definition', 'WBS Element', 'Text']) || '—',
          unit: u.unit || div || '—',
          div: div || u.division || '—',
          dt: pick(r, ['Document Date', 'Posting Date', 'PO Date']) || '—',
          raw: r
        });
        grandTotal += val;
      });
      var vList = Object.keys(byVendor)
        .map(function (name) { return byVendor[name]; })
        .filter(function (x) { return Math.abs(x.value) >= 0.01; })
        .sort(function (a, b) { return b.value - a.value; });
      return {
        columns: [
          { label: 'Vendor' },
          { label: 'Advance (₹)', align: 'right' },
          { label: 'Share', align: 'right' }
        ],
        rows: vList.map(function (x) {
          var pct = grandTotal ? ((x.value / grandTotal) * 100).toFixed(1) + '%' : '—';
          return [x.name, '₹' + Math.round(x.value).toLocaleString('en-IN'), pct];
        }),
        details: vList.map(function (x) {
          x.entries.sort(function (a, b) { return b.val - a.val; });
          return {
            type: 'table',
            title: x.name,
            subtitle: x.entries.length + ' line item(s) · Total ' + fmt(x.value, 'money'),
            columns: [
              { label: 'Doc / PO' },
              { label: 'Work / Description' },
              { label: 'Unit / Office' },
              { label: 'Date' },
              { label: 'Net Balance (₹)', align: 'right' }
            ],
            rows: x.entries.map(function (e) {
              return [e.po, e.desc, e.unit, e.dt, '₹' + Math.round(e.val).toLocaleString('en-IN')];
            }),
            details: x.entries.map(function (e) {
              return makeCardDetail(
                e.po !== '—' ? ('PO / Doc ' + e.po) : x.name,
                x.name + ' · ' + e.unit,
                '₹' + Math.round(e.val).toLocaleString('en-IN'),
                [
                  {
                    heading: 'Advance Line Item',
                    fields: [
                      ['Vendor', x.name + (x.code ? ' (' + x.code + ')' : '')],
                      ['Document / PO', e.po],
                      ['Unit / Office', e.unit],
                      ['Division', e.div],
                      ['Cost Centre', str(e.raw && e.raw['Cost Centre'])],
                      ['Date', e.dt],
                      ['Net Balance Value', '₹' + Math.round(e.val).toLocaleString('en-IN')],
                      ['WBS / Scheme', pick(e.raw, ['WBS Element', 'Project Definition', 'Scheme'])]
                    ]
                  }
                ],
                e.desc !== '—' ? e.desc : ''
              );
            })
          };
        }),
        totalCount: vList.length,
        totalAmount: grandTotal,
        totalAmountDisplay: fmt(grandTotal, 'money'),
        note: 'Click any vendor to view PO / work-wise advance breakdown.'
      };
    }

    return { columns: [], rows: [], totalCount: 0 };
  }

  var api = { CARDS: CARDS, HOME_KEYS: HOME_KEYS, renderBrief: renderBrief, rankFor: rankFor, rowsForCard: rowsForCard, compute: compute, rankOf: rankOf, tone: tone, ordinal: ordinal, fmt: fmt, unitOfScope: unitOfScope,
    _internals: { nsc30Figures: nsc30Figures, mc90Figures: mc90Figures, def10Figures: def10Figures, cmoFigures: cmoFigures, docketFigures: docketFigures, dd7Figures: dd7Figures, top20defFigures: top20defFigures, nscFigures: nscFigures, mcFigures: mcFigures, lossFigures: lossFigures, capexFigures: capexFigures, defectiveFigures: defectiveFigures, loadExtFigures: loadExtFigures } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.MzoStanding = api;
})(typeof window !== 'undefined' ? window : globalThis);
