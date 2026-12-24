/* WBSEDCL Accident Report parser, deduplicator, and old-to-new office code mapper (browser + Node) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MzoAccidentUpload = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var OUT_HEADERS = [
    'VICTIM_ID', 'ACCIDENT_ID', 'VICTIM_STATUS', 'STATUS_DESC', 'STAGE',
    'INJURY_TYPE', 'VICTIM_TYPE', 'VICTIM_NAME', 'AGE', 'CATEGORY',
    'NATURE', 'OUTSOURCED_AGENCY', 'JOB_TYPE', 'SKILLED', 'ESI',
    'OLD_OFFICE_CODE', 'OFFICE_NAME', 'RAW_DIVISION', 'RAW_REGION',
    'REGION', 'DIVISION', 'CCC_UNIT', 'LOCATION',
    'ACCIDENT_DATE', 'YEAR', 'CREATED_ON', 'ACCEPTED_ON',
    'INQ_ASSIGNED_ON', 'INQ_SUBMITTED_ON', 'INQ_ACCEPTED_ON',
    'DISPOSED_ON', 'PAYMENT_ON', 'PENDING_DAYS',
    'VOLT_WORK', 'VOLT_ACC', 'CAUSE', 'ADDL_CAUSE', 'DELAY_REASON',
    'PPE_BELT', 'PPE_HELMET', 'PPE_BOOT', 'PPE_GLOVES', 'PPE_LADDER', 'PPE_GOGGLES',
    'REPORTING_OFFICER', 'OFFICER_CUG', 'AUTHORISED'
  ];

  function cleanStr(v) {
    return String(v == null ? '' : v).replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function normDateIso(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number' && v > 20000 && v < 80000) {
      var utc = new Date(Math.round((v - 25569) * 86400 * 1000));
      if (!isNaN(utc.getTime())) {
        return utc.getUTCFullYear() + '-' + String(utc.getUTCMonth() + 1).padStart(2, '0') + '-' + String(utc.getUTCDate()).padStart(2, '0');
      }
    }
    var s = cleanStr(v);
    if (!s || /^0{2}[./-]0{2}[./-]0{4}$/.test(s)) return '';
    var m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
    if (m) return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
    var m2 = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m2) return m2[1] + '-' + m2[2] + '-' + m2[3];
    return s;
  }

  function classifyStage(statusDesc) {
    var s = cleanStr(statusDesc).toLowerCase();
    if (s.indexOf('accident details saved') !== -1 || s.indexOf('waiting acceptance(accident') !== -1) {
      return 'Incident Acceptance';
    }
    if (s.indexOf('waiting inquiry assignment') !== -1) return 'Inquiry Assignment';
    if (s.indexOf('inquiry running') !== -1) return 'Inquiry Running';
    if (s.indexOf('waiting inquiry acceptance') !== -1) return 'Inquiry Acceptance';
    if (s.indexOf('compensation') !== -1) return 'Compensation';
    if (s.indexOf('payment') !== -1) return 'Payment Processing';
    return statusDesc || 'Other';
  }

  // Maps old C3334*/C3343*/C3346* & new C3661*/C3662*/C3663* office codes/names to canonical hierarchy
  function mapOffice(codeRaw, nameRaw, divRaw, regRaw) {
    var code = cleanStr(codeRaw).toUpperCase();
    var name = cleanStr(nameRaw).toUpperCase();
    var div = cleanStr(divRaw).toUpperCase();
    var reg = cleanStr(regRaw).toUpperCase();

    // Canonical Region
    var region = 'Malda';
    if (/RAIGANJ|UTTAR\s*DINAJPUR|\bUD\b/.test(reg) || /^C3343|^C3662/.test(code)) {
      region = 'Uttar Dinajpur';
    } else if (/BALURGHAT|DAKSHIN\s*DINAJPUR|\bDD\b/.test(reg) || /^C3346|^C3663/.test(code)) {
      region = 'Dakshin Dinajpur';
    } else if (/MALDA/.test(reg) || /^C3334|^C3661/.test(code)) {
      region = 'Malda';
    }

    // Override if division text clearly names Dakshin Dinajpur
    if (/DAKSHIN\s*DINAJPUR|BALURGHAT|BUNIADPUR/.test(div)) region = 'Dakshin Dinajpur';
    else if (/UTTAR\s*DINAJPUR|RAIGANJ|ISLAMPUR/.test(div)) region = 'Uttar Dinajpur';

    // Canonical Division (handling old North Malda split into Chanchal / Gazole)
    var division = '';
    if (/CHANCHAL/.test(div)) division = 'Chanchal';
    else if (/GAZOL|GAJOLE/.test(div)) division = 'Gazole';
    else if (/SOUTH\s*MALDA|MALDA\s*\(D\)|^MALDA\s+DIVISION/.test(div)) division = 'Malda';
    else if (/NORTH\s*MALDA/.test(div)) {
      if (/GAJOL|GAZOL|BAMANGOLA|GURNAGAR|PANDUA|HABIBPUR|OLD\s*MALDA/.test(name)) division = 'Gazole';
      else division = 'Chanchal';
    } else if (/ISLAMPUR/.test(div)) division = 'Islampur';
    else if (/RAIGANJ|UTTAR\s*DINAJPUR/.test(div)) division = 'Raiganj';
    else if (/BUNIADPUR/.test(div)) division = 'Buniadpur';
    else if (/BALURGHAT|DAKSHIN\s*DINAJPUR/.test(div)) division = 'Balurghat';

    // Fallback division from CCC name or prefix
    if (!division) {
      if (/CHANCHAL|BHALUKA|SAMSI|PARANPUR|MALATIPUR|HARISHCHANDRAPUR|RATUA|TULSIHATA/.test(name)) division = 'Chanchal';
      else if (/GAJOL|GAZOL|BAMANGOLA|GURNAGAR|KADUBARI/.test(name)) division = 'Gazole';
      else if (/MALDA|AIHO|MATHURAPUR|GOPALGANJ|KALIACHAK|SUJAPUR|RATHBARI|MOKDUMPUR|BAISHNABNAGAR|NARAYANPUR|MOBARAKPUR|MOTHABARI|MANIKCHAK/.test(name)) division = 'Malda';
      else if (/ISLAMPUR|CHOPRA|DALKHOLA|KARANDIGHI|GOALPOKHAR|CHAKULIA|LODHAN|PANJIPARA|RAMGANJ/.test(name)) division = 'Islampur';
      else if (/RAIGANJ|KALIYAGANJ|ITAHAR|HEMTABAD|TUNIDIGHI|DURGAPUR/.test(name)) division = 'Raiganj';
      else if (/BUNIADPUR|GANGARAMPUR|HARIRAMPUR|KUSHMANDI|KUSMANDI|BANSHIHARI|TAPAN/.test(name)) division = 'Buniadpur';
      else if (/BALURGHAT|KUMARGANJ|HILI|PATIRAM|TRIMOHINI/.test(name)) division = 'Balurghat';
      else if (region === 'Uttar Dinajpur') division = 'Raiganj';
      else if (region === 'Dakshin Dinajpur') division = 'Balurghat';
      else division = 'Malda';
    }

    // Clean unified CCC / Unit name (merges old & new names like "GAJOL CCC" and "GAZOLE CCC")
    var unit = name
      .replace(/^O\/O\s+(SM|DM|RM|DE)\s*/i, '')
      .replace(/\s*\(O&M\)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (/^GAJOL(\s|$)/.test(unit)) unit = unit.replace(/^GAJOL\b/, 'GAZOLE');
    if (/^KUSMANDI(\s|$)/.test(unit)) unit = unit.replace(/^KUSMANDI\b/, 'KUSHMANDI');
    if (/33\s*KV\s*S\/S/i.test(unit)) unit = unit.replace(/33\s*KV\s*S\/S/i, '33kV S/S');
    if (/33\/11\s*KV\s*S\/S/i.test(unit)) unit = unit.replace(/33\/11\s*KV\s*S\/S/i, '33/11kV S/S');
    if (!unit) unit = division + ' Division';

    // Convert to clean Title Case for UI readability (keep CCC, S/S, kV)
    unit = unit.toLowerCase().replace(/\b([a-z])/g, function (m) { return m.toUpperCase(); })
      .replace(/\bCcc\b/g, 'CCC')
      .replace(/\bS\/S\b/gi, 'S/S')
      .replace(/\bKv\b/g, 'kV')
      .replace(/\bRe\b/g, 'RE')
      .replace(/\bHq\b/g, 'HQ');

    return { region: region, division: division, cccUnit: unit };
  }

  function findHeaderIdx(matrix) {
    for (var i = 0; i < Math.min(10, matrix.length); i++) {
      var r = matrix[i] || [];
      var joined = r.map(function (c) { return cleanStr(c).toLowerCase(); });
      if (joined.indexOf('victim id') !== -1 && joined.indexOf('accident id') !== -1) {
        return { idx: i, cols: joined };
      }
    }
    return null;
  }

  function parseMatrix(matrix, fileName) {
    if (!Array.isArray(matrix) || !matrix.length) return [];
    var hdr = findHeaderIdx(matrix);
    if (!hdr) return [];
    var idx = function (candidates) {
      for (var c = 0; c < candidates.length; c++) {
        var pos = hdr.cols.indexOf(candidates[c].toLowerCase());
        if (pos !== -1) return pos;
      }
      return -1;
    };

    var iVid = idx(['victim id']);
    var iAid = idx(['accident id']);
    var iVst = idx(['victim status']);
    var iSdesc = idx(['status description']);
    var iInj = idx(['type of injury']);
    var iVtype = idx(['type of victim']);
    var iName = idx(['name of victim']);
    var iAge = idx(['age of victim']);
    var iCat = idx(['category of victim']);
    var iNat = idx(['nature of injury']);
    var iAgency = idx(['name of outsourced agency']);
    var iJob = idx(['type of job performed']);
    var iSkilled = idx(['skilled or not']);
    var iEsi = idx(['coverage under esi or not']);
    var iBelt = idx(['safety belt']);
    var iHelm = idx(['helmet']);
    var iBoot = idx(['gum boot']);
    var iGlov = idx(['gloves']);
    var iLad = idx(['ladder']);
    var iGog = idx(['safety goggles']);
    var iOff = idx(['incident submitted by (reporting officer', 'incident submitted by (reporting officer)']);
    var iCug = idx(['cug no of reporting officer']);
    var iAuth = idx(['authorised or not']);
    var iCode = idx(['code of ccc/ substation/ re project']);
    var iCname = idx(['name of ccc/ substation/ re project']);
    var iDiv = idx(['name of division / re project']);
    var iReg = idx(['name of the region']);
    var iLoc = idx(['accident location']);
    var iAccDt = idx(['date of accident']);
    var iCrDt = idx(['incident created on']);
    var iVolW = idx(['working system in voltage class']);
    var iVolA = idx(['accident in voltage class']);
    var iCause = idx(['cause of accident']);
    var iAddl = idx(['addl. casue of accident', 'addl. cause of accident']);
    var iDelay = idx(['reason of delay submit']);
    var iIncAcc = idx(['incident accepted on']);
    var iInqAsg = idx(['inquiry assigned on']);
    var iInqSub = idx(['inquiry submitted on']);
    var iInqAcc = idx(['inquiry accepted on']);
    var iDisp = idx(['incident disposed on']);
    var iPay = idx(['payment released on']);
    var iPend = idx(['pending since last status change(days)']);

    var out = [];
    for (var r = hdr.idx + 1; r < matrix.length; r++) {
      var row = matrix[r] || [];
      var vid = iVid >= 0 ? cleanStr(row[iVid]) : '';
      var aid = iAid >= 0 ? cleanStr(row[iAid]) : '';
      if (!vid && !aid) continue;
      var sDesc = iSdesc >= 0 ? cleanStr(row[iSdesc]) : '';
      var rawCode = iCode >= 0 ? cleanStr(row[iCode]) : '';
      var rawName = iCname >= 0 ? cleanStr(row[iCname]) : '';
      var rawDiv = iDiv >= 0 ? cleanStr(row[iDiv]) : '';
      var rawReg = iReg >= 0 ? cleanStr(row[iReg]) : '';
      var mapped = mapOffice(rawCode, rawName, rawDiv, rawReg);
      var accIso = iAccDt >= 0 ? normDateIso(row[iAccDt]) : '';
      var yr = accIso && /^\d{4}/.test(accIso) ? accIso.slice(0, 4) : '';
      var pendNum = iPend >= 0 && row[iPend] !== '' && !isNaN(Number(row[iPend])) ? Math.max(0, Math.round(Number(row[iPend]))) : 0;

      out.push({
        VICTIM_ID: vid || (aid + '-' + r),
        ACCIDENT_ID: aid,
        VICTIM_STATUS: iVst >= 0 ? cleanStr(row[iVst]) : '',
        STATUS_DESC: sDesc,
        STAGE: classifyStage(sDesc),
        INJURY_TYPE: iInj >= 0 ? cleanStr(row[iInj]) : '',
        VICTIM_TYPE: iVtype >= 0 ? cleanStr(row[iVtype]) : 'Human',
        VICTIM_NAME: iName >= 0 ? cleanStr(row[iName]) : '',
        AGE: iAge >= 0 ? cleanStr(row[iAge]) : '',
        CATEGORY: iCat >= 0 ? cleanStr(row[iCat]) : '',
        NATURE: iNat >= 0 ? cleanStr(row[iNat]) : '',
        OUTSOURCED_AGENCY: iAgency >= 0 ? cleanStr(row[iAgency]) : '',
        JOB_TYPE: iJob >= 0 ? cleanStr(row[iJob]) : '',
        SKILLED: iSkilled >= 0 ? cleanStr(row[iSkilled]) : '',
        ESI: iEsi >= 0 ? cleanStr(row[iEsi]) : '',
        OLD_OFFICE_CODE: rawCode,
        OFFICE_NAME: rawName,
        RAW_DIVISION: rawDiv,
        RAW_REGION: rawReg,
        REGION: mapped.region,
        DIVISION: mapped.division,
        CCC_UNIT: mapped.cccUnit,
        LOCATION: iLoc >= 0 ? cleanStr(row[iLoc]) : '',
        ACCIDENT_DATE: accIso,
        YEAR: yr,
        CREATED_ON: iCrDt >= 0 ? normDateIso(row[iCrDt]) : '',
        ACCEPTED_ON: iIncAcc >= 0 ? normDateIso(row[iIncAcc]) : '',
        INQ_ASSIGNED_ON: iInqAsg >= 0 ? normDateIso(row[iInqAsg]) : '',
        INQ_SUBMITTED_ON: iInqSub >= 0 ? normDateIso(row[iInqSub]) : '',
        INQ_ACCEPTED_ON: iInqAcc >= 0 ? normDateIso(row[iInqAcc]) : '',
        DISPOSED_ON: iDisp >= 0 ? normDateIso(row[iDisp]) : '',
        PAYMENT_ON: iPay >= 0 ? normDateIso(row[iPay]) : '',
        PENDING_DAYS: pendNum,
        VOLT_WORK: iVolW >= 0 ? cleanStr(row[iVolW]) : '',
        VOLT_ACC: iVolA >= 0 ? cleanStr(row[iVolA]) : '',
        CAUSE: iCause >= 0 ? cleanStr(row[iCause]) : '',
        ADDL_CAUSE: iAddl >= 0 ? cleanStr(row[iAddl]) : '',
        DELAY_REASON: iDelay >= 0 ? cleanStr(row[iDelay]) : '',
        PPE_BELT: iBelt >= 0 ? cleanStr(row[iBelt]) : '',
        PPE_HELMET: iHelm >= 0 ? cleanStr(row[iHelm]) : '',
        PPE_BOOT: iBoot >= 0 ? cleanStr(row[iBoot]) : '',
        PPE_GLOVES: iGlov >= 0 ? cleanStr(row[iGlov]) : '',
        PPE_LADDER: iLad >= 0 ? cleanStr(row[iLad]) : '',
        PPE_GOGGLES: iGog >= 0 ? cleanStr(row[iGog]) : '',
        REPORTING_OFFICER: iOff >= 0 ? cleanStr(row[iOff]) : '',
        OFFICER_CUG: iCug >= 0 ? cleanStr(row[iCug]) : '',
        AUTHORISED: iAuth >= 0 ? cleanStr(row[iAuth]) : ''
      });
    }
    return out;
  }

  function mergeAndDeduplicate(rowArrays) {
    var byVid = new Map();
    var totalRead = 0;
    (rowArrays || []).forEach(function (arr) {
      if (!Array.isArray(arr)) return;
      totalRead += arr.length;
      arr.forEach(function (r) {
        if (!r || !r.VICTIM_ID) return;
        byVid.set(r.VICTIM_ID, r);
      });
    });
    var rows = Array.from(byVid.values());
    rows.sort(function (a, b) { return (b.PENDING_DAYS || 0) - (a.PENDING_DAYS || 0); });
    return {
      rows: rows,
      totalRead: totalRead,
      uniqueVictims: rows.length,
      reportDate: new Date().toISOString().slice(0, 10)
    };
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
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
    mapOffice: mapOffice,
    classifyStage: classifyStage,
    parseMatrix: parseMatrix,
    mergeAndDeduplicate: mergeAndDeduplicate,
    buildCsv: buildCsv
  };
});
