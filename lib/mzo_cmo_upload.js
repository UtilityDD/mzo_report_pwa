(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MzoCmoUpload = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SOURCE_HEADERS = Object.freeze([
    'S.No',
    'Applicant Name & Mobile Number',
    'Received Date & Time',
    'Block/ Municipality',
    'GP/ Ward',
    'Police Station',
    'District',
    'Grievance Category',
    'Grievance Description',
    'Status',
    'Assign To',
    'Last ATN',
    'Last ATN Remarks'
  ]);
  const HEADERS = Object.freeze([
    'Applicant Name & Mobile Number',
    'Received Date & Time',
    'Block/ Municipality',
    'GP/ Ward',
    'Police Station',
    'District',
    'Grievance Category',
    'Grievance Description',
    'Status',
    'Assign To',
    'Last ATN',
    'Last ATN Remarks'
  ]);
  const MAX_ROWS = 20000;

  function normalizeHeader(value) {
    return String(value == null ? '' : value)
      .replace(/^﻿/, '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  function headerPositions(headers, allowSourceSerial) {
    if (!Array.isArray(headers)) throw new Error('The CMO header row is invalid.');
    const expected = HEADERS.map(normalizeHeader);
    const positions = Object.create(null);
    const seen = Object.create(null);
    const extras = [];

    headers.forEach(function (value, index) {
      const key = normalizeHeader(value);
      if (!key) return;
      if (Object.prototype.hasOwnProperty.call(seen, key)) {
        throw new Error('The CMO file contains a duplicate column: ' + String(value).trim());
      }
      seen[key] = true;
      if (expected.indexOf(key) !== -1) {
        positions[key] = index;
      } else if (!(allowSourceSerial && key === 'S_NO')) {
        extras.push(String(value).trim());
      }
    });

    const missing = expected.filter(function (key) {
      return !Object.prototype.hasOwnProperty.call(positions, key);
    });
    if (missing.length || extras.length) {
      const details = [];
      if (missing.length) {
        details.push('missing ' + HEADERS.filter(function (h) {
          return missing.indexOf(normalizeHeader(h)) !== -1;
        }).join(', '));
      }
      if (extras.length) details.push('unexpected ' + extras.join(', '));
      throw new Error('CMO columns do not match the raw register (' + details.join('; ') + ').');
    }
    return positions;
  }

  function cellValue(value) {
    if (value == null || value === '') return '';
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) throw new Error('The CMO file contains an invalid date.');
      return value.toISOString();
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    throw new Error('The CMO file contains an unsupported cell value.');
  }

  function reportDateValue(value) {
    if (value == null || value === '') return '';
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error('The report date must use YYYY-MM-DD format.');
    }
    const date = new Date(value + 'T00:00:00.000Z');
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw new Error('The report date is invalid.');
    }
    return value;
  }

  function validatePayload(payload) {
    if (!payload || !Array.isArray(payload.headers) || !Array.isArray(payload.rows)) {
      throw new Error('The CMO upload data is invalid.');
    }
    const positions = headerPositions(payload.headers);
    if (payload.rows.length > MAX_ROWS) {
      throw new Error('The CMO file exceeds the maximum of ' + MAX_ROWS + ' data rows.');
    }

    const rows = [];
    payload.rows.forEach(function (row) {
      if (!Array.isArray(row) || row.length !== payload.headers.length) {
        throw new Error('A CMO data row has an unexpected number of columns.');
      }
      const canonical = HEADERS.map(function (header) {
        return cellValue(row[positions[normalizeHeader(header)]]);
      });
      if (canonical.some(function (value) { return value !== ''; })) rows.push(canonical);
    });

    if (!rows.length) throw new Error('The CMO file contains no data rows.');
    return {
      headers: HEADERS.slice(),
      rows: rows,
      reportDate: reportDateValue(payload.reportDate)
    };
  }

  function prepareMatrix(matrix) {
    if (!Array.isArray(matrix)) throw new Error('The CMO worksheet is invalid.');
    let headerRow = -1;
    let positions = null;
    const scanLimit = Math.min(matrix.length, 25);

    for (let i = 0; i < scanLimit; i++) {
      try {
        positions = headerPositions(matrix[i], true);
        headerRow = i;
        break;
      } catch (e) {
        positions = null;
      }
    }
    if (headerRow < 0 || !positions) {
      throw new Error('Could not find the CMO raw-register columns in the first 25 rows.');
    }

    const sourceRows = matrix.slice(headerRow + 1)
      .filter(function (row) {
        return Array.isArray(row) && row.some(function (value) {
          return value != null && String(value).trim() !== '';
        });
      });
    const rows = sourceRows
      .map(function (row) {
        return HEADERS.map(function (header) {
          return cellValue(row[positions[normalizeHeader(header)]]);
        });
      });

    const validated = validatePayload({ headers: HEADERS, rows: rows });
    return {
      headers: validated.headers,
      rows: validated.rows,
      headerRow: headerRow,
      rowsRead: sourceRows.length,
      rowsAccepted: validated.rows.length,
      rowsRejected: sourceRows.length - validated.rows.length
    };
  }

  const DERIVED_HEADERS = Object.freeze([
    'Name',
    'Phone',
    'Pending With',
    'Report Date',
    'Grievance Since'
  ]);

  function parseFlexibleDate(val) {
    if (val == null || val === '') return null;
    if (typeof val === 'number' && val > 20000 && val < 90000) {
      return new Date(Date.UTC(1899, 11, 30) + Math.round(val) * 86400000);
    }
    const s = String(val).trim();
    const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (iso) return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    const dmy = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/);
    if (dmy) {
      let y = Number(dmy[3]);
      if (y < 100) y += 2000;
      return new Date(Date.UTC(y, Number(dmy[2]) - 1, Number(dmy[1])));
    }
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  }

  function formatDmy(dateObj) {
    if (!dateObj) return '';
    return String(dateObj.getUTCDate()).padStart(2, '0') + '/' +
      String(dateObj.getUTCMonth() + 1).padStart(2, '0') + '/' +
      dateObj.getUTCFullYear();
  }

  function deriveNameAndPhone(applicantRaw) {
    const raw = String(applicantRaw == null ? '' : applicantRaw).trim();
    if (!raw) return { name: '', phone: '' };
    const phoneMatch = raw.match(/(?:\+?91[\s-]?)?([6-9]\d{9})\b/);
    const phone = phoneMatch ? phoneMatch[1] : '';
    const firstLine = raw.split(/\r?\n/)[0].trim();
    let name = firstLine.replace(/(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, '').replace(/[\s,\-|]+$/, '').trim();
    if (!name && raw) name = raw.replace(/(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, '').replace(/\s+/g, ' ').trim();
    return { name: name, phone: phone };
  }

  function derivePendingWith(statusRaw, assignRaw) {
    const status = String(statusRaw == null ? '' : statusRaw).trim().toLowerCase();
    const assign = String(assignRaw == null ? '' : assignRaw).trim();
    const assignLow = assign.toLowerCase();
    if (!assign || assignLow === 'n/a' || assignLow === 'pending at cmo' || assignLow === 'pending at hod') {
      return 'Disposed / pending with HQ';
    }
    if (status === 'disposed' || status.includes('submitted to cmo') || status.includes('submitted to hod') ||
        status.includes('received from cmo') || status.includes('returned to hod') || status.includes('forwarded to hoso')) {
      return 'Disposed / pending with HQ';
    }
    // Zone-scoped active assignment: extract officer name before '[' when assigned to a WBSEDCL / Zone user
    if (assignLow.includes('wbsedcl') || assignLow.includes('malda zone') || assignLow.includes('power department')) {
      const idx = assign.indexOf('[');
      const officer = (idx > 0 ? assign.slice(0, idx) : assign).trim();
      if (officer) return officer;
    }
    return 'Disposed / pending with HQ';
  }

  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[,"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /**
   * Builds the full 17-column CMO CSV (12 raw register columns + 5 derived columns M:Q)
   * matching cmo.html & mzo_standing.js expectations cleanly without Google Sheet formula bugs.
   */
  function buildDerivedCsv(prepared) {
    const rows = Array.isArray(prepared && prepared.rows) ? prepared.rows : [];
    const repDateObj = parseFlexibleDate(prepared && prepared.reportDate) || (function () {
      const now = new Date();
      return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
    })();
    const repDateDmy = formatDmy(repDateObj);
    const allHeaders = HEADERS.concat(DERIVED_HEADERS);
    const lines = [allHeaders.map(csvCell).join(',')];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const np = deriveNameAndPhone(r[0]);
      const recvDateObj = parseFlexibleDate(r[1]);
      const pendingWith = derivePendingWith(r[8], r[9]);
      const sinceDays = (recvDateObj && repDateObj)
        ? Math.max(0, Math.round((repDateObj.getTime() - recvDateObj.getTime()) / 86400000))
        : '';
      const outRow = r.concat([np.name, np.phone, pendingWith, repDateDmy, sinceDays]);
      lines.push(outRow.map(csvCell).join(','));
    }
    return lines.join('\n');
  }

  return {
    HEADERS: HEADERS,
    DERIVED_HEADERS: DERIVED_HEADERS,
    SOURCE_HEADERS: SOURCE_HEADERS,
    MAX_ROWS: MAX_ROWS,
    normalizeHeader: normalizeHeader,
    prepareMatrix: prepareMatrix,
    validatePayload: validatePayload,
    deriveNameAndPhone: deriveNameAndPhone,
    derivePendingWith: derivePendingWith,
    buildDerivedCsv: buildDerivedCsv
  };
});
