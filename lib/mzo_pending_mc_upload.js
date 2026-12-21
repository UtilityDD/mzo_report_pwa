/**
 * Pending Master Card upload CSV preparation.
 *
 * Accepts the legacy Google Sheet export and the Oracle pending export
 * (title row above the header, spaced header names, ISO date strings) and
 * outputs the columns pending_mc.html, mzo_standing.js, performance_index.html
 * and the VM summarizer read.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MzoPendingMcUpload = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DIVISION_NAMES = {
    MALDA: 'Malda',
    CHANCHAL: 'Chanchal',
    GAZOL: 'Gazole',
    GAZOLE: 'Gazole',
    RAIGANJ: 'Raiganj',
    ISLAMPUR: 'Islampur',
    BALURGHAT: 'Balurghat',
    BUNIADPUR: 'Buniadpur'
  };

  const REGION_FROM_DIVN = {
    Malda: 'Malda',
    Chanchal: 'Malda',
    Gazole: 'Malda',
    Raiganj: 'Raiganj',
    Islampur: 'Raiganj',
    Balurghat: 'Balurghat',
    Buniadpur: 'Balurghat'
  };

  function compact(h) {
    return String(h == null ? '' : h).replace(/^\uFEFF/, '').trim()
      .replace(/\s+/g, ' ').toUpperCase();
  }

  function normKey(h) {
    return compact(h).replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  }

  function normalizeDivision(raw) {
    const s = String(raw == null ? '' : raw).trim();
    const key = s.replace(/\s+/g, ' ').toUpperCase();
    if (DIVISION_NAMES[key]) return DIVISION_NAMES[key];
    if (!s) return '';
    return s.toLowerCase().replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  function cleanOfficeName(raw) {
    return String(raw == null ? '' : raw).trim()
      .replace(/\s+CCC(?:\s*-?\s*\d+)?\s*$/i, '').replace(/\s+/g, ' ').trim();
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function dmy(y, m, d) {
    return pad2(d) + '-' + pad2(m) + '-' + y;
  }

  function excelSerialToDmy(serial) {
    const utc = Date.UTC(1899, 11, 30) + Math.round(serial * 86400000);
    const d = new Date(utc);
    if (isNaN(d.getTime())) return '';
    return dmy(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }

  function formatDateCell(val) {
    if (val == null || val === '') return '';
    if (typeof val === 'number' && val > 20000 && val < 90000) {
      return excelSerialToDmy(val);
    }
    const s = String(val).trim();
    const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T].*)?$/);
    if (iso) return dmy(parseInt(iso[1], 10), parseInt(iso[2], 10), parseInt(iso[3], 10));
    return s;
  }

  function escCell(v) {
    const s = String(v == null ? '' : v);
    return /[,"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /**
   * @param {string[]} rawHdr
   * @param {Array<Array<*>>} dataRows
   * @param {string} reportDateDmy  dd/mm/yyyy
   * @param {{ parentOfCcc?: function }} [opts]
   * @returns {{ csv: string, accepted: number, headers: string[] }}
   */
  function buildCsv(rawHdr, dataRows, reportDateDmy, opts) {
    opts = opts || {};
    const parentOfCcc = typeof opts.parentOfCcc === 'function' ? opts.parentOfCcc : null;

    const canonHdr = (rawHdr || []).map(function (h) {
      const u = compact(h);
      if (u === 'SUBSTR(A-SUPP_OFF,-7,7)') return 'SUBSTR(A.SUPP_OFF,-7,7)';
      if (u === 'SUBSTR(A-SUPP_OFF,-7,4)') return 'SUBSTR(A.SUPP_OFF,-7,4)';
      if (u === 'REGION') return 'Region';
      if (u === 'DIVISION') return 'Division';
      if (u === 'CCC') return 'CCC';
      if (u === 'CCC CODE') return 'CCC_CODE';
      if (u === 'REPORT DATE') return 'Report Date';
      return String(h == null ? '' : h).trim();
    });

    function hasCanon(name) {
      const key = normKey(name);
      return canonHdr.some(function (h) { return normKey(h) === key; });
    }

    function aliasHeader(fromKey, toName) {
      if (hasCanon(toName)) return;
      const idx = canonHdr.findIndex(function (h) { return normKey(h) === fromKey; });
      if (idx >= 0) canonHdr[idx] = toName;
    }

    // Oracle pending export -> columns the page and server already read.
    aliasHeader('APPLICATION_NUMBER', 'APPL_NO');
    aliasHeader('CONSUMER_ID', 'CON_ID');
    aliasHeader('METER_INSTALL_DATE', 'Meter Installation Date');
    aliasHeader('METER_INSTALLATION_DATE', 'Meter Installation Date');
    aliasHeader('NAME', 'FNAME');
    if (!hasCanon('LOAD')) {
      const loadIdx = canonHdr.findIndex(function (h) {
        const k = normKey(h);
        return k === 'LOAD' || k === 'LOAD_IN_WATT' || k === 'LOAD_WATTS';
      });
      if (loadIdx >= 0) canonHdr[loadIdx] = 'LOAD';
    }

    const hdrUp = canonHdr.map(compact);
    const hdrKey = canonHdr.map(normKey);
    const findCol = function (names) {
      for (let i = 0; i < names.length; i++) {
        const k = normKey(names[i]);
        // Exact SUBSTR header keeps its punctuation; everything else compares by normKey.
        let idx = names[i].indexOf('SUBSTR') === 0 ? hdrUp.indexOf(names[i]) : -1;
        if (idx < 0) idx = hdrKey.indexOf(k);
        if (idx >= 0) return idx;
      }
      return -1;
    };
    const iCode = findCol(['SUBSTR(A.SUPP_OFF,-7,7)', 'CCC_CODE', 'OFFICE_CODE']);
    const iSupp = findCol(['SUPP_OFF', 'CCC', 'SUPPLY OFFICE']);
    const iCccCol = findCol(['CCC']);
    const iDivCol = findCol(['DIVISION']);
    const iRegCol = findCol(['REGION']);
    const iRepCol = findCol(['REPORT DATE']);
    const iAssignCol = findCol(['WO_ASSIGNEE_TYPE']);
    const iLnameCol = findCol(['LNAME']);
    const iAgencySrc = findCol(['AGENCY NAME', 'AGENCY']);
    const dateCols = new Set();
    hdrUp.forEach(function (u, idx) {
      if (u === 'METER INSTALLATION DATE' || u === 'COLL_DATE' || u === 'MTR_INST_DT') dateCols.add(idx);
    });

    const outHdr = canonHdr.slice();
    const extraCols = [];
    function addExtra(name) {
      if (findCol([name]) >= 0) return;
      outHdr.push(name);
      extraCols.push(name);
    }
    addExtra('CCC');
    addExtra('Report Date');
    addExtra('Division');
    addExtra('Region');
    addExtra('WO_ASSIGNEE_TYPE');
    addExtra('LNAME');

    const outLines = [outHdr.map(escCell).join(',')];
    let accepted = 0;

    (dataRows || []).forEach(function (row) {
      if (!row || !row.some(function (v) { return String(v == null ? '' : v).trim() !== ''; })) return;
      const cells = canonHdr.map(function (_, idx) {
        const v = row[idx];
        if (dateCols.has(idx)) return formatDateCell(v);
        return v == null ? '' : String(v).trim();
      });
      const codeRaw = iCode >= 0 ? cells[iCode].replace(/\D+/g, '') : '';
      const suppRaw = iSupp >= 0 ? cleanOfficeName(cells[iSupp]) : '';
      const p = parentOfCcc ? (parentOfCcc(codeRaw) || parentOfCcc(suppRaw)) : null;
      const cccVal = (p && p.ccc) || suppRaw || codeRaw;
      const rawDiv = iDivCol >= 0 ? cells[iDivCol] : '';
      const divVal = (p && p.division) || normalizeDivision(rawDiv);
      const regVal = (p && p.region) ||
        (iRegCol >= 0 ? cells[iRegCol] : '') ||
        REGION_FROM_DIVN[divVal] || '';
      const agencyVal = iAgencySrc >= 0 ? cells[iAgencySrc] : '';

      if (iCccCol >= 0) cells[iCccCol] = cccVal;
      if (iRepCol >= 0) cells[iRepCol] = reportDateDmy;
      if (iDivCol >= 0) cells[iDivCol] = divVal;
      if (iRegCol >= 0) cells[iRegCol] = regVal;
      if (iAssignCol >= 0 && !cells[iAssignCol]) cells[iAssignCol] = agencyVal;
      if (iLnameCol >= 0) cells[iLnameCol] = cells[iLnameCol] || '';

      extraCols.forEach(function (name) {
        if (name === 'CCC') cells.push(cccVal);
        else if (name === 'Report Date') cells.push(reportDateDmy);
        else if (name === 'Division') cells.push(divVal);
        else if (name === 'Region') cells.push(regVal);
        else if (name === 'WO_ASSIGNEE_TYPE') cells.push(agencyVal);
        else if (name === 'LNAME') cells.push('');
        else cells.push('');
      });
      outLines.push(cells.map(escCell).join(','));
      accepted++;
    });

    return { csv: outLines.join('\n'), accepted: accepted, headers: outHdr };
  }

  return { buildCsv: buildCsv, formatDateCell: formatDateCell };
});
