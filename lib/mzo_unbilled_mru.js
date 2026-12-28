(function (root) {
  'use strict';

  // Portion (BILL OFF CD) -> 7-digit CCC / Office Code (from OFFICE CODE DEATILS.xlsx Sheet1)
  const PORTION_TO_CCC = {
    '0P': '6610000', '2F': '6611000',
    'CG': '6611101', 'IW': '6611102', 'HL': '6611103', 'AQ': '6611104', 'D3': '6611105',
    'GF': '6611106', 'F3': '6611107', '8T': '6611108', 'CY': '6611109',
    '2Z': '6612000',
    '6E': '6612101', 'FI': '6612102', 'E6': '6612103', '7G': '6612104', 'CA': '6612105',
    '9Q': '6612106', 'K4': '6612107',
    'QU': '6613000',
    '95': '6613101', '4E': '6613102', 'K8': '6613103', '5N': '6613104', 'DU': '6613105',
    '0U': '6620000', '2L': '6621000',
    'A3': '6621101', '9T': '6621102', 'AS': '6621103', 'EQ': '6621104', '6R': '6621105', 'HN': '6621106',
    'IL': '6622000',
    'A2': '6622101', '7T': '6622102', '7Y': '6622103', '98': '6622104', 'AZ': '6622105',
    '0X': '6630000', '1Y': '6631000',
    '5M': '6631101', 'GP': '6631102', 'BR': '6631103', '9V': '6631104', 'M5': '6631105',
    '43': '6632000',
    '73': '6632101', 'BU': '6632102', 'H8': '6632103', '8Z': '6632104'
  };

  const MRU_CLASS_MAP = {
    D: 'Domestic',
    C: 'Commercial',
    I: 'Industrial',
    A: 'Agriculture',
    E: 'BPL / RE',
    K: 'BPL / RE',
    H: 'Public / Street Light',
    W: 'Water Works',
    B: 'Bulk / Govt',
    S: 'Short Term'
  };

  const CSV_HEADERS = [
    'CCC_CODE', 'PORTION', 'MRU', 'CYCLE', 'CLASS',
    'REPORT_DATE', 'MR_SCHEDULE',
    'LIVE_CON', 'NEW_CON', 'BILLABLE_CON',
    'OPEN_ORDER', 'BILLABLE_ORDER', 'OUTSORTING', 'NON_BILLABLE',
    'BILLED_LIVE', 'BILLED_NEW', 'BILLED_TOTAL', 'INVOICE_GEN',
    'UNBILLED_TOTAL', 'BILLED_AMOUNT', 'CONSUMPTION',
    'DD_COUNT', 'DU_COUNT', 'PD_COUNT', 'BPL_RE'
  ];

  function toNum(raw) {
    const s = String(raw == null ? '' : raw).replace(/,/g, '').trim();
    if (!s) return 0;
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }

  function dotToIso(dotDate) {
    const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(dotDate || '').trim());
    return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
  }

  function detectCycle(mru) {
    const u = String(mru || '').trim().toUpperCase();
    if (u.endsWith('QPR')) return 'QPR';
    if (u.endsWith('MPR')) return 'MPR';
    return 'OTHER';
  }

  function detectClass(mru, bplRe) {
    const u = String(mru || '').trim().toUpperCase();
    if (u.length >= 3 && MRU_CLASS_MAP[u[2]]) return MRU_CLASS_MAP[u[2]];
    if (bplRe > 0) return 'BPL / RE';
    return 'Other';
  }

  function isSapOrderStatusTxt(text) {
    const head = String(text || '').slice(0, 2500);
    return /Summary Order\/Bill Status/i.test(head) && /\|Billing Portion\|/i.test(head);
  }

  function parseSapOrderStatusTxt(text, fileName) {
    const s = String(text || '').replace(/^\uFEFF/, '');
    const lines = s.split(/\r?\n/);

    let reportDate = '';
    let mrSchedule = '';
    let portion = '';
    let headerIdx = -1;

    for (let i = 0; i < Math.min(lines.length, 40); i++) {
      const ln = lines[i];
      if (!reportDate) {
        const m = /Report Execution Date:\s*(\d{2}\.\d{2}\.\d{4})/i.exec(ln);
        if (m) reportDate = m[1];
      }
      if (!mrSchedule) {
        const m = /Scheduled MR Date from\s*(\d{2}\.\d{2}\.\d{4})\s*to\s*(\d{2}\.\d{2}\.\d{4})/i.exec(ln);
        if (m) mrSchedule = `${m[1]} to ${m[2]}`;
      }
      if (!portion) {
        const m = /^\s*Portion:\s*([A-Z0-9]{2,4})\b/i.exec(ln);
        if (m) portion = m[1].toUpperCase();
      }
      if (headerIdx < 0 && /^\|Billing Portion\|/i.test(ln.trim())) {
        headerIdx = i;
        break;
      }
    }

    if (headerIdx < 0) {
      throw new Error((fileName || 'File') + ': Not a valid SAP Summary Order/Bill Status (.TXT) file.');
    }

    const rows = [];
    let rowsRead = 0;
    for (let i = headerIdx + 1; i < lines.length; i++) {
      const ln = lines[i].trim();
      if (!ln.startsWith('|') || ln.startsWith('|-') || /^\|Billing Portion\|/i.test(ln)) continue;
      const parts = ln.split('|').slice(1, -1).map((c) => c.trim());
      if (parts.length < 12) continue;
      const mru = parts[0].toUpperCase();
      if (!mru || /^(TOTAL|GRAND TOTAL|\*+)$/i.test(mru)) continue;

      rowsRead++;
      const rowPortion = portion || mru.slice(0, 2);
      const cccCode = PORTION_TO_CCC[rowPortion] || '';

      const liveCon = toNum(parts[1]);
      const newCon = toNum(parts[2]);
      const openOrder = toNum(parts[3]);
      const billableOrder = toNum(parts[4]);
      const billedLive = toNum(parts[5]);
      const billedNew = toNum(parts[6]);
      const invoiceGen = toNum(parts[7]);
      const outsorting = toNum(parts[8]);
      const nonBillable = toNum(parts[10]);
      const billedAmount = toNum(parts[11]);
      const ddCount = toNum(parts[16]);
      const duCount = toNum(parts[17]);
      const pdCount = toNum(parts[18]);
      const bplRe = toNum(parts[21]);
      const consumption = toNum(parts[22]);

      const billableCon = liveCon + newCon;
      const billedTotal = billedLive + billedNew;
      const unbilledTotal = openOrder + billableOrder + outsorting;

      // Skip completely empty/inactive DD-only MRUs with zero live, new, open, billed, outsorting
      if (billableCon === 0 && billedTotal === 0 && unbilledTotal === 0) continue;

      rows.push({
        CCC_CODE: cccCode,
        PORTION: rowPortion,
        MRU: mru,
        CYCLE: detectCycle(mru),
        CLASS: detectClass(mru, bplRe),
        REPORT_DATE: reportDate,
        MR_SCHEDULE: mrSchedule,
        LIVE_CON: liveCon,
        NEW_CON: newCon,
        BILLABLE_CON: billableCon,
        OPEN_ORDER: openOrder,
        BILLABLE_ORDER: billableOrder,
        OUTSORTING: outsorting,
        NON_BILLABLE: nonBillable,
        BILLED_LIVE: billedLive,
        BILLED_NEW: billedNew,
        BILLED_TOTAL: billedTotal,
        INVOICE_GEN: invoiceGen,
        UNBILLED_TOTAL: unbilledTotal,
        BILLED_AMOUNT: Math.round(billedAmount * 100) / 100,
        CONSUMPTION: Math.round(consumption * 100) / 100,
        DD_COUNT: ddCount,
        DU_COUNT: duCount,
        PD_COUNT: pdCount,
        BPL_RE: bplRe
      });
    }

    const resolvedPortion = portion || (rows[0] ? rows[0].PORTION : '');
    const resolvedCcc = PORTION_TO_CCC[resolvedPortion] || '';
    if (!resolvedCcc) {
      throw new Error((fileName || 'File') + `: Unrecognized Portion "${resolvedPortion || '?'}".`);
    }

    const uniqueRows = dedupeMruRows(rows);
    return {
      fileName: fileName || '',
      portion: resolvedPortion,
      cccCode: resolvedCcc,
      reportDate,
      reportDateIso: dotToIso(reportDate),
      mrSchedule,
      rowsRead,
      rowsAccepted: uniqueRows.length,
      rows: uniqueRows
    };
  }

  function csvCell(v) {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function canonCcc(rawCcc, rawPortion, rawMru) {
    const c = String(rawCcc || '').replace(/^"|"$/g, '').trim().toUpperCase();
    if (/^\d{7}$/.test(c)) return c;
    if (c && PORTION_TO_CCC[c]) return PORTION_TO_CCC[c];
    const p = String(rawPortion || '').replace(/^"|"$/g, '').trim().toUpperCase();
    if (p && PORTION_TO_CCC[p]) return PORTION_TO_CCC[p];
    const m = String(rawMru || '').replace(/^"|"$/g, '').trim().toUpperCase();
    if (m.length >= 2 && PORTION_TO_CCC[m.slice(0, 2)]) return PORTION_TO_CCC[m.slice(0, 2)];
    return c;
  }

  function normalizeMruRow(row) {
    const src = row && typeof row === 'object' ? row : {};
    const out = {};
    for (let i = 0; i < CSV_HEADERS.length; i++) {
      const h = CSV_HEADERS[i];
      if (src[h] != null) out[h] = src[h];
    }
    const mru = String(src.MRU || '').trim().toUpperCase();
    const portion = String(src.PORTION || (mru ? mru.slice(0, 2) : '')).trim().toUpperCase();
    const ccc = canonCcc(src.CCC_CODE, portion, mru);
    out.CCC_CODE = ccc;
    out.PORTION = portion || String(src.PORTION || '').trim().toUpperCase();
    out.MRU = mru;
    return out;
  }

  function mruRowKey(row) {
    const n = normalizeMruRow(row);
    if (!n.CCC_CODE || !n.MRU) return '';
    return n.CCC_CODE + '\t' + n.MRU;
  }

  // Last row wins for the same canonical CCC + MRU. Drops blank keys.
  function dedupeMruRows(rows) {
    const map = new Map();
    const list = Array.isArray(rows) ? rows : [];
    for (let i = 0; i < list.length; i++) {
      const row = normalizeMruRow(list[i]);
      const key = mruRowKey(row);
      if (!key) continue;
      map.set(key, row);
    }
    return Array.from(map.values());
  }

  function rowsToCsv(rows) {
    const clean = dedupeMruRows(rows);
    const out = [CSV_HEADERS.join(',')];
    for (let i = 0; i < clean.length; i++) {
      const r = clean[i];
      out.push(CSV_HEADERS.map((h) => csvCell(r[h])).join(','));
    }
    return out.join('\n') + '\n';
  }

  const api = {
    PORTION_TO_CCC,
    MRU_CLASS_MAP,
    CSV_HEADERS,
    dotToIso,
    canonCcc,
    normalizeMruRow,
    mruRowKey,
    dedupeMruRows,
    isSapOrderStatusTxt,
    parseSapOrderStatusTxt,
    rowsToCsv
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MzoUnbilledMru = api;
})(typeof window !== 'undefined' ? window : this);
