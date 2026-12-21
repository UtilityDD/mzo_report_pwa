'use strict';

/**
 * Synthetic workbook fixtures for NSC, stock, and defective-meter parsing.
 * No live consumer rows. Also checks that server.js boots and that multer
 * 2.x still accepts the upload extensions used by the stock route.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(24).toString('hex');

const root = path.join(__dirname, '..');
const XLSX = require('xlsx');
global.XLSX = XLSX;

const { processNscWorkbook, publishedFromCsv: nscPublishedFromCsv } = require('../lib/nsc_pipeline');
const { processStockWorkbook, publishedFromCsv: stockPublishedFromCsv } = require('../lib/stock_pipeline');

function readFixture(name) {
    return fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
}

function loadBrowserScript(rel) {
    vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel });
}

function workbookFromCsv(csvText, sheetName) {
    // Keep every cell as text. A normal SheetJS write would turn 02/11/2026
    // into an Excel serial, which is a different (also valid) upload shape.
    const parsed = XLSX.read(csvText, { type: 'string', raw: true });
    const aoa = XLSX.utils.sheet_to_json(parsed.Sheets[parsed.SheetNames[0]], {
        header: 1,
        raw: true,
        defval: ''
    });
    const sheet = {};
    let maxCol = 0;
    aoa.forEach((row, r) => {
        row.forEach((val, c) => {
            sheet[XLSX.utils.encode_cell({ r: r, c: c })] = { t: 's', v: val == null ? '' : String(val) };
            if (c > maxCol) maxCol = c;
        });
    });
    sheet['!ref'] = XLSX.utils.encode_range({
        s: { r: 0, c: 0 },
        e: { r: Math.max(aoa.length - 1, 0), c: maxCol }
    });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, sheetName || 'Sheet1');
    return workbook;
}

function excelSerial(year, month, day) {
    const utc = Date.UTC(year, month - 1, day);
    const epoch = Date.UTC(1899, 11, 30);
    return Math.round((utc - epoch) / 86400000);
}

function writeBook(workbook, bookType) {
    return XLSX.write(workbook, { type: 'buffer', bookType: bookType });
}

function asArray(buffer) {
    return Uint8Array.from(buffer);
}

function listen(server) {
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
}

function close(server) {
    return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
    });
}

async function postFile(port, urlPath, filename, bytes) {
    const form = new FormData();
    form.append('file', new Blob([bytes]), filename);
    const res = await fetch('http://127.0.0.1:' + port + urlPath, { method: 'POST', body: form });
    const text = await res.text();
    return { status: res.status, body: text };
}

function assertNsc(result, label) {
    assert.strictEqual(result.published.length, 1, label + ' published count');
    assert.strictEqual(result.withheld.length, 1, label + ' withheld count');
    assert.strictEqual(result.stats.skippedBlank, 1, label + ' blank appl');
    assert.strictEqual(result.stats.skippedDup, 1, label + ' duplicate appl');
    const row = result.published[0];
    assert.strictEqual(row.APPL_NO, 'APPL-SAMPLE-1');
    assert.strictEqual(row.NAME, 'Sample Applicant Duplicate');
    assert.strictEqual(row.DIVN_NAME, 'Malda');
    assert.strictEqual(row.REGION, 'Malda');
    assert.strictEqual(row.SUPP_OFF, 'Sample Office');
    assert.strictEqual(row.CCC_CODE, '6611108');
    assert.strictEqual(row.SCN_STATUS, 'Working');
    assert.strictEqual(row.PoleNonPole, 'Non Pole Case');
    assert.strictEqual(row.TODAY, '01/12/2026');
    assert.strictEqual(row.DelayRange, '16-30 Day');
    assert.strictEqual(row.COLL_DATE, '02/11/2026');
    const held = result.withheld[0];
    assert.strictEqual(held.APPL_NO, 'APPL-SAMPLE-2');
    assert.strictEqual(held.NAME, 'Sample Withheld');
    assert.strictEqual(held.REGION, 'Uttar Dinajpur');
    assert.strictEqual(held.DIVN_NAME, 'Raiganj');
}

function assertStock(result, label) {
    assert.strictEqual(result.published.length, 2, label + ' published count');
    assert.strictEqual(result.stats.skippedRows, 1, label + ' skipped row');
    assert.strictEqual(result.reportDateUsed, '01/12/2026');
    const local = result.published.find((row) => row.Material === '113020641');
    const central = result.published.find((row) => row.Material === '101011011');
    assert.ok(local, label + ' local material');
    assert.strictEqual(local.Category, 'LOCAL');
    assert.strictEqual(local['Material Description'], 'Sample Conductor');
    assert.strictEqual(local.Unrestricted, '12');
    assert.strictEqual(local.Date, '12/1/2026');
    assert.ok(central, label + ' central material');
    assert.strictEqual(central.Category, 'CENTRAL');
    assert.strictEqual(central.Unrestricted, '1250');
    assert.strictEqual(central['Name 1'], 'Other Store');
}

async function testParsing() {
    assert.strictEqual(XLSX.version, '0.20.3');

    const nscCsv = readFixture('nsc_sample.csv');
    const nscBook = workbookFromCsv(nscCsv, 'Malda PNSC');
    const nscXlsx = writeBook(nscBook, 'xlsx');
    const nscXlsb = writeBook(nscBook, 'xlsb');
    const nscOpts = { reportDate: '2026-12-01' };
    const fromXlsx = processNscWorkbook(nscXlsx, 'Malda_PNSC_01-12-2026.xlsx', nscOpts);
    const fromXlsb = processNscWorkbook(nscXlsb, 'Malda_PNSC_01-12-2026.xlsb', nscOpts);
    const fromCsv = processNscWorkbook(Buffer.from(nscCsv, 'utf8'), 'nsc_sample.csv', nscOpts);
    assertNsc(fromXlsx, 'server xlsx');
    assertNsc(fromXlsb, 'server xlsb');
    assertNsc(fromCsv, 'server csv');
    assert.strictEqual(fromXlsx.sheetName, 'Malda PNSC');

    const roundTrip = nscPublishedFromCsv(fromXlsx.csv);
    assert.strictEqual(roundTrip.length, 1);
    assert.strictEqual(roundTrip[0].APPL_NO, 'APPL-SAMPLE-1');
    assert.strictEqual(roundTrip[0].NAME, 'Sample Applicant Duplicate');

    const dated = XLSX.utils.aoa_to_sheet([
        ['REG', 'DIVN NAME', 'APPL_NO', 'SCN STATUS', 'COLL_DATE'],
        ['MALDA REGION', 'MALDA DIVISION', 'APPL-DATE', 'Working', '']
    ]);
    dated.E2 = { t: 'n', v: excelSerial(2026, 11, 2), z: 'dd/mm/yyyy' };
    const datedBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(datedBook, dated, 'Malda PNSC');
    const datedResult = processNscWorkbook(writeBook(datedBook, 'xlsx'), 'dated.xlsx', nscOpts);
    assert.strictEqual(datedResult.published.length, 1);
    assert.strictEqual(datedResult.published[0].COLL_DATE, '02/11/2026');
    assert.strictEqual(datedResult.published[0].DelayRange, '16-30 Day');

    // Oracle pending NSC export: title row, spaced headers, no status column, ISO timestamps.
    const oracleSheet = XLSX.utils.aoa_to_sheet([
        ['Pending New Service Connections for zone MALDA generated on 21.12.2026'],
        ['DIVISION', 'SUPPLY OFFICE', 'CCC CODE', 'PROB TYPE', 'APPLICATION NUMBER',
            'CREATION DATE', 'CONSUMER ID', 'NAME', 'PHONE NUMBER', 'ADDRESS', 'APPLICANT TYPE',
            'LOAD( IN WATT )', 'PHASE', 'CLASS', 'CATEGORY', 'CONN TYPE', 'NO OF POLES',
            'QUOTATION ISSUE DATE', 'COLLECTION DATE', 'WORK ORDER ISSUED', 'WORK ORDER NUMBER',
            'WORK ORDER CREATION DATE', 'AGENCY NAME', 'METER NUMBER', 'IS DUARE SARKAR',
            'DS NUMBER', 'DS FORM DATE', 'IS PORTAL APPL'],
        ['RAIGANJ', 'KARANDIGHI CCC-6621106', '6621106', 'New Connection', 'APPL-ORACLE-1',
            '2026-07-28 15:07:01', 'CON-ORACLE-1', 'Oracle Applicant', '9000000011', 'SOME ADDRESS',
            'Individual Owner', '600', 'I', 'D', 'R', 'Normal Postpaid', '2',
            '2026-07-28 00:07:00', '2026-08-14 00:08:00', 'Y', '89574',
            '2026-12-08 13:12:56', 'Ms TEST AGENCY', 'EE684184', 'N', '', '', 'N'],
        ['GAZOL', 'AIHO CCC-6613102', '6613102', 'New Connection(ICDS)', 'APPL-ORACLE-2',
            '2026-09-21 12:09:01', 'CON-ORACLE-2', 'Oracle Applicant Two', '9000000012', 'OTHER ADDRESS',
            'Individual Owner', '38794', 'III', 'C', 'R', 'Smart Postpaid', '',
            '2026-09-21 00:09:00', '2026-12-19 00:12:00', 'N', '', '', '', '', 'N', '', '', 'Y']
    ]);
    const oracleBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(oracleBook, oracleSheet, 'Sheet0');
    const oracleXlsx = writeBook(oracleBook, 'xlsx');
    const oracleResult = processNscWorkbook(oracleXlsx, 'Pending_NSC_MALDA _2112.xlsx', nscOpts);
    assert.strictEqual(oracleResult.sheetName, 'Sheet0');
    assert.strictEqual(oracleResult.published.length, 2, 'oracle pending rows published');
    assert.strictEqual(oracleResult.withheld.length, 0, 'oracle has no withheld rows');
    assert.strictEqual(oracleResult.published[0].SCN_STATUS, 'Pending', 'missing status defaults to Pending');
    assert.strictEqual(oracleResult.published[0].APPL_NO, 'APPL-ORACLE-1');
    assert.strictEqual(oracleResult.published[0].DIVN_NAME, 'Raiganj');
    assert.strictEqual(oracleResult.published[0].REGION, 'Uttar Dinajpur');
    assert.strictEqual(oracleResult.published[0].REG, 'UTTAR DINAJPUR REGION');
    assert.strictEqual(oracleResult.published[0].SUPP_OFF, 'Karandighi');
    assert.strictEqual(oracleResult.published[0].APPLICANT_TYPE, 'Individual Owner');
    assert.strictEqual(oracleResult.published[0].LOAD_WATTS, '600');
    assert.strictEqual(oracleResult.published[0].APPLIED_PHASE, 'I');
    assert.strictEqual(oracleResult.published[0].CONN_CLASS, 'D');
    assert.strictEqual(oracleResult.published[0].CONN_CAT, 'R');
    assert.strictEqual(oracleResult.published[0].CONN_TYPE, 'Normal Postpaid');
    assert.strictEqual(oracleResult.published[0].NO_OF_POLES, '2');
    assert.strictEqual(oracleResult.published[0].COLL_DATE, '14/08/2026');
    assert.strictEqual(oracleResult.published[0].WO_ISSUED, 'Y');
    assert.strictEqual(oracleResult.published[0].WON, '89574');
    assert.strictEqual(oracleResult.published[0].WO_CREATION_DATE, '08/12/2026');
    assert.strictEqual(oracleResult.published[0].AGENCY_NAME, 'Ms TEST AGENCY');
    assert.strictEqual(oracleResult.published[0].METER_NUMBER, 'EE684184');
    assert.strictEqual(oracleResult.published[0].IS_PORTAL_APPL, 'N');
    assert.strictEqual(oracleResult.published[0].PROB_TYPE, 'New Connection');
    assert.strictEqual(oracleResult.published[0].DelayInSC, '109', 'delay uses COLLECTION DATE');
    assert.strictEqual(oracleResult.published[0].PoleNonPole, 'Pole Case');
    assert.strictEqual(oracleResult.published[1].DIVN_NAME, 'Gazole');
    assert.strictEqual(oracleResult.published[1].REGION, 'Malda');
    assert.strictEqual(oracleResult.published[1].PoleNonPole, 'Non Pole Case');
    assert.ok(/PROB_TYPE/.test(oracleResult.csv.split(/\r?\n/)[0]), 'server CSV carries PROB_TYPE');

    loadBrowserScript('nsc/nsc_client_pipeline.js');
    const clientNsc = global.NSCClientPipeline.processNscArrayBuffer(
        asArray(nscXlsx),
        '2026-12-01',
        'Malda_PNSC_01-12-2026.xlsx'
    );
    assertNsc(clientNsc, 'browser xlsx');
    assert.strictEqual(
        global.NSCClientPipeline.OUTPUT_COLUMNS[global.NSCClientPipeline.OUTPUT_COLUMNS.length - 1],
        'PROB_TYPE',
        'PROB_TYPE is kept as the last published column'
    );
    assert.strictEqual(clientNsc.published[0].PROB_TYPE, '', 'missing PROB_TYPE stays blank');

    const oracleClient = global.NSCClientPipeline.processNscArrayBuffer(
        asArray(oracleXlsx),
        '2026-12-01',
        'Pending_NSC_MALDA _2112.xlsx'
    );
    assert.strictEqual(oracleClient.sheetName, 'Sheet0');
    assert.strictEqual(oracleClient.published.length, 2, 'browser oracle pending rows');
    assert.strictEqual(oracleClient.withheld.length, 0, 'browser oracle withheld rows');
    assert.strictEqual(oracleClient.published[0].APPL_NO, 'APPL-ORACLE-1');
    assert.strictEqual(oracleClient.published[0].SCN_STATUS, 'Pending');
    assert.strictEqual(oracleClient.published[0].PROB_TYPE, 'New Connection');
    assert.strictEqual(oracleClient.published[0].REGION, 'Uttar Dinajpur');
    assert.strictEqual(oracleClient.published[0].SUPP_OFF, 'Karandighi');
    assert.strictEqual(oracleClient.published[1].DIVN_NAME, 'Gazole');

    // PROB_TYPE survives a renamed header ("Prob Type") and spacing in the value.
    const probLines = nscCsv.trim().split(/\r?\n/);
    const probCsv = [probLines[0] + ',Prob Type']
        .concat(probLines.slice(1).map((line) => line + ',New Connection (ICDS)'))
        .join('\n');
    const probNsc = global.NSCClientPipeline.processNscArrayBuffer(
        asArray(writeBook(workbookFromCsv(probCsv, 'Malda PNSC'), 'xlsx')),
        '2026-12-01',
        'prob_type.xlsx'
    );
    assert.ok(probNsc.published.length > 0, 'prob type rows published');
    assert.ok(probNsc.published.every((row) => row.PROB_TYPE === 'New Connection (ICDS)'), 'PROB_TYPE read from "Prob Type"');
    assert.ok(/,PROB_TYPE\r?\n/.test(probNsc.csv), 'PROB_TYPE header in published CSV');

    const stockCsv = readFixture('stock_sample.csv');
    const stockBook = workbookFromCsv(stockCsv, 'Sheet1');
    const stockXlsx = writeBook(stockBook, 'xlsx');
    const stockXlsb = writeBook(stockBook, 'xlsb');
    const stockOpts = { reportDate: '2026-12-01' };
    const stockXlsxResult = processStockWorkbook(stockXlsx, 'stock_sample.xlsx', stockOpts);
    const stockXlsbResult = processStockWorkbook(stockXlsb, 'stock_sample.xlsb', stockOpts);
    const stockCsvResult = processStockWorkbook(Buffer.from(stockCsv, 'utf8'), 'stock_sample.csv', stockOpts);
    assertStock(stockXlsxResult, 'server xlsx');
    assertStock(stockXlsbResult, 'server xlsb');
    assertStock(stockCsvResult, 'server csv');

    const stockRows = stockPublishedFromCsv(stockXlsxResult.csv);
    assert.strictEqual(stockRows.length, 2);
    assert.strictEqual(String(stockRows[0].Material || stockRows[0].material || ''), '113020641');

    loadBrowserScript('stock/stock_material_category.js');
    loadBrowserScript('stock/stock_client_pipeline.js');
    const clientStock = global.StockClientPipeline.processStockArrayBuffer(
        asArray(stockXlsx),
        '2026-12-01',
        'stock_sample.xlsx'
    );
    assertStock(clientStock, 'browser xlsx');

    loadBrowserScript('lib/defective_meter_pipeline.js');
    assert.ok(global.MzoDefectivePipeline, 'defective pipeline loaded');
    const defective = global.MzoDefectivePipeline.buildFromCsvText(readFixture('defective_sample.csv'));
    assert.strictEqual(defective.sourceRows, 2);
    assert.strictEqual(defective.summary.length, 2);
    assert.strictEqual(defective.details.length, 1);
    const malda = defective.summary.find((row) => row.CCC_CODE === '6611108');
    const raiganj = defective.summary.find((row) => row.CCC_CODE === '6621101');
    assert.ok(malda, 'malda summary');
    assert.strictEqual(malda.DIVISION, 'MALDA DIVISION');
    assert.strictEqual(malda.total, 1);
    assert.strictEqual(malda.over10, 1);
    assert.strictEqual(malda.ph3, 1);
    assert.strictEqual(malda.industrial, 1);
    assert.strictEqual(malda.load_gt6, 1);
    assert.ok(raiganj, 'raiganj summary');
    assert.strictEqual(raiganj.DIVISION, 'RAIGANJ DIVISION');
    assert.strictEqual(raiganj.over10, 0);
    assert.strictEqual(raiganj.phase_1, 1);
    assert.strictEqual(raiganj.load_lt_05, 1);
    assert.strictEqual(defective.details[0].CON_ID, 'SAMPLE-D1');
    assert.strictEqual(defective.details[0].over10, 1);
    assert.strictEqual(defective.details[0].ph3, 1);
}

async function testMulter() {
    const multer = require('multer');
    const express = require('express');
    const upload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: 1024 * 1024 },
        fileFilter: (req, file, cb) => {
            const name = String(file.originalname || '').toLowerCase();
            if (/\.(xlsx|xlsb|xls|csv)$/i.test(name)) return cb(null, true);
            cb(new Error('Only Excel (.xlsx/.xlsb/.xls) or CSV files are allowed.'));
        }
    });
    const app = express();
    app.post('/upload', (req, res) => {
        upload.single('file')(req, res, (err) => {
            if (err) return res.status(400).json({ status: 'error', message: err.message });
            if (!req.file || !req.file.buffer) {
                return res.status(400).json({ status: 'error', message: 'No file uploaded.' });
            }
            return res.json({
                status: 'success',
                name: req.file.originalname,
                bytes: req.file.buffer.length
            });
        });
    });
    const server = http.createServer(app);
    const port = await listen(server);
    try {
        const ok = await postFile(port, '/upload', 'stock_sample.xlsx', Buffer.from('not-a-real-zip'));
        assert.strictEqual(ok.status, 200, ok.body);
        const parsed = JSON.parse(ok.body);
        assert.strictEqual(parsed.status, 'success');
        assert.strictEqual(parsed.name, 'stock_sample.xlsx');
        assert.ok(parsed.bytes > 0);

        const csv = await postFile(port, '/upload', 'stock_sample.csv', Buffer.from('Plant,Material\n'));
        assert.strictEqual(csv.status, 200, csv.body);

        const rejected = await postFile(port, '/upload', 'notes.exe', Buffer.from('MZ'));
        assert.strictEqual(rejected.status, 400, rejected.body);
        assert.ok(rejected.body.includes('Only Excel'));
    } finally {
        await close(server);
    }

    const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    assert.ok(serverSrc.includes('multer.memoryStorage()'));
    assert.ok(serverSrc.includes('\\.(xlsx|xlsb|xls|csv)$'));
}

async function testServerBoots() {
    const app = require('../server.js');
    const server = http.createServer(app);
    const port = await listen(server);
    try {
        const login = await fetch('http://127.0.0.1:' + port + '/login.html');
        assert.strictEqual(login.status, 200);
        const loginHtml = await login.text();
        assert.ok(loginHtml.toLowerCase().includes('login') || loginHtml.includes('<form') || loginHtml.includes('PIN') || loginHtml.includes('pin'));

        process.env.MZO_HTML_AUTH_GATE = '0';
        const nsc = await fetch('http://127.0.0.1:' + port + '/nsc/upload.html');
        const stock = await fetch('http://127.0.0.1:' + port + '/stock/upload.html');
        assert.strictEqual(nsc.status, 200);
        assert.strictEqual(stock.status, 200);
        const nscHtml = await nsc.text();
        const stockHtml = await stock.text();
        const sheetCdn = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
        assert.ok(nscHtml.includes(sheetCdn), 'NSC upload page loads SheetJS 0.20.3');
        assert.ok(stockHtml.includes(sheetCdn), 'stock upload page loads SheetJS 0.20.3');
        delete process.env.MZO_HTML_AUTH_GATE;

        const blocked = await fetch('http://127.0.0.1:' + port + '/api/stock/upload', { method: 'POST' });
        assert.strictEqual(blocked.status, 401);
        const nscBlocked = await fetch('http://127.0.0.1:' + port + '/api/nsc/upload', { method: 'POST' });
        assert.strictEqual(nscBlocked.status, 401);
    } finally {
        delete process.env.MZO_HTML_AUTH_GATE;
        await close(server);
    }
}

async function main() {
    await testParsing();
    await testMulter();
    await testServerBoots();
    console.log('workbook parse tests passed');
}

main().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
