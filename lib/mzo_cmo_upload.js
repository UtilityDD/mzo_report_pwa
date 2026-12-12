(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MzoCmoUpload = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HEADERS = Object.freeze([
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
  const MAX_ROWS = 20000;

  function normalizeHeader(value) {
    return String(value == null ? '' : value)
      .replace(/^﻿/, '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  function headerPositions(headers) {
    if (!Array.isArray(headers)) throw new Error('The CMO header row is invalid.');
    const expected = HEADERS.map(normalizeHeader);
    const positions = Object.create(null);
    const extras = [];

    headers.forEach(function (value, index) {
      const key = normalizeHeader(value);
      if (!key) return;
      if (Object.prototype.hasOwnProperty.call(positions, key)) {
        throw new Error('The CMO file contains a duplicate column: ' + String(value).trim());
      }
      if (expected.indexOf(key) === -1) extras.push(String(value).trim());
      else positions[key] = index;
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
    return { headers: HEADERS.slice(), rows: rows };
  }

  function prepareMatrix(matrix) {
    if (!Array.isArray(matrix)) throw new Error('The CMO worksheet is invalid.');
    let headerRow = -1;
    let positions = null;
    const scanLimit = Math.min(matrix.length, 25);

    for (let i = 0; i < scanLimit; i++) {
      try {
        positions = headerPositions(matrix[i]);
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

  return {
    HEADERS: HEADERS,
    MAX_ROWS: MAX_ROWS,
    normalizeHeader: normalizeHeader,
    prepareMatrix: prepareMatrix,
    validatePayload: validatePayload
  };
});
