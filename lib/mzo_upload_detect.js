/**
 * MZO upload detection: identify which report a CSV / Excel file belongs to.
 *
 * Pure logic, no network and no publishing. Works in the browser (window.MzoUploadDetect)
 * and in Node (require), so it can be unit-tested with scripts/fixtures.
 *
 * To add a report: add an entry to SOURCES with its header groups and uploader page.
 * See AGENTS.md §4c for the upload handoff pattern.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MzoUploadDetect = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** "SCN Status" -> "SCN_STATUS", "Descr. of Storage Loc." -> "DESCR_OF_STORAGE_LOC". */
  function normalize(h) {
    return String(h == null ? '' : h)
      .replace(/^﻿/, '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  function oneOf(names) {
    const set = {};
    names.forEach(function (n) { set[normalize(n)] = true; });
    return function (h) { return !!set[h]; };
  }

  // NSC: mirrors HEADER_ALIASES in nsc/nsc_client_pipeline.js.
  // Stock: mirrors HEADER_ALIASES in stock/stock_client_pipeline.js.
  // Defective: mirrors FIELD_ALIASES / mapHeader in lib/defective_meter_pipeline.js.
  const SOURCES = [
    {
      key: 'docket', label: 'Docket Calls', shortLabel: 'Docket',
      reportPage: '/docket.html', metaUrl: '/api/docket/meta',
      csvFromHeaderRow: true, pickSheet: names => names[0],
      groups: 'Divn_code ccc_code ccc_name doc_no con_id PARTY_NAME Mob_No addr prob_type DESCRIPTION doc_crn_dt'
        .split(' ').map(name => ({ name, test: oneOf([name]) }))
    },
    {
      key: 'nsc',
      label: 'NSC (Pending New Service Connection)',
      shortLabel: 'NSC',
      page: '/nsc/upload.html',
      metaUrl: '/api/nsc/meta',
      reportPage: '/nsc.html',
      // The NSC uploader finds the header row itself and validates the file.
      allowHeaderRow: true,
      groups: [
        { name: 'APPL_NO', test: oneOf(['APPL_NO', 'APPL NO', 'APPLICATION_NO', 'APPLICATION NUMBER']) },
        { name: 'SCN STATUS or PROB TYPE', test: oneOf(['SCN_STATUS', 'SCN STATUS', 'STATUS', 'PROB_TYPE', 'PROB TYPE']) },
        { name: 'CREATION_DATE', test: oneOf(['CREATION_DATE', 'CREATION DATE']) },
        { name: 'CCC CODE or SUPP OFF', test: oneOf(['CCC_CODE', 'CCC CODE', 'SUPP_OFF', 'SUPP OFF', 'SUPPLY OFFICE', 'CCC', 'CCC NAME']) }
      ],
      // Same choice as pickSheetName() in nsc/nsc_client_pipeline.js.
      pickSheet: function (names) {
        const preferred = names.find(function (n) { return /malda\s*pnsc/i.test(n); });
        if (preferred) return preferred;
        const details = names.find(function (n) { return /^details$/i.test(n); });
        if (details) return details;
        const dataLike = names.find(function (n) { return !/^sheet\d+$/i.test(n) && !/summary/i.test(n); });
        return dataLike || names[0];
      }
    },
    {
      key: 'stock',
      label: 'Stock of Major Materials',
      shortLabel: 'Stock',
      page: '/stock/upload.html',
      metaUrl: '/api/stock/meta',
      reportPage: '/stock/index.html',
      groups: [
        { name: 'Plant', test: oneOf(['Plant']) },
        { name: 'Material', test: oneOf(['Material']) },
        { name: 'Material Description', test: oneOf(['Material Description']) },
        { name: 'Storage Location', test: oneOf(['Storage Location']) },
        { name: 'Unrestricted', test: oneOf(['Unrestricted']) }
      ],
      // Same choice as pickDataSheetName() in stock/stock_client_pipeline.js.
      pickSheet: function (names) {
        const sheet1 = names.find(function (n) { return /^sheet\s*1$/i.test(String(n).trim()); });
        if (sheet1) return sheet1;
        const prefer = names.find(function (n) { return /stock|sap|dump/i.test(n); });
        return prefer || names[0];
      }
    },
    {
      key: 'defective',
      label: 'Defective Meter',
      shortLabel: 'Defective Meter',
      page: '/consumer/defective_meter.html',
      metaUrl: '/api/defective/meta',
      reportPage: '/consumer/defective_meter.html',
      // The defective uploader takes CSV only; the Upload Center converts the
      // recognised sheet (from its header row down) to CSV, so any sheet / row works.
      csvFromHeaderRow: true,
      groups: [
        {
          name: 'METER_NO',
          test: function (h) {
            return oneOf(['METER_NO', 'MTR_NO', 'METER', 'METER_NUMBER', 'METERNO', 'METER_SL_NO',
              'METER_SL', 'SERIAL_NO', 'GERNR', 'METER_SERIAL'])(h) ||
              /^METER(_NO|_NUMBER|_SL|_SERIAL|NO)?$/.test(h);
          }
        },
        {
          name: 'FIRST_REPORTED_DEF_DT',
          test: function (h) {
            return oneOf(['FIRST_REPORTED_DEF_DT', 'FIRST_DEF_DT', 'DEF_DT', 'DEFECT_DT', 'DEFECT_DATE',
              'FIRST_REPORTED_DEFECT_DT', 'FRST_DEF_DT', 'DEFECTIVE_DT', 'DEFECTIVE_DATE',
              'FIRST_REPORTED', 'DATE_OF_DEFECT', 'DEF_DATE'])(h) ||
              ((/(DEFECT|FIRST_REP|FRST_DEF)/.test(h) && /(DT|DATE)/.test(h)) || /DATE_OF_DEFECT|^DEFECT$/.test(h));
          }
        },
        {
          name: 'CON_ID',
          test: function (h) {
            return oneOf(['CON_ID', 'CONS_ID', 'CONSUMER_ID', 'CONSUMER_NO', 'CONSUMER_NUMBER', 'CONSUMER_NUM',
              'CON_NO', 'CONNO', 'CONSUMER', 'CA', 'CA_NO', 'CA_NUMBER', 'BP', 'BP_NO', 'PARTNER',
              'CONTRACT_ACCOUNT', 'KUNNR', 'VKONT', 'BP_NUMBER'])(h) ||
              /CON(SUMER)?_?(ID|NO|NUM)|BP_NO|CA_NO|CONTRACT_ACC|VKONT|KUNNR/.test(h);
          }
        }
      ]
    },
    {
      key: 'cmo',
      label: 'CMO Grievances',
      shortLabel: 'CMO',
      page: '/cmo_upload.html',
      metaUrl: '/api/cmo/upload/meta',
      reportPage: '/cmo.html',
      allowHeaderRow: true,
      groups: [
        { name: 'S.No', test: oneOf(['S.No']) },
        { name: 'Applicant Name & Mobile Number', test: oneOf(['Applicant Name & Mobile Number']) },
        { name: 'Received Date & Time', test: oneOf(['Received Date & Time']) },
        { name: 'Grievance Category', test: oneOf(['Grievance Category']) },
        { name: 'Grievance Description', test: oneOf(['Grievance Description']) },
        { name: 'Last ATN Remarks', test: oneOf(['Last ATN Remarks']) }
      ],
      pickSheet: function (names) {
        return names.find(function (n) { return /^sheet\s*1$/i.test(String(n).trim()); }) || names[0];
      }
    },
    {
      key: 'pending_mc',
      label: 'Pending Master Card',
      shortLabel: 'Pending MC',
      page: '/pending_mc.html',
      metaUrl: '/api/pending-mc/meta',
      reportPage: '/pending_mc.html',
      csvFromHeaderRow: true,
      // A file with Meter Installation Date is Master Card, not NSC (which also has PROB TYPE).
      priority: 2,
      groups: [
        { name: 'APPL_NO', test: oneOf(['APPL_NO', 'APPL NO', 'APPLICATION_NO', 'APPLICATION NUMBER']) },
        { name: 'CON_ID', test: oneOf(['CON_ID', 'CON ID', 'CONSUMER_ID', 'CONSUMER ID']) },
        { name: 'Meter Installation Date', test: oneOf(['Meter Installation Date', 'METER_INSTALLATION_DATE', 'METER INSTALL DATE', 'MTR_INST_DT', 'INST_DATE', 'TASK_STATUS']) },
        { name: 'SUPP_OFF / CCC', test: oneOf(['SUBSTR(A.SUPP_OFF,-7,7)', 'SUPP_OFF', 'SUPPLY OFFICE', 'CCC_CODE', 'CCC']) }
      ],
      pickSheet: function (names) {
        const pref = names.find(function (n) { return /pending|master|mc|detail|data/i.test(n) && !/summary/i.test(n); });
        return pref || names[0];
      }
    },
    {
      key: 'capex',
      label: 'Advance to Vendor (CAPEX)',
      shortLabel: 'CAPEX',
      page: '/capex_all.html',
      metaUrl: '/api/capex/meta',
      reportPage: '/capex_all.html',
      allowHeaderRow: true,
      groups: [
        { name: 'Reporting Date', test: oneOf(['Reporting Date']) },
        { name: 'Plant', test: oneOf(['Plant']) },
        { name: 'Project ID', test: oneOf(['Project ID', 'PROJECT_ID']) },
        { name: 'Cost Centre', test: oneOf(['Cost Centre', 'COST_CENTRE', 'Cost Center']) },
        { name: 'Vendor', test: oneOf(['Vendor']) },
        { name: 'Material Code', test: oneOf(['Material Code']) },
        { name: 'Issued Date', test: oneOf(['Issued Date']) },
        { name: 'Net Balance Value', test: oneOf(['Net Balance Value']) },
        { name: 'Ageing in Days', test: oneOf(['Ageing in Days', 'AGING_IN_DAYS']) }
      ],
      pickSheet: function (names) { return names[0]; },
      countRows: function (XLSX, sheet, headerRowIndex) {
        const H = getCapexHelper();
        if (!H || typeof H.countRows !== 'function') return 0;
        const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: '', raw: false });
        return H.countRows(aoa, { headerRow: headerRowIndex });
      }
    },
    {
      key: 'unbilled',
      label: 'Billing Progress (SAP TXT)',
      shortLabel: 'Billing Progress',
      page: '/billing/unbilled.html',
      metaUrl: '/api/unbilled/meta',
      reportPage: '/billing/unbilled.html',
      csvFromHeaderRow: true,
      groups: [
        { name: 'CCC_CODE', test: oneOf(['CCC_CODE', 'CCC CODE']) },
        { name: 'UNBILLED_COUNT', test: oneOf(['UNBILLED_COUNT', 'UNBILLED COUNT']) },
        { name: 'BILL_CYCLE', test: oneOf(['BILL_CYCLE', 'BILL CYCLE']) }
      ]
    },
    {
      key: 'unbilled_detail',
      label: 'Unbilled Consumers (Detailed SAP TXT)',
      shortLabel: 'Unbilled Consumers',
      page: '/billing/unbilled_detail.html',
      metaUrl: '/api/unbilled-detail/meta',
      reportPage: '/billing/unbilled_detail.html',
      csvFromHeaderRow: true,
      groups: [
        { name: 'CCC_CODE', test: oneOf(['CCC_CODE']) },
        { name: 'PORTION', test: oneOf(['PORTION']) },
        { name: 'BILLING_DOC_NO', test: oneOf(['BILLING_DOC_NO']) },
        { name: 'INVOICE_NO', test: oneOf(['INVOICE_NO']) },
        { name: 'CON_ID', test: oneOf(['CON_ID']) }
      ]
    },
    {
      key: 'disconnection',
      label: 'Disconnection Tracker (Base / Payment / Discon — VM)',
      shortLabel: 'Disconnection Tracker',
      page: '/disconnection_upload.html',
      metaUrl: '/api/disconnection/vm/meta',
      reportPage: '/disconnection.html',
      directLink: true,
      groups: [
        { name: 'CON_ID', test: oneOf(['CON_ID', 'CONSUMER_ID']) },
        { name: 'NOTOSD', test: oneOf(['NOTOSD', 'NOTOSD_UPD']) },
        { name: 'BDATE / CLASS_DESC', test: oneOf(['BDATE', 'UPD_DT', 'CLASS_DESC']) }
      ]
    },
    {
      key: 'eoffice',
      label: 'eOffice Files (Pendency Tracker)',
      shortLabel: 'eOffice',
      page: '/eoffice.html',
      metaUrl: '/api/eoffice/meta',
      reportPage: '/eoffice.html',
      allowHeaderRow: true,
      groups: [
        { name: 'Computer Number', test: oneOf(['COMPUTER NUMBER', 'COMPUTER_NUMBER', 'COMPUTER_NO']) },
        { name: 'File Number', test: oneOf(['FILE NUMBER', 'FILE_NUMBER', 'FILE_NO']) },
        { name: 'Currently With', test: oneOf(['CURRENTLY WITH', 'CURRENTLY_WITH']) }
      ]
    },
    {
      key: 'accident',
      label: 'Accident Reports (Old & New Cost Centre)',
      shortLabel: 'Accident',
      page: '/accident/accident.html',
      metaUrl: '/api/accident/meta',
      reportPage: '/accident/accident.html',
      allowHeaderRow: true,
      groups: [
        { name: 'Victim Id', test: oneOf(['VICTIM ID', 'VICTIM_ID']) },
        { name: 'Accident Id', test: oneOf(['ACCIDENT ID', 'ACCIDENT_ID']) },
        { name: 'Status Description', test: oneOf(['STATUS DESCRIPTION', 'STATUS_DESC']) }
      ]
    },
    {
      key: 'loss',
      label: 'AT&C / T&D Loss',
      shortLabel: 'Loss',
      page: '/loss.html',
      metaUrl: '/api/loss/meta',
      reportPage: '/loss.html',
      directLink: true,
      groups: [
        { name: 'CUM. AT&C LOSS', test: oneOf(['CUM. AT&C LOSS', 'CUM AT&C LOSS', 'AT&C LOSS', 'ATC LOSS']) },
        { name: 'CUM. DIST. LOSS', test: oneOf(['CUM. DIST. LOSS', 'CUM DIST LOSS', 'DIST LOSS', 'T&D LOSS']) },
        { name: 'COLL. EFF.', test: oneOf(['COLL. EFF.', 'COLL EFF', 'COLLECTION EFFICIENCY']) }
      ]
    }
  ];

  const ACCEPT = '.csv,.tsv,.txt,.xlsx,.xls,.xlsb';
  const ACCEPT_RE = /\.(csv|tsv|txt|xlsx|xls|xlsb)$/i;
  const HEADER_SCAN_ROWS = 25;

  function getCapexHelper() {
    if (typeof module === 'object' && module.exports) {
      try { return require('./mzo_capex_upload'); } catch (e) {}
    }
    if (typeof self !== 'undefined' && self.MzoCapexUpload) return self.MzoCapexUpload;
    return null;
  }

  function getSource(key) {
    return SOURCES.find(function (s) { return s.key === key; }) || null;
  }

  /** Score one header row against every source. Best first. */
  function matchHeaders(headers) {
    const norm = (headers || []).map(normalize).filter(Boolean);
    return SOURCES.map(function (src) {
      const matched = [];
      const missing = [];
      src.groups.forEach(function (g) {
        if (norm.some(g.test)) matched.push(g.name); else missing.push(g.name);
      });
      return {
        key: src.key,
        label: src.label,
        priority: src.priority || 0,
        full: missing.length === 0,
        score: matched.length / src.groups.length,
        matched: matched,
        missing: missing
      };
    }).sort(function (a, b) {
      return (b.score - a.score) || ((b.priority || 0) - (a.priority || 0));
    });
  }

  /** Find the header row in the first rows of a sheet (array of arrays). */
  function findHeaderRow(rows, maxScan) {
    const limit = Math.min((rows || []).length, maxScan || HEADER_SCAN_ROWS);
    let best = null;
    for (let i = 0; i < limit; i++) {
      const row = rows[i] || [];
      const nonEmpty = row.filter(function (c) { return String(c == null ? '' : c).trim(); });
      if (!nonEmpty.length) continue;
      // Raw Oracle exports keep the whole pipe-delimited header in one cell.
      let headers = row;
      if (nonEmpty.length === 1 && String(nonEmpty[0]).indexOf('|') !== -1) {
        headers = String(nonEmpty[0]).split('|').map(function (x) { return x.trim(); }).filter(Boolean);
      }
      const top = matchHeaders(headers)[0];
      if (top.full) return { rowIndex: i, headers: headers, match: top };
      if (!best || top.score > best.match.score) best = { rowIndex: i, headers: headers, match: top };
    }
    return best;
  }

  /** "NSC_12-12-2026.xlsx" -> "2026-12-12"; also 2026-12-12 and 12.12.2026. */
  function guessDateFromName(name) {
    const s = String(name || '');
    let m = s.match(/(\d{4})[-_.](\d{2})[-_.](\d{2})/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    m = s.match(/(\d{2})[-_.](\d{2})[-_.](\d{4})/);
    if (m) return m[3] + '-' + m[2] + '-' + m[1];
    return '';
  }

  function countDataRows(XLSX, sheet, headerRowIndex) {
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: '' });
    return Math.max(0, rows.length - (headerRowIndex + 1));
  }

  /**
   * Detect a file's report from its bytes.
   * Returns { status, source, sheetName, headerRow, rows, readable, reason, closest, guessedDate }.
   * status: 'ready' | 'blocked' | 'unknown' | 'error'
   */
  function detectBuffer(XLSX, arrayBuffer, fileName) {
    const out = {
      status: 'unknown',
      source: null,
      label: '',
      sheetName: '',
      headerRow: -1,
      rows: 0,
      readable: false,
      reason: '',
      closest: null,
      guessedDate: guessDateFromName(fileName)
    };
    if (!ACCEPT_RE.test(String(fileName || ''))) {
      out.status = 'error';
      out.reason = 'Not a CSV, TSV or Excel file.';
      return out;
    }
    let head;
    try {
      head = XLSX.read(arrayBuffer, { type: 'array', sheetRows: HEADER_SCAN_ROWS, raw: false });
    } catch (e) {
      out.status = 'error';
      out.reason = 'Could not read this file. It may be damaged or password-protected.';
      return out;
    }
    const names = head.SheetNames || [];
    if (!names.length) {
      out.status = 'error';
      out.reason = 'The file has no sheets.';
      return out;
    }

    let found = null;
    let closest = null;
    names.forEach(function (name) {
      const rows = XLSX.utils.sheet_to_json(head.Sheets[name], { header: 1, defval: '', blankrows: true });
      const hit = findHeaderRow(rows);
      if (!hit) return;
      if (hit.match.full && !found) found = { sheetName: name, rowIndex: hit.rowIndex, match: hit.match };
      if (!closest || hit.match.score > closest.match.score) closest = { sheetName: name, rowIndex: hit.rowIndex, match: hit.match };
    });

    if (!found) {
      out.status = 'unknown';
      out.closest = closest && closest.match.score > 0 ? closest.match : null;
      out.reason = out.closest
        ? 'Not recognised. Closest: ' + out.closest.label + ', missing ' + out.closest.missing.join(', ') + '.'
        : 'Not recognised as any report this app can upload.';
      return out;
    }

    const src = getSource(found.match.key);
    out.source = src.key;
    out.label = src.label;
    out.sheetName = found.sheetName;
    out.headerRow = found.rowIndex;

    if (src.csvFromHeaderRow) {
      out.readable = true;
    } else {
      const uploaderSheet = src.pickSheet ? src.pickSheet(names) : names[0];
      if (uploaderSheet !== found.sheetName) {
        out.reason = 'The ' + src.shortLabel + ' uploader reads sheet "' + uploaderSheet +
          '", but the data is in sheet "' + found.sheetName + '". Save the data sheet on its own, or rename it, and try again.';
      } else if (found.rowIndex !== 0 && !src.allowHeaderRow) {
        out.reason = 'The header is on row ' + (found.rowIndex + 1) + '. The ' + src.shortLabel +
          ' uploader needs it on row 1. Delete the rows above the header and try again.';
      } else {
        out.readable = true;
      }
    }

    try {
      const full = XLSX.read(arrayBuffer, { type: 'array', sheets: [found.sheetName], raw: false });
      if (typeof src.countRows === 'function') {
        out.rows = src.countRows(XLSX, full.Sheets[found.sheetName], found.rowIndex);
      } else {
        out.rows = countDataRows(XLSX, full.Sheets[found.sheetName], found.rowIndex);
      }
    } catch (e) {
      out.rows = 0;
    }
    if (out.readable && out.rows === 0) {
      out.readable = false;
      out.reason = 'The header was found but there are no data rows under it.';
    }
    out.status = out.readable ? 'ready' : 'blocked';
    return out;
  }

  /**
   * CSV text of the recognised sheet from its header row down (for uploaders that take CSV only).
   */
  function sheetToCsvFromHeader(XLSX, arrayBuffer, sheetName, headerRow) {
    const wb = XLSX.read(arrayBuffer, { type: 'array', sheets: [sheetName], raw: false });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, blankrows: false, defval: '', raw: false });
    const ws = XLSX.utils.aoa_to_sheet(rows.slice(headerRow));
    return XLSX.utils.sheet_to_csv(ws);
  }

  /** Warn when this file has far fewer rows than the last one handed off for the same report. */
  function rowDropWarning(rows, previousRows) {
    const prev = Number(previousRows) || 0;
    if (!prev || !rows) return '';
    if (rows < prev * 0.7) {
      const pct = Math.round((1 - rows / prev) * 100);
      return 'This file has ' + pct + '% fewer rows than the last file sent for this report (' + rows + ' vs ' + prev + '). Check it is the full file.';
    }
    return '';
  }

  /** Stable signature for "have we seen this exact file before". */
  function fileSignature(file) {
    return [file.name, file.size, file.lastModified].join('|');
  }

  return {
    SOURCES: SOURCES,
    ACCEPT: ACCEPT,
    ACCEPT_RE: ACCEPT_RE,
    normalize: normalize,
    getSource: getSource,
    matchHeaders: matchHeaders,
    findHeaderRow: findHeaderRow,
    guessDateFromName: guessDateFromName,
    detectBuffer: detectBuffer,
    sheetToCsvFromHeader: sheetToCsvFromHeader,
    rowDropWarning: rowDropWarning,
    fileSignature: fileSignature
  };
});
