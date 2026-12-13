const CMO_UPLOAD_SPREADSHEET_ID = '1YX6aIUgMhlDN46Q031APTlu4J4vHRTH2-vbyJCfCS-s';
const CMO_UPLOAD_TAB = 'Sheet1';
const CMO_UPLOAD_FIRST_ROW = 2;
const CMO_UPLOAD_COLUMN_COUNT = 12;
const CMO_UPLOAD_REPORT_DATE_COLUMN = 16;
const CMO_UPLOAD_HEADERS = [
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
];

function doPost(e) {
  let payload;
  try {
    payload = JSON.parse(e && e.postData && e.postData.contents ? e.postData.contents : '');
    const reportDate = validateRequest_(payload);
    return replaceRawRows_(payload, reportDate);
  } catch (error) {
    console.error('[CMO upload] ' + error.message);
    return jsonResponse_({ status: 'error', message: error.message });
  }
}

function validateRequest_(payload) {
  const expectedSecret = PropertiesService.getScriptProperties().getProperty('CMO_UPLOAD_SHARED_SECRET');
  if (!expectedSecret || expectedSecret.length < 32) {
    throw new Error('The CMO upload secret is not configured in Apps Script.');
  }
  if (!payload || payload.secret !== expectedSecret) {
    throw new Error('The CMO upload request is not authorized.');
  }
  if (payload.action !== 'replaceRaw' ||
      payload.spreadsheetId !== CMO_UPLOAD_SPREADSHEET_ID ||
      payload.sheetName !== CMO_UPLOAD_TAB ||
      Number(payload.firstDataRow) !== CMO_UPLOAD_FIRST_ROW) {
    throw new Error('The CMO upload target does not match the configured raw sheet.');
  }
  if (!Array.isArray(payload.headers) ||
      payload.headers.length !== CMO_UPLOAD_COLUMN_COUNT ||
      CMO_UPLOAD_HEADERS.some(function (header, index) {
        return payload.headers[index] !== header;
      })) {
    throw new Error('The CMO upload columns do not match the raw register.');
  }
  if (!Array.isArray(payload.rows) || payload.rows.length < 1 || payload.rows.length > 20000) {
    throw new Error('The CMO upload must contain between 1 and 20000 data rows.');
  }
  payload.rows.forEach(function (row) {
    if (!Array.isArray(row) || row.length !== CMO_UPLOAD_COLUMN_COUNT ||
        row.some(function (value) {
          return value !== '' && typeof value !== 'string' &&
            typeof value !== 'number' && typeof value !== 'boolean';
        })) {
      throw new Error('A CMO data row has an invalid value or column count.');
    }
  });
  return reportDateValue_(payload.reportDate);
}

function reportDateValue_(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('The report date must use YYYY-MM-DD format.');
  }
  const date = new Date(value + 'T00:00:00.000Z');
  if (isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error('The report date is invalid.');
  }
  return date;
}

function replaceRawRows_(payload, reportDate) {
  const spreadsheet = SpreadsheetApp.openById(CMO_UPLOAD_SPREADSHEET_ID);
  if (!spreadsheet || spreadsheet.getId() !== CMO_UPLOAD_SPREADSHEET_ID) {
    throw new Error('The configured CMO spreadsheet is not available.');
  }
  const sheet = spreadsheet.getSheetByName(CMO_UPLOAD_TAB);
  if (!sheet) throw new Error('The CMO raw tab Sheet1 was not found.');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('Another CMO upload is in progress. Try again shortly.');
  try {
    const oldCount = Math.max(0, sheet.getLastRow() - CMO_UPLOAD_FIRST_ROW + 1);
    const oldValues = oldCount
      ? sheet.getRange(CMO_UPLOAD_FIRST_ROW, 1, oldCount, CMO_UPLOAD_COLUMN_COUNT).getValues()
      : [];
    const newValues = payload.rows.map(function (row) {
      return row.map(function (value, index) { return safeCell_(value, index); });
    });
    const oldReportDates = reportDate
      ? sheet.getRange(CMO_UPLOAD_FIRST_ROW, CMO_UPLOAD_REPORT_DATE_COLUMN, newValues.length, 1).getValues()
      : [];

    try {
      sheet.getRange(CMO_UPLOAD_FIRST_ROW, 1, newValues.length, CMO_UPLOAD_COLUMN_COUNT).setValues(newValues);
      if (oldCount > newValues.length) {
        sheet.getRange(
          CMO_UPLOAD_FIRST_ROW + newValues.length,
          1,
          oldCount - newValues.length,
          CMO_UPLOAD_COLUMN_COUNT
        ).clearContent();
      }
      if (reportDate) {
        sheet.getRange(
          CMO_UPLOAD_FIRST_ROW,
          CMO_UPLOAD_REPORT_DATE_COLUMN,
          newValues.length,
          1
        ).setValues(newValues.map(function () { return [reportDate]; }));
      }
      SpreadsheetApp.flush();
    } catch (writeError) {
      try {
        if (oldCount) {
          sheet.getRange(CMO_UPLOAD_FIRST_ROW, 1, oldCount, CMO_UPLOAD_COLUMN_COUNT).setValues(oldValues);
        }
        if (newValues.length > oldCount) {
          sheet.getRange(
            CMO_UPLOAD_FIRST_ROW + oldCount,
            1,
            newValues.length - oldCount,
            CMO_UPLOAD_COLUMN_COUNT
          ).clearContent();
        }
        if (oldReportDates.length) {
          sheet.getRange(
            CMO_UPLOAD_FIRST_ROW,
            CMO_UPLOAD_REPORT_DATE_COLUMN,
            oldReportDates.length,
            1
          ).setValues(oldReportDates);
        }
        SpreadsheetApp.flush();
      } catch (restoreError) {
        console.error('[CMO upload] Previous raw rows could not be fully restored: ' + restoreError.message);
        throw new Error('Replacement failed and the previous rows could not be fully restored. Check Sheet1 before retrying.');
      }
      throw new Error('Replacement failed; the previous raw rows were restored.');
    }

    return jsonResponse_({
      status: 'success',
      rowsReplaced: newValues.length,
      rowsCleared: Math.max(0, oldCount - newValues.length),
      reportDate: reportDate ? payload.reportDate : ''
    });
  } finally {
    lock.releaseLock();
  }
}

function safeCell_(value, columnIndex) {
  if (value === '') return '';
  if (columnIndex === 1 && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(T|$)/.test(value)) {
    const date = new Date(value);
    if (isNaN(date.getTime())) throw new Error('The CMO file contains an invalid received date.');
    return date;
  }
  if (typeof value === 'string' && /^[\s]*[=+\-@]/.test(value)) return "'" + value;
  return value;
}

function jsonResponse_(body) {
  return ContentService.createTextOutput(JSON.stringify(body))
    .setMimeType(ContentService.MimeType.JSON);
}
