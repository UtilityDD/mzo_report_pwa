/**
 * Google Apps Script Web App for Unbilled Consumers Summary Sheet.
 *
 * Setup (one-time, 2 minutes):
 * 1. Open your Unbilled Google Sheet -> Extensions -> Apps Script.
 * 2. Paste this file and save.
 * 3. Project Settings -> Script Properties -> Add property:
 *      UNBILLED_SECRET = <your random 32+ char secret>
 * 4. Deploy -> New deployment -> Web app:
 *      Execute as: Me
 *      Who has access: Anyone
 * 5. Copy the Web App URL into UNBILLED_SHEET_SCRIPT_URL on your PC when running:
 *      npm run sync:unbilled -- C:\MZO_Exports\unbilled_summary.csv
 */
function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var expected = PropertiesService.getScriptProperties().getProperty('UNBILLED_SECRET') || '';
    if (!expected || String(body.secret || '') !== expected) {
      return jsonOut_({ status: 'error', error: 'Unauthorized' });
    }
    var csv = String(body.csv || '').trim();
    if (!csv) {
      return jsonOut_({ status: 'error', error: 'Missing csv payload' });
    }
    var rows = Utilities.parseCsv(csv);
    if (!rows || rows.length < 2) {
      return jsonOut_({ status: 'error', error: 'CSV has no data rows' });
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var target = String(body.target || 'summary').toLowerCase();
    var sheet;
    if (target === 'detail') {
      sheet = ss.getSheetByName('Detail') || ss.insertSheet('Detail');
    } else {
      sheet = ss.getSheets()[0];
    }
    sheet.clearContents();
    sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);

    return jsonOut_({
      status: 'success',
      target: target,
      sheetName: sheet.getName(),
      gid: sheet.getSheetId(),
      rows: rows.length - 1,
      cols: rows[0].length,
      updatedAt: new Date().toISOString()
    });
  } catch (err) {
    return jsonOut_({ status: 'error', error: String(err && err.message ? err.message : err) });
  }
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
