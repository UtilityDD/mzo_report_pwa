'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const headers = require('../lib/mzo_cmo_upload').HEADERS;
const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'cmo_grievance_upload.gs'), 'utf8');

function harness() {
  const rows = [
    ['CMO title'],
    ['formula row', '=SUM(A4:A5)'],
    headers.slice(),
    ['old row 1'],
    ['old row 2']
  ];
  const sheet4 = [['output tab stays unchanged']];
  const writes = [];
  const sheet = {
    getLastRow: () => rows.length,
    getRange: (startRow, startColumn, rowCount, columnCount) => ({
      getValues: () => rows.slice(startRow - 1, startRow - 1 + rowCount).map((row) => {
        const copy = row.slice(0, columnCount);
        while (copy.length < columnCount) copy.push('');
        return copy;
      }),
      setValues: (values) => {
        writes.push({ kind: 'set', startRow, startColumn, rowCount, columnCount });
        values.forEach((value, offset) => { rows[startRow - 1 + offset] = value.slice(); });
      },
      clearContent: () => {
        writes.push({ kind: 'clear', startRow, startColumn, rowCount, columnCount });
        for (let i = 0; i < rowCount; i++) rows[startRow - 1 + i] = new Array(columnCount).fill('');
      }
    })
  };
  const context = {
    console: { error: () => {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getId: () => '1YX6aIUgMhlDN46Q031APTlu4JvHRTH2-vbyJCfCS-s',
        getSheetByName: (name) => name === 'Sheet1' ? sheet : null
      }),
      flush: () => {}
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: () => 'test-secret-with-at-least-32-characters' })
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => ({ text: text, setMimeType: function () { return this; } })
    }
  };
  vm.runInNewContext(source, context);
  return { context: context, rows: rows, sheet4: sheet4, writes: writes };
}

function request(context, payload) {
  const output = context.doPost({ postData: { contents: JSON.stringify(payload) } });
  return JSON.parse(output.text);
}

const payload = {
  action: 'replaceRaw',
  spreadsheetId: '1YX6aIUgMhlDN46Q031APTlu4JvHRTH2-vbyJCfCS-s',
  sheetName: 'Sheet1',
  firstDataRow: 4,
  secret: 'test-secret-with-at-least-32-characters',
  headers: headers.slice(),
  rows: [['1', 'Test Applicant', '2026-12-12T10:00:00.000Z', 'Block', 'Ward', 'PS',
    'District', 'Category', '=1+1', 'Pending', 'Office', 'ATN', 'Remarks']]
};

const test = harness();
const result = request(test.context, payload);
assert.deepStrictEqual(result, { status: 'success', rowsReplaced: 1, rowsCleared: 1 });
assert.deepStrictEqual(test.writes, [
  { kind: 'set', startRow: 4, startColumn: 1, rowCount: 1, columnCount: 13 },
  { kind: 'clear', startRow: 5, startColumn: 1, rowCount: 1, columnCount: 13 }
]);
assert.strictEqual(test.rows[0][0], 'CMO title');
assert.strictEqual(test.rows[1][1], '=SUM(A4:A5)');
assert.deepStrictEqual(test.rows[2], headers);
assert.strictEqual(test.rows[3][1], 'Test Applicant');
assert.strictEqual(test.rows[3][2].toISOString(), '2026-12-12T10:00:00.000Z');
assert.strictEqual(test.rows[3][8], "'=1+1");
assert.deepStrictEqual(test.sheet4, [['output tab stays unchanged']]);

const unauthorized = harness();
const badSecret = Object.assign({}, payload, { secret: 'wrong-secret' });
assert.strictEqual(request(unauthorized.context, badSecret).status, 'error');
assert.deepStrictEqual(unauthorized.writes, []);

const wrongTarget = harness();
const badTab = Object.assign({}, payload, { sheetName: 'Sheet4' });
assert.strictEqual(request(wrongTarget.context, badTab).status, 'error');
assert.deepStrictEqual(wrongTarget.writes, []);

console.log('CMO grievance upload tests passed');
