/* Docket KPI Summary Aggregator (browser + Node)
 * Reduces raw docket CSV/TSV exports (e.g. 1.28M rows / 112 MB) into a tiny
 * FY x Month x CCC x Category x Problem Type summary CSV with ZERO consumer data.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MzoDocketKpi = factory();
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var OUT_HEADERS = [
    'FY', 'MONTH', 'CCC_CODE', 'CATEGORY', 'PROB_TYPE',
    'TOTAL', 'CLOSED', 'REJECTED', 'OPEN', 'EXCLUDED',
    'SUM_MINS', 'W4H', 'W8H', 'W24H', 'GT24H'
  ];

  var MONTHS = {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12
  };

  function detectDelimiter(headerLine) {
    var s = String(headerLine || '');
    var tabs = (s.match(/\t/g) || []).length;
    var commas = (s.match(/,/g) || []).length;
    return tabs > commas ? '\t' : ',';
  }

  function splitLine(line, delim) {
    if (delim === '\t') return String(line || '').split('\t');
    var out = [], cur = '', q = false;
    var s = String(line || '');
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (q) {
        if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }

  // Parses "01-APR-2024 00:01:35", "01/04/2024 00:01", or ISO dates -> UTC ms + month/year
  function parseDocketDate(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    var m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
    if (m) {
      var mo = MONTHS[m[2].toUpperCase()];
      if (!mo) return null;
      var yr = Number(m[3]);
      var ms = Date.UTC(yr, mo - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
      return { ms: ms, month: mo, year: yr };
    }
    m = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
    if (m) {
      var mo2 = Number(m[2]), yr2 = Number(m[3]);
      if (mo2 < 1 || mo2 > 12) return null;
      var ms2 = Date.UTC(yr2, mo2 - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
      return { ms: ms2, month: mo2, year: yr2 };
    }
    var d = new Date(s);
    if (!isNaN(d.getTime())) {
      return { ms: d.getTime(), month: d.getUTCMonth() + 1, year: d.getUTCFullYear() };
    }
    return null;
  }

  function fyFromDate(dt) {
    if (!dt) return '';
    var start = dt.month >= 4 ? dt.year : dt.year - 1;
    return String(start).slice(-2) + '-' + String(start + 1).slice(-2);
  }

  // Locked business rule:
  // - All DESCRIPTION = 'B' are Technical
  // - 'Meter defective and No Power' (even though marked 'A' in source) is Technical
  // - Remaining DESCRIPTION = 'A' are Non-Technical
  function classifyCategory(probType, description) {
    var p = String(probType || '').trim().toUpperCase();
    var d = String(description || '').trim().toUpperCase();
    if (d === 'B') return 'TECH';
    if (p.indexOf('METER DEFECTIVE') !== -1 && p.indexOf('NO POWER') !== -1) return 'TECH';
    if (d === 'A') return 'NON_TECH';
    return 'TECH';
  }

  function isClosedStatus(status) {
    var s = String(status || '').trim().toUpperCase();
    return s === 'COMPLETE' || s === 'AUTO HARD CLOSED';
  }

  function createAggregator() {
    var map = new Map();
    var meta = { totalRows: 0, skippedRows: 0, negativeDuration: 0, missingClose: 0, minFy: '', maxFy: '' };

    function indexColumns(headers) {
      var col = {};
      headers.forEach(function (h, i) {
        col[String(h || '').replace(/^\uFEFF/, '').trim().toLowerCase()] = i;
      });
      var pick = function (names) {
        for (var k = 0; k < names.length; k++) {
          if (col[names[k]] != null) return col[names[k]];
        }
        return -1;
      };
      return {
        ccc: pick(['ccc_code', 'ccc code', 'office_code']),
        prob: pick(['prob_type', 'problem_type', 'problem type', 'prob type']),
        desc: pick(['description', 'desc', 'category']),
        crn: pick(['doc_crn_dt', 'creation_date', 'created_on']),
        status: pick(['docket_status', 'status']),
        close: pick(['doc_close_dt', 'close_date', 'closed_on'])
      };
    }

    function addRow(vals, idx) {
      meta.totalRows++;
      var ccc = idx.ccc >= 0 ? String(vals[idx.ccc] || '').trim().replace(/\.0+$/, '') : '';
      var crn = idx.crn >= 0 ? parseDocketDate(vals[idx.crn]) : null;
      if (!ccc || !crn) { meta.skippedRows++; return; }

      var fy = fyFromDate(crn);
      var prob = idx.prob >= 0 ? String(vals[idx.prob] || '').trim() : 'Unknown';
      if (!prob) prob = 'Unknown';
      var desc = idx.desc >= 0 ? String(vals[idx.desc] || '').trim() : '';
      var cat = classifyCategory(prob, desc);
      var status = idx.status >= 0 ? String(vals[idx.status] || '').trim() : '';
      var upStatus = status.toUpperCase();

      var key = fy + '|' + crn.month + '|' + ccc + '|' + cat + '|' + prob;
      var rec = map.get(key);
      if (!rec) {
        rec = {
          FY: fy, MONTH: crn.month, CCC_CODE: ccc, CATEGORY: cat, PROB_TYPE: prob,
          TOTAL: 0, CLOSED: 0, REJECTED: 0, OPEN: 0, EXCLUDED: 0,
          SUM_MINS: 0, W4H: 0, W8H: 0, W24H: 0, GT24H: 0
        };
        map.set(key, rec);
      }

      rec.TOTAL++;
      if (upStatus === 'REJECTED') {
        rec.REJECTED++;
        return;
      }
      if (upStatus === 'OPEN' || upStatus === 'RE-OPEN') {
        rec.OPEN++;
        return;
      }
      if (!isClosedStatus(status)) {
        rec.EXCLUDED++;
        return;
      }

      var cls = idx.close >= 0 ? parseDocketDate(vals[idx.close]) : null;
      if (!cls) {
        meta.missingClose++;
        rec.EXCLUDED++;
        return;
      }
      var mins = (cls.ms - crn.ms) / 60000;
      if (!isFinite(mins) || mins < 0) {
        meta.negativeDuration++;
        rec.EXCLUDED++;
        return;
      }

      rec.CLOSED++;
      rec.SUM_MINS += mins;
      if (mins <= 240) rec.W4H++;
      else if (mins <= 480) rec.W8H++;
      else if (mins <= 1440) rec.W24H++;
      else rec.GT24H++;
    }

    function finalize() {
      var rows = Array.from(map.values()).map(function (r) {
        return Object.assign({}, r, { SUM_MINS: Math.round(r.SUM_MINS) });
      });
      rows.sort(function (a, b) {
        if (a.FY !== b.FY) return a.FY.localeCompare(b.FY);
        var am = a.MONTH >= 4 ? a.MONTH - 4 : a.MONTH + 8;
        var bm = b.MONTH >= 4 ? b.MONTH - 4 : b.MONTH + 8;
        if (am !== bm) return am - bm;
        if (a.CCC_CODE !== b.CCC_CODE) return a.CCC_CODE.localeCompare(b.CCC_CODE);
        return a.PROB_TYPE.localeCompare(b.PROB_TYPE);
      });
      var fys = Array.from(new Set(rows.map(function (r) { return r.FY; }))).sort();
      meta.minFy = fys[0] || '';
      meta.maxFy = fys[fys.length - 1] || '';
      return { rows: rows, fys: fys, meta: meta };
    }

    return { indexColumns: indexColumns, addRow: addRow, finalize: finalize };
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildCsv(rows) {
    var lines = [OUT_HEADERS.join(',')];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      lines.push(OUT_HEADERS.map(function (h) { return csvCell(r[h]); }).join(','));
    }
    return lines.join('\n') + '\n';
  }

  function formatDuration(mins) {
    if (!isFinite(mins) || mins < 0) return '—';
    var total = Math.round(mins);
    var d = Math.floor(total / 1440);
    var h = Math.floor((total % 1440) / 60);
    var m = total % 60;
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + m + 'm';
    return m + 'm';
  }

  return {
    OUT_HEADERS: OUT_HEADERS,
    detectDelimiter: detectDelimiter,
    splitLine: splitLine,
    parseDocketDate: parseDocketDate,
    fyFromDate: fyFromDate,
    classifyCategory: classifyCategory,
    isClosedStatus: isClosedStatus,
    createAggregator: createAggregator,
    buildCsv: buildCsv,
    formatDuration: formatDuration
  };
});
