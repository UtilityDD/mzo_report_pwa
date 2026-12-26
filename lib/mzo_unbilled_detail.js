/* SAP "Report - Detailed Order/Bill Status" (WP*.TXT) parser & selective consumer aggregator */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./mzo_unbilled_mru.js'));
  } else {
    root.MzoUnbilledDetail = factory(root.MzoUnbilledMru || null);
  }
})(typeof window !== 'undefined' ? window : globalThis, function (MruLib) {
  'use strict';

  var SUMMARY_HEADERS = [
    'CCC_CODE', 'PORTION', 'MRU', 'CYCLE', 'CLASS',
    'UNBILLED', 'MR_OPEN', 'MR_BILLABLE', 'OUTSORT', 'SBM_UPLOAD',
    'REPORT_DATE', 'MR_SCHEDULE'
  ];

  var CONSUMER_HEADERS = [
    'CCC_CODE', 'MRU', 'CYCLE', 'CLASS', 'CA_NO', 'INST_NO',
    'NAME', 'METER_NO', 'MR_STATUS', 'PLANNED_MR_DATE',
    'OUTSORT', 'SBM_UPLOAD', 'MR_NOTE', 'REPORT_DATE'
  ];

  var CONSUMER_LIMIT_THRESHOLD = 1000;

  function isIndustrialClass(cls) {
    return /\b(IND|INDUSTRIAL)\b/i.test(String(cls || ''));
  }

  function isDetailedOrderBillStatus(text) {
    var head = String(text || '').slice(0, 6000);
    return /Detailed Order\/Bill Status/i.test(head) ||
      (/\|\s*Portion\s*\|/i.test(head) && /Tariff Type/i.test(head) && /Contract Account Num/i.test(head));
  }

  function parseFileText(text, fileName) {
    var lines = String(text || '').split(/\r?\n/);
    var reportDate = '';
    var mrSchedule = '';
    var billOffice = '';
    var headerIdx = -1;
    var colIdx = {};

    for (var i = 0; i < Math.min(60, lines.length); i++) {
      var ln = lines[i];
      if (!reportDate) {
        var dm = ln.match(/Report Execution Date\s*:\s*(\d{2}\.\d{2}\.\d{4})/i);
        if (dm) reportDate = dm[1];
      }
      if (!mrSchedule) {
        var sm = ln.match(/Scheduled MR Date\s+from\s+([\d.]+)\s+to\s+([\d.]+)/i);
        if (sm) mrSchedule = sm[1] + ' to ' + sm[2];
      }
      if (!billOffice) {
        var bm = ln.match(/Bill Office Code\s*:\s*([A-Z0-9]{2,4})/i);
        if (bm) billOffice = bm[1].trim().toUpperCase();
      }
      if (ln.indexOf('|') !== -1 && /Tariff Type/i.test(ln) && /Contract Account/i.test(ln)) {
        headerIdx = i;
        var parts = ln.split('|').map(function (x) { return x.trim().toLowerCase(); });
        parts.forEach(function (h, idx) {
          if (h && colIdx[h] == null) colIdx[h] = idx;
        });
        break;
      }
    }

    if (headerIdx === -1) {
      throw new Error((fileName || 'File') + ': missing Detailed Order/Bill Status header row.');
    }

    var iPortion = colIdx['portion'];
    var iTariff = colIdx['tariff type'];
    var iCa = colIdx['contract account num'];
    var iInst = colIdx['installation number'];
    var iName = colIdx['name'];
    var iMeter = colIdx['meter number'];
    var iMrStat = colIdx['meter reading status'];
    var iBillDoc = colIdx['billing doc no.'];
    var iInvNo = colIdx['invoice no.'];
    var iPlanDt = colIdx['planned mr date'];
    var iOutsort = colIdx['outsorting status'];
    var iSbm = colIdx['sbm upload'];
    var iNote = colIdx['mr note'];

    var consumers = [];
    var rowsRead = 0;
    var billedSkipped = 0;

    for (var r = headerIdx + 1; r < lines.length; r++) {
      var line = lines[r];
      if (!line || line.charAt(0) !== '|' || line.charAt(1) === '-') continue;
      var c = line.split('|');
      if (c.length < 10) continue;
      var mru = (c[iPortion] || '').trim().toUpperCase();
      var caNo = (c[iCa] || '').trim();
      if (!mru || !caNo || !/^\d+$/.test(caNo)) continue;
      rowsRead++;

      var billDoc = (c[iBillDoc] || '').trim();
      var invNo = (c[iInvNo] || '').trim();
      if (billDoc || invNo) { billedSkipped++; continue; }

      var mruRef = MruLib || (typeof window !== 'undefined' && window.MzoUnbilledMru) || null;
      var portion = (mru.length >= 2 ? mru.slice(0, 2) : '') || billOffice;
      if (billOffice && (!mruRef || !(mruRef.PORTION_TO_CCC && mruRef.PORTION_TO_CCC[portion]))) {
        portion = billOffice;
      }
      var cccCode = (mruRef && mruRef.PORTION_TO_CCC && mruRef.PORTION_TO_CCC[portion]) || '';
      if (!cccCode && billOffice && mruRef && mruRef.PORTION_TO_CCC && mruRef.PORTION_TO_CCC[billOffice]) {
        portion = billOffice;
        cccCode = mruRef.PORTION_TO_CCC[billOffice];
      }
      if (!cccCode) {
        cccCode = portion;
      }
      var cycle = /QPR$/i.test(mru) ? 'QPR' : (/MPR$/i.test(mru) ? 'MPR' : 'OTHER');
      var cls = (c[iTariff] || '').trim().toUpperCase() || 'OTHER';
      var mrStatus = (c[iMrStat] || '').trim();
      var outsort = (c[iOutsort] || '').trim();
      var sbm = (c[iSbm] || '').trim();

      consumers.push({
        CCC_CODE: cccCode || portion,
        PORTION: portion,
        MRU: mru,
        CYCLE: cycle,
        CLASS: cls,
        CA_NO: caNo,
        INST_NO: (c[iInst] || '').trim(),
        NAME: (c[iName] || '').trim().replace(/\s+/g, ' '),
        METER_NO: (c[iMeter] || '').trim(),
        MR_STATUS: mrStatus,
        PLANNED_MR_DATE: (c[iPlanDt] || '').trim(),
        OUTSORT: outsort,
        SBM_UPLOAD: sbm,
        MR_NOTE: (c[iNote] || '').trim(),
        REPORT_DATE: reportDate,
        MR_SCHEDULE: mrSchedule
      });
    }

    return {
      fileName: fileName || '',
      billOffice: billOffice,
      reportDate: reportDate,
      mrSchedule: mrSchedule,
      rowsRead: rowsRead,
      billedSkipped: billedSkipped,
      unbilledCount: consumers.length,
      consumers: consumers
    };
  }

  function mergeAndAggregate(fileResults) {
    var byCccCa = new Map();
    var latestDate = '';
    var mrSchedule = '';
    var totalRead = 0;
    var totalBilledSkipped = 0;

    (fileResults || []).forEach(function (res) {
      totalRead += res.rowsRead || 0;
      totalBilledSkipped += res.billedSkipped || 0;
      if (res.reportDate) latestDate = res.reportDate;
      if (res.mrSchedule && !mrSchedule) mrSchedule = res.mrSchedule;
      (res.consumers || []).forEach(function (c) {
        if (!byCccCa.has(c.CCC_CODE)) byCccCa.set(c.CCC_CODE, new Map());
        byCccCa.get(c.CCC_CODE).set(c.CA_NO, c);
      });
    });

    var summaryRows = [];
    var consumerRows = [];
    var cccStats = [];

    byCccCa.forEach(function (caMap, cccCode) {
      var list = Array.from(caMap.values());
      var totalUnbilled = list.length;
      var keepAllConsumers = totalUnbilled < CONSUMER_LIMIT_THRESHOLD;
      var keptConsumers = 0;
      var sumMap = new Map();

      list.forEach(function (c) {
        var sk = c.MRU + '|' + c.CYCLE + '|' + c.CLASS;
        if (!sumMap.has(sk)) {
          sumMap.set(sk, {
            CCC_CODE: cccCode,
            PORTION: c.PORTION,
            MRU: c.MRU,
            CYCLE: c.CYCLE,
            CLASS: c.CLASS,
            UNBILLED: 0,
            MR_OPEN: 0,
            MR_BILLABLE: 0,
            OUTSORT: 0,
            SBM_UPLOAD: 0,
            REPORT_DATE: c.REPORT_DATE || latestDate,
            MR_SCHEDULE: c.MR_SCHEDULE || mrSchedule
          });
        }
        var g = sumMap.get(sk);
        g.UNBILLED++;
        if (c.MR_STATUS === '0' || c.MR_STATUS === '') g.MR_OPEN++;
        else if (c.MR_STATUS === '1') g.MR_BILLABLE++;
        if (c.OUTSORT) g.OUTSORT++;
        if (/^X$/i.test(c.SBM_UPLOAD)) g.SBM_UPLOAD++;

        if (keepAllConsumers || isIndustrialClass(c.CLASS)) {
          consumerRows.push(c);
          keptConsumers++;
        }
      });

      sumMap.forEach(function (g) { summaryRows.push(g); });
      cccStats.push({ cccCode: cccCode, totalUnbilled: totalUnbilled, keptConsumers: keptConsumers, fullConsumers: keepAllConsumers });
    });

    return {
      summaryRows: summaryRows,
      consumerRows: consumerRows,
      cccCodes: Array.from(byCccCa.keys()),
      cccStats: cccStats,
      totalRead: totalRead,
      totalBilledSkipped: totalBilledSkipped,
      totalUnbilled: summaryRows.reduce(function (s, r) { return s + r.UNBILLED; }, 0),
      reportDate: latestDate,
      mrSchedule: mrSchedule
    };
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildCsv(headers, rows) {
    var lines = [headers.join(',')];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      lines.push(headers.map(function (h) { return csvCell(r[h]); }).join(','));
    }
    return lines.join('\n');
  }

  return {
    SUMMARY_HEADERS: SUMMARY_HEADERS,
    CONSUMER_HEADERS: CONSUMER_HEADERS,
    CONSUMER_LIMIT_THRESHOLD: CONSUMER_LIMIT_THRESHOLD,
    isIndustrialClass: isIndustrialClass,
    isDetailedOrderBillStatus: isDetailedOrderBillStatus,
    parseFileText: parseFileText,
    mergeAndAggregate: mergeAndAggregate,
    buildSummaryCsv: function (rows) { return buildCsv(SUMMARY_HEADERS, rows); },
    buildConsumersCsv: function (rows) { return buildCsv(CONSUMER_HEADERS, rows); }
  };
});
