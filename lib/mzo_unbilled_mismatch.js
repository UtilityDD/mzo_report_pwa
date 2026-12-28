/* Compare Billing Progress MRU totals with Unbilled Detail summary totals. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./mzo_unbilled_mru.js'));
  } else {
    root.MzoUnbilledMismatch = factory(root.MzoUnbilledMru || null);
  }
})(typeof window !== 'undefined' ? window : globalThis, function (MruLib) {
  'use strict';

  var HIGH_VAR_PCT = 5;

  function toNum(raw) {
    var n = Number(String(raw == null ? '' : raw).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  }

  function parseCsv(text) {
    var lines = String(text || '').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    if (lines.length < 2) return [];
    var parseLine = function (ln) {
      if (ln.indexOf('"') === -1) return ln.split(',');
      var out = [];
      var cur = '';
      var q = false;
      for (var i = 0; i < ln.length; i++) {
        var c = ln[i];
        if (c === '"') {
          if (q && ln[i + 1] === '"') { cur += '"'; i++; }
          else q = !q;
        } else if (c === ',' && !q) {
          out.push(cur);
          cur = '';
        } else cur += c;
      }
      out.push(cur);
      return out;
    };
    var hdr = parseLine(lines[0]).map(function (h) { return h.trim().replace(/^\uFEFF/, ''); });
    var rows = [];
    for (var i = 1; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      var cols = parseLine(lines[i]);
      var obj = {};
      for (var k = 0; k < hdr.length; k++) obj[hdr[k]] = cols[k] != null ? String(cols[k]).trim() : '';
      rows.push(obj);
    }
    return rows;
  }

  function canonCcc(row) {
    var src = row || {};
    if (MruLib && typeof MruLib.canonCcc === 'function') {
      return MruLib.canonCcc(src.CCC_CODE, src.PORTION, src.MRU);
    }
    var c = String(src.CCC_CODE || '').trim().toUpperCase();
    if (/^\d{7}$/.test(c)) return c;
    return c;
  }

  function dateIso(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (MruLib && typeof MruLib.dotToIso === 'function') {
      var iso = MruLib.dotToIso(s);
      if (iso) return iso;
    }
    var m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
    if (m) return m[3] + '-' + m[2] + '-' + m[1];
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    return '';
  }

  function latestIso(dates) {
    var best = '';
    (dates || []).forEach(function (d) {
      var iso = dateIso(d);
      if (iso && iso > best) best = iso;
    });
    return best;
  }

  function isoToDot(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return m ? (m[3] + '.' + m[2] + '.' + m[1]) : (iso || '');
  }

  function summarizeDates(dates) {
    var uniq = [];
    (dates || []).forEach(function (d) {
      var s = String(d || '').trim();
      if (s && uniq.indexOf(s) === -1) uniq.push(s);
    });
    if (!uniq.length) return '—';
    uniq.sort(function (a, b) { return dateIso(a).localeCompare(dateIso(b)); });
    if (uniq.length === 1) return uniq[0];
    return uniq[0].slice(0, 5) + '–' + uniq[uniq.length - 1];
  }

  function emptySide() {
    return {
      present: false,
      unbilled: 0,
      billable: 0,
      billed: 0,
      mprUnbilled: 0,
      qprUnbilled: 0,
      mprRows: 0,
      qprRows: 0,
      otherRows: 0,
      dates: [],
      dateIso: '',
      dateText: '—'
    };
  }

  function addDate(side, raw) {
    var s = String(raw || '').trim();
    if (s && side.dates.indexOf(s) === -1) side.dates.push(s);
  }

  function finishSide(side) {
    side.dateIso = latestIso(side.dates);
    side.dateText = summarizeDates(side.dates);
    return side;
  }

  function cycleOf(row) {
    var c = String((row && row.CYCLE) || '').trim().toUpperCase();
    if (c === 'MPR' || c === 'QPR') return c;
    var mru = String((row && row.MRU) || '').trim().toUpperCase();
    if (mru.endsWith('QPR')) return 'QPR';
    if (mru.endsWith('MPR')) return 'MPR';
    return 'OTHER';
  }

  function aggregateProgress(rows) {
    var list = Array.isArray(rows) ? rows : [];
    if (MruLib && typeof MruLib.dedupeMruRows === 'function') list = MruLib.dedupeMruRows(list);
    var map = {};
    list.forEach(function (r) {
      var code = canonCcc(r);
      if (!code) return;
      if (!map[code]) map[code] = emptySide();
      var g = map[code];
      g.present = true;
      g.unbilled += toNum(r.UNBILLED_TOTAL);
      g.billable += toNum(r.BILLABLE_CON);
      g.billed += toNum(r.BILLED_TOTAL);
      var cyc = cycleOf(r);
      if (cyc === 'MPR') { g.mprRows++; g.mprUnbilled += toNum(r.UNBILLED_TOTAL); }
      else if (cyc === 'QPR') { g.qprRows++; g.qprUnbilled += toNum(r.UNBILLED_TOTAL); }
      else g.otherRows++;
      addDate(g, r.REPORT_DATE);
    });
    Object.keys(map).forEach(function (k) { finishSide(map[k]); });
    return map;
  }

  function aggregateDetail(rows) {
    var map = {};
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      var code = canonCcc(r);
      if (!code) return;
      if (!map[code]) map[code] = emptySide();
      var g = map[code];
      g.present = true;
      var u = toNum(r.UNBILLED);
      g.unbilled += u;
      var cyc = cycleOf(r);
      if (cyc === 'MPR') { g.mprRows++; g.mprUnbilled += u; }
      else if (cyc === 'QPR') { g.qprRows++; g.qprUnbilled += u; }
      else g.otherRows++;
      addDate(g, r.REPORT_DATE);
    });
    Object.keys(map).forEach(function (k) { finishSide(map[k]); });
    return map;
  }

  function variancePct(progressUnbilled, detailUnbilled, progressPresent, detailPresent) {
    if (!progressPresent || !detailPresent) return null;
    var p = Number(progressUnbilled) || 0;
    var d = Number(detailUnbilled) || 0;
    if (p === 0) return d === 0 ? 0 : null;
    return ((d - p) / p) * 100;
  }

  function collectDates(sideMap) {
    var dates = [];
    Object.keys(sideMap || {}).forEach(function (k) {
      (sideMap[k].dates || []).forEach(function (d) {
        if (dates.indexOf(d) === -1) dates.push(d);
      });
    });
    return dates;
  }

  function classifyCcc(progress, detail, progressLatestIso, detailLatestIso) {
    var p = progress || emptySide();
    var d = detail || emptySide();
    var flags = {
      missingProgress: !p.present,
      missingDetail: !d.present,
      staleProgress: !!(p.present && progressLatestIso && p.dateIso && p.dateIso < progressLatestIso),
      staleDetail: !!(d.present && detailLatestIso && d.dateIso && d.dateIso < detailLatestIso),
      dateGap: !!(p.present && d.present && p.dateIso && d.dateIso && p.dateIso !== d.dateIso),
      missingPMpr: !!(p.present && p.mprRows === 0),
      missingPQpr: !!(p.present && p.qprRows === 0),
      missingDMpr: !!(d.present && d.mprRows === 0),
      missingDQpr: !!(d.present && d.qprRows === 0)
    };
    flags.missingUpdate = flags.missingProgress || flags.missingDetail || flags.staleProgress || flags.staleDetail || flags.dateGap;
    flags.missingGroup = flags.missingPMpr || flags.missingPQpr || flags.missingDMpr || flags.missingDQpr;
    var pct = variancePct(p.unbilled, d.unbilled, p.present, d.present);
    var variance = (d.present ? d.unbilled : 0) - (p.present ? p.unbilled : 0);
    flags.highVariance = !!(p.present && d.present && (
      (pct == null && (p.unbilled !== 0 || d.unbilled !== 0)) ||
      (pct != null && Math.abs(pct) >= HIGH_VAR_PCT)
    ));
    flags.moderateVariance = !!(p.present && d.present && !flags.highVariance && variance !== 0);
    flags.matched = !!(p.present && d.present && !flags.missingUpdate && !flags.missingGroup && variance === 0);
    var status = 'matched';
    var tone = 'ok';
    if (flags.missingUpdate || flags.missingGroup || flags.highVariance) {
      tone = 'bad';
      if (flags.missingProgress || flags.missingDetail) status = 'missing';
      else if (flags.staleProgress || flags.staleDetail || flags.dateGap) status = 'stale';
      else if (flags.missingGroup) status = 'group';
      else status = 'high';
    } else if (flags.moderateVariance) {
      tone = 'warn';
      status = 'moderate';
    }
    return {
      flags: flags,
      variance: variance,
      variancePct: pct,
      status: status,
      tone: tone
    };
  }

  function buildComparison(progressRows, detailRows) {
    var progress = aggregateProgress(progressRows);
    var detail = aggregateDetail(detailRows);
    var progressDates = collectDates(progress);
    var detailDates = collectDates(detail);
    var progressLatestIso = latestIso(progressDates);
    var detailLatestIso = latestIso(detailDates);
    var codes = {};
    Object.keys(progress).forEach(function (c) { codes[c] = true; });
    Object.keys(detail).forEach(function (c) { codes[c] = true; });
    var cccs = Object.keys(codes).sort().map(function (code) {
      var p = progress[code] || emptySide();
      var d = detail[code] || emptySide();
      var cls = classifyCcc(p, d, progressLatestIso, detailLatestIso);
      return {
        cccCode: code,
        progress: p,
        detail: d,
        variance: cls.variance,
        variancePct: cls.variancePct,
        flags: cls.flags,
        status: cls.status,
        tone: cls.tone
      };
    });
    return {
      cccs: cccs,
      progressDates: progressDates,
      detailDates: detailDates,
      progressDateText: summarizeDates(progressDates),
      detailDateText: summarizeDates(detailDates),
      progressLatestIso: progressLatestIso,
      detailLatestIso: detailLatestIso,
      datasetDateGap: !!(progressLatestIso && detailLatestIso && progressLatestIso !== detailLatestIso)
        || (progressDates.length > 1)
        || (detailDates.length > 1)
        || summarizeDates(progressDates) !== summarizeDates(detailDates)
    };
  }

  function rollup(cccRows, keyFn, labelFn) {
    var map = {};
    (cccRows || []).forEach(function (row) {
      var key = keyFn(row);
      if (!map[key]) {
        map[key] = {
          key: key,
          label: labelFn ? labelFn(row) : key,
          cccCount: 0,
          missingUpdate: 0,
          missingGroup: 0,
          highVariance: 0,
          matched: 0,
          progressUnbilled: 0,
          detailUnbilled: 0,
          progressBillable: 0,
          progressBilled: 0,
          progressMpr: 0,
          progressQpr: 0,
          detailMpr: 0,
          detailQpr: 0,
          progressDates: [],
          detailDates: [],
          dateGap: false,
          staleProgress: false,
          staleDetail: false,
          variance: 0,
          tone: 'ok',
          status: 'matched'
        };
      }
      var g = map[key];
      g.cccCount++;
      if (row.flags.missingUpdate) g.missingUpdate++;
      if (row.flags.missingGroup) g.missingGroup++;
      if (row.flags.highVariance) g.highVariance++;
      if (row.flags.matched) g.matched++;
      if (row.flags.dateGap) g.dateGap = true;
      if (row.flags.staleProgress) g.staleProgress = true;
      if (row.flags.staleDetail) g.staleDetail = true;
      if (row.progress.present) {
        g.progressUnbilled += row.progress.unbilled;
        g.progressBillable += row.progress.billable;
        g.progressBilled += row.progress.billed;
        g.progressMpr += row.progress.mprUnbilled;
        g.progressQpr += row.progress.qprUnbilled;
        (row.progress.dates || []).forEach(function (d) {
          if (d && g.progressDates.indexOf(d) === -1) g.progressDates.push(d);
        });
      }
      if (row.detail.present) {
        g.detailUnbilled += row.detail.unbilled;
        g.detailMpr += row.detail.mprUnbilled;
        g.detailQpr += row.detail.qprUnbilled;
        (row.detail.dates || []).forEach(function (d) {
          if (d && g.detailDates.indexOf(d) === -1) g.detailDates.push(d);
        });
      }
      g.variance += row.variance;
      if (row.tone === 'bad') g.tone = 'bad';
      else if (row.tone === 'warn' && g.tone !== 'bad') g.tone = 'warn';
    });
    return Object.keys(map).map(function (k) {
      var g = map[k];
      g.variancePct = variancePct(g.progressUnbilled, g.detailUnbilled, true, true);
      g.progressDateIso = latestIso(g.progressDates);
      g.detailDateIso = latestIso(g.detailDates);
      g.progressDateText = summarizeDates(g.progressDates);
      g.detailDateText = summarizeDates(g.detailDates);
      if (g.progressDateIso && g.detailDateIso && g.progressDateIso !== g.detailDateIso) g.dateGap = true;
      if (g.progressDateText !== '—' && g.detailDateText !== '—' && g.progressDateText !== g.detailDateText) g.dateGap = true;
      if (g.tone === 'bad') {
        g.status = g.missingUpdate ? 'stale' : (g.missingGroup ? 'group' : 'high');
      } else if (g.tone === 'warn') g.status = 'moderate';
      else g.status = 'matched';
      return g;
    });
  }

  function zoneTotals(cccRows) {
    var rows = rollup(cccRows || [], function () { return 'zone'; }, function () { return 'Zone'; });
    return rows[0] || {
      key: 'zone', label: 'Zone', cccCount: 0, missingUpdate: 0, missingGroup: 0,
      highVariance: 0, matched: 0, progressUnbilled: 0, detailUnbilled: 0,
      progressBillable: 0, progressBilled: 0, progressMpr: 0, progressQpr: 0,
      detailMpr: 0, detailQpr: 0, progressDates: [], detailDates: [],
      progressDateIso: '', detailDateIso: '', progressDateText: '—', detailDateText: '—',
      dateGap: false, staleProgress: false, staleDetail: false,
      variance: 0, variancePct: 0, tone: 'ok', status: 'matched'
    };
  }

  function matchesChip(row, chip) {
    if (!chip || chip === 'all') return true;
    if (chip === 'missing') return !!row.flags.missingUpdate;
    if (chip === 'group') return !!row.flags.missingGroup;
    if (chip === 'high') return !!row.flags.highVariance;
    if (chip === 'matched') return !!row.flags.matched;
    return true;
  }

  return {
    HIGH_VAR_PCT: HIGH_VAR_PCT,
    parseCsv: parseCsv,
    dateIso: dateIso,
    isoToDot: isoToDot,
    summarizeDates: summarizeDates,
    aggregateProgress: aggregateProgress,
    aggregateDetail: aggregateDetail,
    variancePct: variancePct,
    classifyCcc: classifyCcc,
    buildComparison: buildComparison,
    rollup: rollup,
    zoneTotals: zoneTotals,
    matchesChip: matchesChip
  };
});
