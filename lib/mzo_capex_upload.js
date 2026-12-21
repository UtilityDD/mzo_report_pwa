/**
 * Advance to Vendor (CAPEX) upload CSV preparation.
 *
 * Accepts the raw Oracle export (one column, pipe-delimited, page headers and
 * stacked report runs) and the older 13-column table format. Outputs the
 * 13 columns capex_all.html, summary.html and mzo_standing.js read.
 *
 * Stacked repeated runs are dropped as whole sections. Exact duplicate rows
 * inside one unique run are kept.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MzoCapexUpload = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const OUT_HEADERS = [
    'Reporting Date', 'Plant', 'Project ID', 'Network', 'Cost Centre', 'Vendor',
    'Material Code', 'Material description', 'Issued Document', 'Issued Date',
    'Net Balance Qty', 'Net Balance Value', 'Ageing in Days'
  ];

  const LEADING_ZERO_COLUMNS = {
    'Network': true,
    'Vendor': true,
    'Material Code': true,
    'Issued Document': true
  };

  const HEADER_ALIASES = {
    REPORTING_DATE: 'Reporting Date',
    PLANT: 'Plant',
    PROJECT_ID: 'Project ID',
    NETWORK: 'Network',
    COST_CENTRE: 'Cost Centre',
    COST_CENTER: 'Cost Centre',
    VENDOR: 'Vendor',
    MATERIAL_CODE: 'Material Code',
    MATERIAL_DESCRIPTION: 'Material description',
    ISSUED_DOCUMENT: 'Issued Document',
    ISSUED_DATE: 'Issued Date',
    NET_BALANCE_QTY: 'Net Balance Qty',
    NET_BALANCE_VALUE: 'Net Balance Value',
    AGEING_IN_DAYS: 'Ageing in Days',
    AGING_IN_DAYS: 'Ageing in Days'
  };

  function normKey(v) {
    return String(v == null ? '' : v)
      .replace(/^\uFEFF/, '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  function canonicalHeader(raw) {
    return HEADER_ALIASES[normKey(raw)] || String(raw == null ? '' : raw).trim();
  }

  function splitPipeLine(raw) {
    const t = String(raw == null ? '' : raw).trim();
    if (t.indexOf('|') === -1) return null;
    let body = t;
    if (body.charAt(0) === '|') body = body.slice(1);
    if (body.charAt(body.length - 1) === '|') body = body.slice(0, -1);
    return body.split('|').map(function (x) { return x.trim(); });
  }

  function rowCandidateFields(row) {
    const cells = Array.isArray(row) ? row : [row];
    const nonEmpty = cells.filter(function (c) { return String(c == null ? '' : c).trim() !== ''; });
    if (nonEmpty.length === 1) {
      const p = splitPipeLine(nonEmpty[0]);
      if (p) return { fields: p, pipe: true };
    }
    return { fields: cells.map(function (c) { return String(c == null ? '' : c).trim(); }), pipe: false };
  }

  function isHeaderFields(fields) {
    const names = fields.map(canonicalHeader);
    return names.indexOf('Reporting Date') >= 0 &&
      names.indexOf('Cost Centre') >= 0 &&
      names.indexOf('Net Balance Value') >= 0;
  }

  function findHeader(aoa) {
    const rows = Array.isArray(aoa) ? aoa : [];
    const limit = Math.min(rows.length, 60);
    for (let i = 0; i < limit; i++) {
      const cand = rowCandidateFields(rows[i] || []);
      if (!isHeaderFields(cand.fields)) continue;
      return { index: i, fields: cand.fields, pipe: cand.pipe };
    }
    return null;
  }

  function escCell(v) {
    const s = String(v == null ? '' : v);
    return /[,"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function stripLeadingZeros(v) {
    const s = String(v == null ? '' : v).trim();
    if (!/^[0-9]+$/.test(s)) return s;
    return s.replace(/^0+(?=\d)/, '');
  }

  function cleanNumber(v) {
    const s = String(v == null ? '' : v).replace(/,/g, '').trim();
    return s;
  }

  function normDate(v) {
    const s = String(v == null ? '' : v).trim();
    let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (m) return pad2(m[3]) + '.' + pad2(m[2]) + '.' + m[1];
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (m) return pad2(m[1]) + '.' + pad2(m[2]) + '.' + m[3];
    return s;
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function dateMs(dmy) {
    const m = String(dmy || '').match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (!m) return NaN;
    return Date.UTC(parseInt(m[3], 10), parseInt(m[2], 10) - 1, parseInt(m[1], 10));
  }

  function maxReportDate(values) {
    let best = NaN;
    let label = '';
    values.forEach(function (v) {
      const d = normDate(v);
      const t = dateMs(d);
      if (!isNaN(t) && (isNaN(best) || t > best)) {
        best = t;
        label = d;
      }
    });
    if (!label) return { dmy: '', iso: '' };
    const m = label.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    return {
      dmy: label,
      iso: m ? m[3] + '-' + m[2] + '-' + m[1] : ''
    };
  }

  function mapColumns(headerFields) {
    const cols = {};
    headerFields.forEach(function (h, i) {
      const c = canonicalHeader(h);
      if (OUT_HEADERS.indexOf(c) >= 0 && cols[c] == null) cols[c] = i;
    });
    return cols;
  }

  function requiredMissing(cols) {
    return ['Reporting Date', 'Cost Centre', 'Net Balance Value'].filter(function (k) {
      return cols[k] == null;
    });
  }

  function buildRow(fields, cols) {
    const out = OUT_HEADERS.map(function (name) {
      const idx = cols[name];
      let v = idx != null && idx < fields.length ? String(fields[idx] == null ? '' : fields[idx]).trim() : '';
      if (name === 'Reporting Date' || name === 'Issued Date') v = normDate(v);
      else if (name === 'Net Balance Qty' || name === 'Net Balance Value') v = cleanNumber(v);
      else if (LEADING_ZERO_COLUMNS[name]) v = stripLeadingZeros(v);
      return v;
    });
    return out;
  }

  function buildRaw(lines, headerInfo) {
    const cols = mapColumns(headerInfo.fields);
    const missing = requiredMissing(cols);
    if (missing.length) throw new Error('CAPEX file is missing columns: ' + missing.join(', ') + '.');

    const sections = [{ key: '', lines: [] }];
    let cur = sections[0];
    let rowsRead = 0;
    let rowsRejected = 0;
    let pageHeaders = 0;

    function startSection() {
      cur = { key: '', lines: [] };
      sections.push(cur);
    }

    for (let i = 0; i < lines.length; i++) {
      const raw = String(lines[i] == null ? '' : lines[i]);
      const t = raw.trim();
      if (!t) continue;
      if (/^\|?\s*Data statistics\b/i.test(t)) { startSection(); continue; }
      if (/^\|?\s*Records passed\b/i.test(t)) continue;
      if (/^[|\-\s]+$/.test(t)) continue;
      const fields = splitPipeLine(t);
      if (fields && isHeaderFields(fields)) { pageHeaders++; continue; }
      if (!fields) continue;
      if (!/^\d{1,2}[./-]\d{1,2}[./-]\d{4}$/.test(fields[0] || '')) continue;
      rowsRead++;
      if (fields.length < headerInfo.fields.length) { rowsRejected++; continue; }
      cur.lines.push(buildRow(fields, cols).map(escCell).join(','));
    }

    const seen = Object.create(null);
    const outLines = [OUT_HEADERS.map(escCell).join(',')];
    let rowsAccepted = 0;
    let duplicateRowsSkipped = 0;
    let duplicateRunsDropped = 0;

    sections.forEach(function (sec) {
      if (!sec.lines.length) return;
      const key = sec.lines.join('\n');
      if (seen[key]) {
        duplicateRunsDropped++;
        duplicateRowsSkipped += sec.lines.length;
        return;
      }
      seen[key] = true;
      outLines.push.apply(outLines, sec.lines);
      rowsAccepted += sec.lines.length;
    });

    const reportDates = [];
    // Pull Reporting Date from the output rows (first column, unescaped date).
    for (let i = 1; i < outLines.length; i++) {
      const first = outLines[i].split(',')[0].replace(/^"|"$/g, '');
      reportDates.push(first);
    }
    const maxDate = maxReportDate(reportDates);

    return {
      csv: outLines.join('\n'),
      headers: OUT_HEADERS.slice(),
      format: 'oracle_raw',
      rowsRead: rowsRead,
      rowsAccepted: rowsAccepted,
      rowsRejected: rowsRejected,
      duplicateRunsDropped: duplicateRunsDropped,
      duplicateRowsSkipped: duplicateRowsSkipped,
      pageHeaders: pageHeaders,
      reportDate: maxDate.dmy,
      reportDateIso: maxDate.iso
    };
  }

  function buildTable(aoa, headerInfo) {
    const cols = mapColumns(headerInfo.fields);
    const missing = requiredMissing(cols);
    if (missing.length) throw new Error('CAPEX file is missing columns: ' + missing.join(', ') + '.');
    const outLines = [OUT_HEADERS.map(escCell).join(',')];
    let rowsRead = 0;
    let rowsRejected = 0;
    const reportDates = [];
    for (let i = headerInfo.index + 1; i < aoa.length; i++) {
      const row = aoa[i] || [];
      if (!row.some(function (c) { return String(c == null ? '' : c).trim() !== ''; })) continue;
      rowsRead++;
      const fields = row.map(function (c) { return String(c == null ? '' : c).trim(); });
      const built = buildRow(fields, cols);
      if (!/^\d{1,2}[./-]\d{1,2}[./-]\d{4}$/.test(built[0])) { rowsRejected++; continue; }
      reportDates.push(built[0]);
      outLines.push(built.map(escCell).join(','));
    }
    const maxDate = maxReportDate(reportDates);
    return {
      csv: outLines.join('\n'),
      headers: OUT_HEADERS.slice(),
      format: 'table',
      rowsRead: rowsRead,
      rowsAccepted: outLines.length - 1,
      rowsRejected: rowsRejected,
      duplicateRunsDropped: 0,
      duplicateRowsSkipped: 0,
      reportDate: maxDate.dmy,
      reportDateIso: maxDate.iso
    };
  }

  /**
   * @param {Array<Array<*>>} aoa  rows from the Excel sheet (or CSV reader)
   * @param {{ headerRow?: number }} [opts]
   */
  function buildCsv(aoa, opts) {
    opts = opts || {};
    const rows = Array.isArray(aoa) ? aoa : [];
    if (!rows.length) throw new Error('CAPEX file is empty.');
    let headerInfo = findHeader(rows);
    if (!headerInfo) throw new Error('CAPEX file has no header row with Reporting Date, Cost Centre and Net Balance Value.');
    if (opts.headerRow != null && opts.headerRow >= 0 && opts.headerRow !== headerInfo.index && rows[opts.headerRow]) {
      const cand = rowCandidateFields(rows[opts.headerRow]);
      if (isHeaderFields(cand.fields)) headerInfo = { index: opts.headerRow, fields: cand.fields, pipe: cand.pipe };
    }
    if (headerInfo.pipe) {
      const lines = rows.map(function (row) {
        if (Array.isArray(row)) {
          const withPipe = row.find(function (c) { return String(c == null ? '' : c).indexOf('|') !== -1; });
          if (withPipe != null) return String(withPipe);
          return row.map(function (c) { return String(c == null ? '' : c); }).join(' ');
        }
        return String(row == null ? '' : row);
      });
      return buildRaw(lines, headerInfo);
    }
    return buildTable(rows, headerInfo);
  }

  function countRows(aoa, opts) {
    const out = buildCsv(aoa, opts);
    return out.rowsAccepted;
  }

  return { buildCsv: buildCsv, countRows: countRows, OUT_HEADERS: OUT_HEADERS };
});
