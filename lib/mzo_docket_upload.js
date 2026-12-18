(function (root) {
  'use strict';
  const headers = 'Divn_code ccc_code ccc_name doc_no con_id PARTY_NAME Mob_No addr prob_type DESCRIPTION doc_crn_dt'.split(' ');
  const maxBytes = 3500000;

  function parse(text) {
    const s = text.replace(/^\uFEFF/, '');
    const sep = s.split(/\r?\n/, 1)[0].includes('\t') ? '\t' : ',';
    const rows = [];
    let field = '', row = [], quoted = false, closed = false;
    for (let i = 0; i <= s.length; i++) {
      const ch = i === s.length ? '\n' : s[i];
      if (quoted) {
        if (ch !== '"') field += ch;
        else if (s[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closed = true; }
      } else if (ch === sep || ch === '\n' || ch === '\r') {
        row.push(field.trim().replace(/[\r\n\t]+/g, ' '));
        field = '';
        closed = false;
        if (ch !== sep) {
          if (row.some(Boolean)) rows.push(row);
          row = [];
        }
      } else if (ch === '"' && !field && !closed) quoted = true;
      else if (closed || ch === '"') throw Error('Invalid quoting near record ' + (rows.length + 1));
      else field += ch;
    }
    if (quoted) throw Error('Incomplete quoted field at end of file.');
    return rows;
  }

  function normalizeDate(value) {
    const m = /^(\d{1,2})[-/]([a-z]{3}|\d{1,2})[-/](\d{4}) (\d{1,2}):(\d\d):(\d\d)$/i.exec(value);
    if (!m) return '';
    const month = Number(m[2]) || 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m[2].toUpperCase()) + 1;
    const day = +m[1], year = +m[3];
    if (!month || month > 12 || !day || day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
        year < 1900 || +m[4] > 23 || +m[5] > 59 || +m[6] > 59) return '';
    return [m[1], month, year].map(n => String(n).padStart(2, '0')).join('/') + ' ' + m[4].padStart(2, '0') + ':' + m[5] + ':' + m[6];
  }

  function validate(text, reportDate, allowed) {
    if (typeof text !== 'string' || !text || new TextEncoder().encode(text).length > maxBytes) throw Error('Choose a CSV up to 3.5 MB.');
    if (/[\0\uFFFD]/.test(text)) throw Error('Save the export as UTF-8 CSV.');
    const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d\d-\d\d$/.test(reportDate) || !Number.isFinite(Date.parse(reportDate)) ||
        new Date(reportDate).toISOString().slice(0, 10) !== reportDate || reportDate > today) throw Error('Choose a valid report date through today.');
    const rows = parse(text);
    const head = (rows.shift() || []).map(v => v.toLowerCase());
    const order = headers.map(k => head.indexOf(k.toLowerCase()));
    if (head.length !== headers.length || order.includes(-1)) throw Error('Expected the 11 Docket export columns.');
    if (!rows.length) throw Error('No Docket records found.');
    const ids = new Set(), offices = new Set(), codes = new Set(allowed);
    let rejected = 0, reason = '';
    const valid = [];
    for (const fields of rows) {
      const r = order.map(i => fields[i] || '');
      r[10] = normalizeDate(r[10]);
      const iso = r[10].slice(0, 10).split('/').reverse().join('-');
      let error = '';
      if (fields.length !== headers.length || !/^\d+$/.test(r[3]) || !/^\d+$/.test(r[4]) || !r[8]) error = 'Invalid columns, docket, consumer ID or problem type';
      else if (!codes.has(r[1]) || r[0] !== r[1].slice(0, 4)) error = 'Unrecognized or out-of-scope office';
      else if (ids.has(r[3])) error = 'Duplicate docket number';
      else if (!r[10] || iso > reportDate) error = 'Invalid creation date or later than report date';
      else if (r.some(v => /[<>]/.test(v))) error = 'Unexpected markup';
      if (error) { rejected++; reason = reason || error; continue; }
      ids.add(r[3]);
      offices.add(r[1]);
      valid.push(r);
    }
    if (rejected) throw Error(rows.length + ' read, ' + valid.length + ' valid, ' + rejected + ' rejected. ' + reason + '. Nothing published.');
    return { rows: valid, offices: offices.size };
  }

  function csv(rows) {
    return headers.join(',') + '\n' + rows.map(r => r.map(v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v).join(',')).join('\n') + '\n';
  }
  const api = { headers, maxBytes, validate, csv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MzoDocketUpload = api;
})(this);
