/* eOffice "USER WISE FILES RECEIVED AND FORWARDED" parser & deduplicator (browser + Node) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MzoEofficeUpload = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var OUT_HEADERS = [
    'COMPUTER_NO', 'FILE_NO', 'NATURE', 'SUBJECT',
    'HOLDER_NAME', 'HOLDER_ID', 'HOLDER_DESIG', 'HOLDER_OFFICE', 'CURRENTLY_WITH',
    'RECEIVED_FROM', 'RECEIVED_ON', 'SENT_TO', 'SENT_ON',
    'DAYS_FORWARDING', 'MOVEMENTS', 'REMARKS', 'REPORT_DATE', 'SECTION'
  ];

  function cleanText(v) {
    return String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n+/g, ' ').trim();
  }

  function normHeader(v) {
    return String(v == null ? '' : v).trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function parseEofficeDate(raw) {
    var s = cleanText(raw);
    if (!s) return { iso: '', ms: 0, display: '' };
    // Format: "30/12/2025 04:11 PM" or "22/12/2026 10:27 AM" or "30/12/2025"
    var m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
    if (!m) {
      var d2 = new Date(s);
      if (!isNaN(d2.getTime())) {
        var iso2 = d2.getFullYear() + '-' + String(d2.getMonth() + 1).padStart(2, '0') + '-' + String(d2.getDate()).padStart(2, '0');
        return { iso: iso2, ms: d2.getTime(), display: s };
      }
      return { iso: '', ms: 0, display: s };
    }
    var dd = parseInt(m[1], 10), mm = parseInt(m[2], 10), yyyy = parseInt(m[3], 10);
    var hh = m[4] ? parseInt(m[4], 10) : 0;
    var mi = m[5] ? parseInt(m[5], 10) : 0;
    var ampm = (m[7] || '').toUpperCase();
    if (ampm === 'PM' && hh < 12) hh += 12;
    if (ampm === 'AM' && hh === 12) hh = 0;
    var dt = new Date(yyyy, mm - 1, dd, hh, mi, 0);
    var iso = yyyy + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
    return { iso: iso, ms: dt.getTime(), display: s };
  }

  function parseHolder(raw) {
    var s = String(raw == null ? '' : raw).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!s) return { name: '', id: '', desig: '', office: '', raw: '' };
    var lines = s.split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
    var first = lines[0] || '';
    var office = lines.slice(1).join(' ').replace(/\s+/g, ' ').trim();
    var name = first, id = '', desig = '';
    var commaIdx = first.indexOf(',');
    if (commaIdx !== -1) {
      name = first.slice(0, commaIdx).trim();
      var rest = first.slice(commaIdx + 1).trim();
      var idMatch = rest.match(/^(\d{5,10})\s*[-–]?\s*(.*)$/);
      if (idMatch) {
        id = idMatch[1];
        desig = idMatch[2].trim();
      } else {
        desig = rest;
      }
    }
    if (!office) {
      var oIdx = desig.search(/\bO\/[Oo]\b/);
      if (oIdx > 0) {
        office = desig.slice(oIdx).trim();
        desig = desig.slice(0, oIdx).trim();
      }
    }
    return {
      name: name.replace(/\s+/g, ' ').trim(),
      id: id,
      desig: desig.replace(/\s+/g, ' ').trim(),
      office: office || 'Other Office',
      raw: cleanText(s)
    };
  }

  function extractMetaFromTopRows(rows, headerIdx) {
    var reportDate = '';
    var section = '';
    for (var i = 0; i < Math.min(headerIdx, rows.length); i++) {
      var line = (rows[i] || []).map(function (c) { return String(c == null ? '' : c); }).join(' ').trim();
      if (!line) continue;
      var pm = line.match(/To\s+(\d{1,2}[/-]\d{1,2}[/-]\d{4})/i);
      if (pm) {
        var parsed = parseEofficeDate(pm[1]);
        if (parsed.iso) reportDate = parsed.iso;
      }
      var sm = line.match(/Section\s*:\s*(.+?)(?:\s{2,}|$)/i);
      if (sm && !section) section = sm[1].trim();
    }
    return { reportDate: reportDate, section: section };
  }

  function findHeaderRow(rows) {
    for (var i = 0; i < Math.min(20, rows.length); i++) {
      var r = rows[i] || [];
      var norms = r.map(normHeader);
      if (norms.indexOf('computer number') !== -1 && norms.indexOf('currently with') !== -1) {
        return { idx: i, norms: norms };
      }
    }
    return null;
  }

  function parseMatrix(rows, fileName) {
    if (!Array.isArray(rows) || !rows.length) {
      throw new Error((fileName || 'File') + ': empty sheet.');
    }
    var hdr = findHeaderRow(rows);
    if (!hdr) {
      throw new Error((fileName || 'File') + ': missing required columns (Computer Number, Currently With).');
    }
    var col = {};
    hdr.norms.forEach(function (h, idx) { if (h && col[h] == null) col[h] = idx; });
    var meta = extractMetaFromTopRows(rows, hdr.idx);

    var cComp = col['computer number'];
    var cFile = col['file number'];
    var cNat = col['nature'];
    var cSub = col['subject'];
    var cRecFrom = col['received from'];
    var cRecOn = col['received read on'] != null ? col['received read on'] : col['received on'];
    var cSentTo = col['sent to'];
    var cSentOn = col['sent on'];
    var cDays = col['days taken for forwarding'];
    var cRem = col['remarks'];
    var cCur = col['currently with'];

    var parsedRows = [];
    var skipped = 0;
    for (var i = hdr.idx + 1; i < rows.length; i++) {
      var r = rows[i] || [];
      var compNo = cleanText(r[cComp]).replace(/\.0+$/, '');
      if (!compNo || !/\d/.test(compNo)) { skipped++; continue; }
      var curRaw = r[cCur];
      var curClean = cleanText(curRaw);
      if (!curClean || /^(closed|file closed|parked|archived)$/i.test(curClean)) { skipped++; continue; }

      var holder = parseHolder(curRaw);
      var recDt = parseEofficeDate(cRecOn != null ? r[cRecOn] : '');
      var sentDt = parseEofficeDate(cSentOn != null ? r[cSentOn] : '');
      var eventMs = Math.max(sentDt.ms || 0, recDt.ms || 0);
      var daysFwd = cDays != null && r[cDays] !== '' && !isNaN(Number(r[cDays])) ? Number(r[cDays]) : '';

      parsedRows.push({
        COMPUTER_NO: compNo,
        FILE_NO: cleanText(cFile != null ? r[cFile] : ''),
        NATURE: cleanText(cNat != null ? r[cNat] : '').toUpperCase() || 'E',
        SUBJECT: cleanText(cSub != null ? r[cSub] : ''),
        HOLDER_NAME: holder.name,
        HOLDER_ID: holder.id,
        HOLDER_DESIG: holder.desig,
        HOLDER_OFFICE: holder.office,
        CURRENTLY_WITH: holder.raw,
        RECEIVED_FROM: cleanText(cRecFrom != null ? r[cRecFrom] : ''),
        RECEIVED_ON: recDt.display,
        SENT_TO: cleanText(cSentTo != null ? r[cSentTo] : ''),
        SENT_ON: sentDt.display,
        DAYS_FORWARDING: daysFwd,
        REMARKS: cleanText(cRem != null ? r[cRem] : ''),
        REPORT_DATE: meta.reportDate,
        SECTION: meta.section,
        _eventMs: eventMs,
        _periodDate: meta.reportDate || ''
      });
    }
    return {
      rows: parsedRows,
      rowsRead: rows.length - hdr.idx - 1,
      skipped: skipped,
      reportDate: meta.reportDate,
      section: meta.section
    };
  }

  function mergeAndDeduplicate(fileResults) {
    var byComp = new Map();
    var latestReportDate = '';
    var totalRead = 0;
    var totalSkipped = 0;

    (fileResults || []).forEach(function (res) {
      totalRead += res.rowsRead || 0;
      totalSkipped += res.skipped || 0;
      if (res.reportDate && res.reportDate > latestReportDate) latestReportDate = res.reportDate;
      (res.rows || []).forEach(function (r) {
        var existing = byComp.get(r.COMPUTER_NO);
        if (!existing) {
          byComp.set(r.COMPUTER_NO, Object.assign({}, r, { MOVEMENTS: 1 }));
        } else {
          var moves = (existing.MOVEMENTS || 1) + 1;
          var rNewer = (r._eventMs > existing._eventMs) ||
            (r._eventMs === existing._eventMs && (r._periodDate || '') > (existing._periodDate || ''));
          if (rNewer) {
            byComp.set(r.COMPUTER_NO, Object.assign({}, r, { MOVEMENTS: moves }));
          } else {
            existing.MOVEMENTS = moves;
          }
        }
      });
    });

    var finalRows = Array.from(byComp.values()).map(function (r) {
      if (latestReportDate && !r.REPORT_DATE) r.REPORT_DATE = latestReportDate;
      return r;
    });
    finalRows.sort(function (a, b) { return (b._eventMs || 0) - (a._eventMs || 0); });

    return {
      rows: finalRows,
      uniqueFiles: finalRows.length,
      totalRead: totalRead,
      totalSkipped: totalSkipped,
      reportDate: latestReportDate || new Date().toISOString().slice(0, 10)
    };
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function buildCsv(rows) {
    var lines = [OUT_HEADERS.join(',')];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      lines.push(OUT_HEADERS.map(function (h) { return csvCell(r[h]); }).join(','));
    }
    return lines.join('\n');
  }

  return {
    OUT_HEADERS: OUT_HEADERS,
    parseEofficeDate: parseEofficeDate,
    parseHolder: parseHolder,
    parseMatrix: parseMatrix,
    mergeAndDeduplicate: mergeAndDeduplicate,
    buildCsv: buildCsv
  };
});
