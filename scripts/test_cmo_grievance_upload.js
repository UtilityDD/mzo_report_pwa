'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const headers = require('../lib/mzo_cmo_upload').HEADERS;
const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'cmo_grievance_upload.gs'), 'utf8');

function harness() {
  const rows = [
    headers.slice().concat(['Name', 'Phone', 'Pending With', 'Report Date']),
    ['old applicant', 'old received', 'old block', 'old ward', 'old PS', 'old district',
      'old category', 'old description', 'old status', 'old assign', 'old ATN', 'old remarks',
      'name formula', 'phone formula', 'pending formula', 'manual report date'],
    ['old applicant 2', 'old received 2', 'old block 2', 'old ward 2', 'old PS 2', 'old district 2',
      'old category 2', 'old description 2', 'old status 2', 'old assign 2', 'old ATN 2', 'old remarks 2',
      'name result 2', 'phone result 2', 'pending result 2', 'manual report date 2']
  ];
  const sheet4 = [['output tab stays unchanged']];
  const writes = [];
  const openedSpreadsheetIds = [];
  const sheet = {
    getLastRow: () => rows.length,
    getRange: (startRow, startColumn, rowCount, columnCount) => {
      const startOffset = startColumn - 1;
      return {
        getValues: () => rows.slice(startRow - 1, startRow - 1 + rowCount).map((row) => {
          const copy = row.slice(startOffset, startOffset + columnCount);
          while (copy.length < columnCount) copy.push('');
          return copy;
        }),
        setValues: (values) => {
          writes.push({ kind: 'set', startRow, startColumn, rowCount, columnCount });
          values.forEach((value, rowOffset) => {
            const rowIndex = startRow - 1 + rowOffset;
            const row = rows[rowIndex] ? rows[rowIndex].slice() : [];
            value.forEach((cell, columnOffset) => { row[startOffset + columnOffset] = cell; });
            rows[rowIndex] = row;
          });
        },
        clearContent: () => {
          writes.push({ kind: 'clear', startRow, startColumn, rowCount, columnCount });
          for (let rowOffset = 0; rowOffset < rowCount; rowOffset++) {
            const rowIndex = startRow - 1 + rowOffset;
            const row = rows[rowIndex] ? rows[rowIndex].slice() : [];
            for (let columnOffset = 0; columnOffset < columnCount; columnOffset++) {
              row[startOffset + columnOffset] = '';
            }
            rows[rowIndex] = row;
          }
        }
      };
    }
  };
  const context = {
    console: { error: () => {} },
    SpreadsheetApp: {
      openById: (spreadsheetId) => {
        openedSpreadsheetIds.push(spreadsheetId);
        return {
          getId: () => '1YX6aIUgMhlDN46Q031APTlu4J4vHRTH2-vbyJCfCS-s',
          getSheetByName: (name) => name === 'Sheet1' ? sheet : null
        };
      },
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
  return {
    context: context,
    rows: rows,
    sheet4: sheet4,
    writes: writes,
    openedSpreadsheetIds: openedSpreadsheetIds
  };
}

function request(context, payload) {
  const output = context.doPost({ postData: { contents: JSON.stringify(payload) } });
  return JSON.parse(output.text);
}

const payload = {
  action: 'replaceRaw',
  spreadsheetId: '1YX6aIUgMhlDN46Q031APTlu4J4vHRTH2-vbyJCfCS-s',
  sheetName: 'Sheet1',
  firstDataRow: 2,
  secret: 'test-secret-with-at-least-32-characters',
  headers: headers.slice(),
  rows: [['Test Applicant\n123', '2026-12-12T10:00:00.000Z', 'Block', 'Ward', 'PS',
    'District', 'Category', '=1+1', 'Pending', 'Office', 'ATN', 'Remarks']]
};

const test = harness();
const result = request(test.context, payload);
assert.deepStrictEqual(result, { status: 'success', rowsReplaced: 1, rowsCleared: 1, reportDate: '' });
assert.deepStrictEqual(test.openedSpreadsheetIds, ['1YX6aIUgMhlDN46Q031APTlu4J4vHRTH2-vbyJCfCS-s']);
assert.deepStrictEqual(test.writes, [
  { kind: 'set', startRow: 2, startColumn: 1, rowCount: 1, columnCount: 12 },
  { kind: 'clear', startRow: 3, startColumn: 1, rowCount: 1, columnCount: 12 }
]);
assert.deepStrictEqual(test.rows[0], headers.concat(['Name', 'Phone', 'Pending With', 'Report Date']));
assert.strictEqual(test.rows[1][0], 'Test Applicant\n123');
assert.strictEqual(test.rows[1][1].toISOString(), '2026-12-12T10:00:00.000Z');
assert.strictEqual(test.rows[1][7], "'=1+1");
assert.deepStrictEqual(test.rows[1].slice(12), ['name formula', 'phone formula', 'pending formula', 'manual report date']);
assert.deepStrictEqual(test.rows[2].slice(0, 12), new Array(12).fill(''));
assert.deepStrictEqual(test.rows[2].slice(12), ['name result 2', 'phone result 2', 'pending result 2', 'manual report date 2']);
assert.deepStrictEqual(test.sheet4, [['output tab stays unchanged']]);

const dated = harness();
const datedPayload = Object.assign({}, payload, { reportDate: '2026-12-13' });
const datedResult = request(dated.context, datedPayload);
assert.deepStrictEqual(datedResult, {
  status: 'success',
  rowsReplaced: 1,
  rowsCleared: 1,
  reportDate: '2026-12-13'
});
assert.deepStrictEqual(dated.writes, [
  { kind: 'set', startRow: 2, startColumn: 1, rowCount: 1, columnCount: 12 },
  { kind: 'clear', startRow: 3, startColumn: 1, rowCount: 1, columnCount: 12 },
  { kind: 'set', startRow: 2, startColumn: 16, rowCount: 1, columnCount: 1 }
]);
assert.strictEqual(dated.rows[1][15].toISOString(), '2026-12-13T00:00:00.000Z');
assert.deepStrictEqual(dated.rows[1].slice(12, 15), ['name formula', 'phone formula', 'pending formula']);
assert.strictEqual(dated.rows[2][15], 'manual report date 2');

const invalidDate = harness();
assert.strictEqual(
  request(invalidDate.context, Object.assign({}, payload, { reportDate: '2026-02-30' })).status,
  'error'
);
assert.deepStrictEqual(invalidDate.writes, []);

const unauthorized = harness();
const badSecret = Object.assign({}, payload, { secret: 'wrong-secret' });
assert.strictEqual(request(unauthorized.context, badSecret).status, 'error');
assert.deepStrictEqual(unauthorized.writes, []);

const wrongTarget = harness();
const badTab = Object.assign({}, payload, { sheetName: 'Sheet4' });
assert.strictEqual(request(wrongTarget.context, badTab).status, 'error');
assert.deepStrictEqual(wrongTarget.writes, []);

console.log('CMO grievance upload tests passed');
