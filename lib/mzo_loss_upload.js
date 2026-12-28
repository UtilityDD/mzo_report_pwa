(function (root) {
  'use strict';

  const MONTHS = {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12
  };

  // Canonical office labels matching loss.csv.gz, index.html homepage chart, and mzo_standing.js
  const CODE_TO_LOSS_CCC = {
    '6611101': 'MANIKCHAK', '6611102': 'GOLAPGANJ', '6611103': 'BAISNABNAGAR',
    '6611104': 'KALIACHAK', '6611105': 'MOTHABARI', '6611106': 'SUJAPUR',
    '6611107': 'RATHBARI', '6611108': 'FULBARI', '6611109': 'MOKDAMPUR',
    '6612101': 'BHALUKA', '6612102': 'SAMSI', '6612103': 'PARANPUR',
    '6612104': 'CHANCHAL', '6612105': 'MALATIPUR', '6612106': 'HARISHCHANDRAPUR', '6612107': 'KUSHIDA',
    '6613101': 'GAZOL', '6613102': 'AIHO', '6613103': 'PANDUA',
    '6613104': 'BAMONGOLA', '6613105': 'OLD MALDA',
    '6621101': 'ITAHAR', '6621102': 'HEMTABAD', '6621103': 'KALIAGANJ',
    '6621104': 'RAIGANJ', '6621105': 'BIRNAGAR', '6621106': 'KARANDEGHI',
    '6622101': 'ISLAMPUR', '6622102': 'CHOPRA', '6622103': 'DALKHOLA',
    '6622104': 'GOALPOKHAR', '6622105': 'KANKI',
    '6631101': 'BALURGHAT', '6631102': 'TAPAN', '6631103': 'KUMARGANJ',
    '6631104': 'HILI', '6631105': 'PATIRAM',
    '6632101': 'BUNIADPUR', '6632102': 'KUSMANDI', '6632103': 'HARIRAMPUR', '6632104': 'GANGARAMPUR'
  };

  const DIV_PREFIX_TO_LABEL = {
    '6611': 'Malda Div Total',
    '6612': 'Chanchal Div Total',
    '6613': 'Gazole Div Total',
    '6621': 'Raiganj Div Total',
    '6622': 'Islampur Div Total',
    '6631': 'Balurghat Div Total',
    '6632': 'Buniadpur Div Total'
  };

  const REG_PREFIX_TO_LABEL = {
    '661': 'MALDA REGION',
    '662': 'U/DINAJPUR REGION',
    '663': 'D/DINAJPUR REGION'
  };

  const LOSS_CSV_HEADERS = [
    'CCC', 'CUM. INPUT (MU)', 'CUM. DEMAND(MU)', 'CUM. COLLEC. (MU)',
    'CUM. AT&C LOSS', 'CUM. DIST. LOSS', 'COLL. EFF.', 'MONTH', 'YEAR', 'Update On'
  ];

  function toNum(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const s = String(v == null ? '' : v).replace(/[%,\s]/g, '').trim();
    if (!s || s === '-' || s === '—') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function pctValue(v) {
    const n = toNum(v);
    if (n == null) return null;
    // Excel stores percentages as decimals (0.2435 -> 24.35%)
    const rawStr = String(v == null ? '' : v);
    if (!rawStr.includes('%') && Math.abs(n) <= 1.5) return Math.round(n * 10000) / 100;
    return Math.round(n * 100) / 100;
  }

  function fmtPct(v) {
    const n = pctValue(v);
    return n == null ? '' : n.toFixed(2) + '%';
  }

  function fmtMu(v) {
    const n = toNum(v);
    return n == null ? '' : String(Math.round(n * 100) / 100);
  }

  function detectMonthYear(text) {
    const s = String(text || '').toUpperCase();
    const m = /(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*['’\-\s]*(\d{2,4})/.exec(s);
    if (!m) return { month: 0, year: 0 };
    const month = MONTHS[m[1]] || 0;
    let year = Number(m[2]);
    if (year < 100) year += 2000;
    return { month, year };
  }

  function detectTargetFy(text, month, year) {
    const m = /20(\d{2})\s*[-–]\s*(\d{2,4})/.exec(String(text || ''));
    if (m) return `20${m[1]}-${m[2].slice(-2)}`;
    if (year && month) {
      const fyStart = month >= 4 ? year : year - 1;
      return `${fyStart}-${String(fyStart + 1).slice(-2)}`;
    }
    return '';
  }

  function parseLossWorkbook(XLSX, arrayBuffer, fileName, zonePrefix) {
    const wb = XLSX.read(arrayBuffer, { type: 'array' });
    const zPref = String(zonePrefix || '66').trim();
    const sheetName = wb.SheetNames[0];
    const ws = wb.Sheets[sheetName];
    const grid = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

    let month = 0, year = 0, updateOn = '', targetFy = '';
    const titleBlob = [fileName, sheetName].concat(grid.slice(0, 6).flat().map(String)).join(' ');
    const my = detectMonthYear(titleBlob);
    month = my.month; year = my.year;
    const dtM = /AS ON\s*(\d{2}\.\d{2}\.\d{4})/i.exec(titleBlob);
    if (dtM) updateOn = dtM[1];
    targetFy = detectTargetFy(titleBlob, month, year);

    // Find header row (contains INPUT and DEMAND)
    let hdrIdx = -1;
    for (let r = 0; r < Math.min(grid.length, 12); r++) {
      const joined = (grid[r] || []).map((c) => String(c || '').toUpperCase()).join(' | ');
      if (joined.includes('INPUT') && joined.includes('DEMAND')) { hdrIdx = r; break; }
    }
    if (hdrIdx < 0) throw new Error('Could not find AT&C Loss header row (INPUT / DEMAND).');

    const rawHdr = (grid[hdrIdx] || []).map((c) => String(c || '').replace(/\s+/g, ' ').trim().toUpperCase());
    const nextRow = (grid[hdrIdx + 1] || []).map((c) => String(c || '').replace(/\s+/g, ' ').trim().toUpperCase());
    const isTwoRow11B = nextRow.some((c) => /\bUPTO\b/.test(c)) &&
      rawHdr.some((c) => /COLLECTION\s*EFFICIENCY/.test(c));

    let hdr = rawHdr;
    let dataStart = hdrIdx + 1;
    let iCode = -1, iName = -1, iInput = -1, iDemand = -1, iCollec = -1;
    let iAtc = -1, iDist = -1, iEff = -1, iTgtAtc = -1, iTgtDist = -1;
    const format = isTwoRow11B ? '1.1B' : '1.1A';

    if (isTwoRow11B) {
      dataStart = hdrIdx + 2;
      // Forward-fill merged top-header group labels across empty cells.
      const colCount = Math.max(rawHdr.length, nextRow.length);
      const grp = [];
      let curGrp = '';
      for (let i = 0; i < colCount; i++) {
        if (rawHdr[i]) curGrp = rawHdr[i];
        grp[i] = curGrp;
      }
      iName = rawHdr.findIndex((h) => /DIVISION|CUSTOMER CARE CENTRE|CCC\s*NAME|OFFICE/.test(h));
      iCode = rawHdr.findIndex((h) => /CCC\s*CODE|OFFICE\s*CODE|DIV.*CODE/.test(h));
      if (iCode < 0 && iName >= 0 && !rawHdr[iName + 1]) iCode = iName + 1;
      iInput = rawHdr.findIndex((h) => /INPUT/.test(h));
      iDemand = rawHdr.findIndex((h) => /DEMAND/.test(h));
      iCollec = rawHdr.findIndex((h) => /COLLEC/.test(h) && !/EFF/.test(h));

      for (let i = 0; i < colCount; i++) {
        const g = grp[i] || '';
        const s = nextRow[i] || '';
        if (/TARGET/.test(g)) {
          if (/AT&C/.test(s) && iTgtAtc < 0) iTgtAtc = i;
          if (/DIST/.test(s) && iTgtDist < 0) iTgtDist = i;
        } else if (/CUM\.?\s*AT&C\s*LOSS/.test(g) && s) {
          iAtc = i; // keep last sub-col (current month "Upto ...")
        } else if (/CUM\.?\s*DIST.*LOSS/.test(g) && s) {
          iDist = i;
        } else if (/COLLEC.*EFF/.test(g) && s) {
          iEff = i;
        }
      }
    } else {
      const findIdx = (re) => hdr.findIndex((h) => re.test(h));
      const findLastIdx = (re) => {
        for (let i = hdr.length - 1; i >= 0; i--) if (re.test(hdr[i])) return i;
        return -1;
      };
      iCode = findIdx(/CCC\s*CODE|OFFICE\s*CODE|DIV.*CODE/);
      iName = findIdx(/CUSTOMER CARE CENTRE|CCC\s*NAME|DIVISION|UNIT|OFFICE/);
      iInput = findLastIdx(/INPUT/);
      iDemand = findLastIdx(/DEMAND/);
      iCollec = -1;
      for (let i = hdr.length - 1; i >= 0; i--) {
        if (/COLLEC/.test(hdr[i]) && !/EFF/.test(hdr[i])) { iCollec = i; break; }
      }
      iAtc = findLastIdx(/AT&C\s*LOSS/);
      iDist = findLastIdx(/DIST\.?\s*LOSS/);
      iEff = findLastIdx(/COLL\.?\s*EFF/);
      iTgtAtc = hdr.findIndex((h, idx) => idx < iInput && /AT&C\s*LOSS/.test(h) && !/UPTO/.test(h));
      iTgtDist = hdr.findIndex((h, idx) => idx < iInput && /DIST\.?\s*LOSS/.test(h) && !/UPTO/.test(h));
    }

    if (iInput < 0 || iDemand < 0 || iAtc < 0) {
      throw new Error('Required columns (INPUT, DEMAND, AT&C LOSS) not found.');
    }

    const lossRows = [];
    const targetRows = [];
    const seenOffice = new Set();

    for (let r = dataStart; r < grid.length; r++) {
      const row = grid[r] || [];
      const codeRaw = iCode >= 0 ? String(row[iCode] || '').replace(/\.0+$/, '').trim() : '';
      let nameRaw = iName >= 0 ? String(row[iName] || '').trim() : '';
      if (!nameRaw && isTwoRow11B) nameRaw = String(row[0] || '').trim();
      const upName = nameRaw.toUpperCase();

      let officeLabel = '';
      if (codeRaw && codeRaw.startsWith(zPref)) {
        if (CODE_TO_LOSS_CCC[codeRaw]) {
          officeLabel = CODE_TO_LOSS_CCC[codeRaw];
        } else if (DIV_PREFIX_TO_LABEL[codeRaw]) {
          officeLabel = DIV_PREFIX_TO_LABEL[codeRaw];
        } else if (REG_PREFIX_TO_LABEL[codeRaw]) {
          officeLabel = REG_PREFIX_TO_LABEL[codeRaw];
        } else if (codeRaw.length === 7 && codeRaw.endsWith('0000') && REG_PREFIX_TO_LABEL[codeRaw.slice(0, 3)]) {
          officeLabel = REG_PREFIX_TO_LABEL[codeRaw.slice(0, 3)];
        } else if (codeRaw.length === 7 && codeRaw.endsWith('000') && DIV_PREFIX_TO_LABEL[codeRaw.slice(0, 4)]) {
          officeLabel = DIV_PREFIX_TO_LABEL[codeRaw.slice(0, 4)];
        } else if (codeRaw === zPref || codeRaw === zPref + '00000') {
          officeLabel = 'MALDA ZONE';
        }
      } else if (!codeRaw || iCode < 0) {
        // Fallback name matching for 1.1B Division/Region/Zone rows
        if (/^MALDA\s*ZONE/i.test(upName)) officeLabel = 'MALDA ZONE';
        else if (/^MALDA\s*REGION/i.test(upName)) officeLabel = 'MALDA REGION';
        else if (/UTTAR\s*DINAJPUR|U\/?DINAJPUR|RAIGANJ\s*REGION/i.test(upName)) officeLabel = 'U/DINAJPUR REGION';
        else if (/DAKSHIN\s*DINAJPUR|D\/?DINAJPUR|BALURGHAT\s*REGION/i.test(upName)) officeLabel = 'D/DINAJPUR REGION';
        else {
          for (const lbl of Object.values(DIV_PREFIX_TO_LABEL)) {
            const base = lbl.replace(/\s*Div Total$/i, '').toUpperCase();
            if (upName === base || upName === base + ' DIVISION' || upName === base + ' DIV') {
              officeLabel = lbl;
              break;
            }
          }
        }
      }

      if (!officeLabel || seenOffice.has(officeLabel)) continue;
      const inp = fmtMu(row[iInput]);
      const dem = fmtMu(row[iDemand]);
      const atc = fmtPct(row[iAtc]);
      if (!inp && !dem && !atc) continue;

      seenOffice.add(officeLabel);
      lossRows.push({
        'CCC': officeLabel,
        'CUM. INPUT (MU)': inp,
        'CUM. DEMAND(MU)': dem,
        'CUM. COLLEC. (MU)': iCollec >= 0 ? fmtMu(row[iCollec]) : '',
        'CUM. AT&C LOSS': atc,
        'CUM. DIST. LOSS': iDist >= 0 ? fmtPct(row[iDist]) : '',
        'COLL. EFF.': iEff >= 0 ? fmtPct(row[iEff]) : '',
        'MONTH': String(month || ''),
        'YEAR': String(year || ''),
        'Update On': lossRows.length === 0 ? updateOn : ''
      });

      if (iTgtAtc >= 0) {
        const tAtc = pctValue(row[iTgtAtc]);
        const tDist = iTgtDist >= 0 ? pctValue(row[iTgtDist]) : null;
        if (tAtc != null) {
          targetRows.push({
            office: officeLabel,
            code: codeRaw,
            atcTarget: tAtc,
            tdTarget: tDist
          });
        }
      }
    }

    if (!lossRows.length) {
      throw new Error('No matching zone offices found in this Loss file.');
    }

    return {
      fileName: fileName || '',
      format,
      sheetName,
      month,
      year,
      updateOn,
      targetFy,
      lossRows,
      targetRows
    };
  }

  function csvCell(v) {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function rowsToCsv(rows) {
    const out = [LOSS_CSV_HEADERS.join(',')];
    for (const r of (rows || [])) {
      out.push(LOSS_CSV_HEADERS.map((h) => csvCell(r[h])).join(','));
    }
    return out.join('\n') + '\n';
  }

  function normalizeOfficeName(raw) {
    const s = String(raw || '').trim();
    const up = s.toUpperCase();
    if (up === 'NORTH MALDA DIV TOTAL' || up === 'NORTH MALDA DIVISION' || up === 'NORTH MALDA DIV' || up === 'NORTH MALDA') {
      return 'Chanchal Div Total';
    }
    if (up === 'SOUTH MALDA DIV TOTAL' || up === 'SOUTH MALDA DIVISION' || up === 'SOUTH MALDA DIV' || up === 'SOUTH MALDA') {
      return 'Malda Div Total';
    }
    return s;
  }

  const api = {
    LOSS_CSV_HEADERS,
    CODE_TO_LOSS_CCC,
    DIV_PREFIX_TO_LABEL,
    REG_PREFIX_TO_LABEL,
    normalizeOfficeName,
    parseLossWorkbook,
    rowsToCsv
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MzoLossUpload = api;
})(typeof window !== 'undefined' ? window : this);
