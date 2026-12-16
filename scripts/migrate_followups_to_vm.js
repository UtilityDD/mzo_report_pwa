'use strict';

/**
 * Phase 3 Migration Helper: imports exported follow-up CSV rows from Google Sheets
 * (Pending NSC, DD Visit, Upcoming DD) into Oracle VM PocketBase (/api/followups-vm/bulk).
 *
 * Usage:
 *   node scripts/migrate_followups_to_vm.js --module nsc --file path/to/export.csv [--zone malda] [--dry-run]
 */

const fs = require('fs');
const path = require('path');
const { parseCsvLine } = require('../vm/zone_snapshot_engine');
const { fetchSmart } = require('./lib_http_proxy');

function loadEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[k] = v;
  }
  return out;
}

function parseArgs(argv) {
  const a = { module: '', file: '', zone: 'malda', dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--module' && argv[i + 1]) a.module = argv[++i].trim().toLowerCase();
    else if (argv[i] === '--file' && argv[i + 1]) a.file = argv[++i].trim();
    else if (argv[i] === '--zone' && argv[i + 1]) a.zone = argv[++i].trim().toLowerCase();
    else if (argv[i] === '--dry-run') a.dryRun = true;
  }
  return a;
}

function pick(obj, keys) {
  for (const k of keys) {
    if (obj[k] != null && String(obj[k]).trim() !== '') return String(obj[k]).trim();
  }
  return '';
}

async function run() {
  const args = parseArgs(process.argv);
  if (!args.module || !args.file) {
    console.error('Usage: node scripts/migrate_followups_to_vm.js --module nsc|dd_visit|upcoming_dd --file <csvPath> [--zone malda] [--dry-run]');
    process.exit(1);
  }
  if (!fs.existsSync(args.file)) {
    console.error('File not found:', args.file);
    process.exit(1);
  }

  const lines = fs.readFileSync(args.file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) {
    console.error('CSV has no data rows.');
    process.exit(1);
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, ''));
  const items = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const row = {};
    headers.forEach((h, idx) => { row[h] = cols[idx] != null ? String(cols[idx]).trim() : ''; });
    const consumerId = pick(row, ['CON_ID', 'CONSUMER_ID', 'APPL_NO', 'APPLICATION_NO', 'CA_NO', 'CONTRACT_ACCOUNT']);
    if (!consumerId) continue;
    items.push({
      zoneId: args.zone,
      module: args.module,
      consumerId,
      officeCode: pick(row, ['CCC_CODE', 'SUPP_OFF_CODE', 'OFFICE_CODE']),
      officeName: pick(row, ['CCC', 'CCC_NAME', 'OFFICE_NAME', 'SUPP_OFF']),
      status: pick(row, ['STATUS', 'ACTION_STATUS', 'VISIT_STATUS', 'FOLLOWUP_STATUS']),
      remarks: pick(row, ['REMARKS', 'REMARK', 'NOTE', 'NOTES', 'VISIT_REMARKS', 'COMMENTS']),
      nextActionDate: pick(row, ['NEXT_ACTION_DATE', 'NEXT_DATE', 'TARGET_DATE', 'VISIT_DATE']),
      updatedBy: pick(row, ['UPDATED_BY', 'USER', 'USERNAME', 'BY']),
      updatedAt: pick(row, ['UPDATED_AT', 'TIMESTAMP', 'DATE'])
    });
  }

  console.log(`Parsed ${items.length} follow-up record(s) for zone=${args.zone}, module=${args.module}.`);
  if (args.dryRun) {
    console.log('Dry-run sample:', JSON.stringify(items.slice(0, 3), null, 2));
    return;
  }

  const envFile = loadEnvFile(path.join(__dirname, '..', 'data', 'stock_vm.env'));
  const vmUrl = String(process.env.STOCK_ALLOTMENT_VM_URL || envFile.STOCK_ALLOTMENT_VM_URL || 'https://stock-vm.130.210.43.11.sslip.io').replace(/\/+$/, '');
  const secret = String(process.env.STOCK_ALLOTMENT_VM_SECRET || process.env.STOCK_ALLOTMENT_VM_SHARED_SECRET || envFile.STOCK_ALLOTMENT_VM_SECRET || envFile.STOCK_ALLOTMENT_VM_SHARED_SECRET || '').trim();
  if (!secret) {
    console.error('Missing STOCK_ALLOTMENT_VM_SECRET (set env var or populate data/stock_vm.env).');
    process.exit(1);
  }

  let savedTotal = 0;
  let errorTotal = 0;
  const BATCH = 100;
  for (let i = 0; i < items.length; i += BATCH) {
    const chunk = items.slice(i, i + BATCH);
    const res = await fetchSmart(vmUrl + '/api/followups-vm/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MZO-VM-SECRET': secret },
      body: JSON.stringify({ zoneId: args.zone, module: args.module, items: chunk })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.status !== 'success') {
      throw new Error(data.error || ('VM HTTP ' + res.status));
    }
    savedTotal += Number(data.savedCount || 0);
    errorTotal += Number(data.errorCount || 0);
    console.log(`Batch ${Math.floor(i / BATCH) + 1}: saved=${data.savedCount}, errors=${data.errorCount}`);
  }
  console.log(`Migration complete: saved=${savedTotal}, errors=${errorTotal}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
