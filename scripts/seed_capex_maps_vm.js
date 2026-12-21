'use strict';

/**
 * Seed the fixed CAPEX lookup maps into the Oracle VM zone store.
 *
 * Vendor Map (CSV: VENDOR_NO,NAME) and Cost Center Map (costcenter.json) are
 * not uploaded with CAPEX. They stay on the VM until a new mapping is provided.
 * A Zone column is appended so the generic scoped ingest stores every row.
 *
 * Usage:
 *   node scripts/seed_capex_maps_vm.js [--zone malda] [--vendors data/vendors_snapshot.csv] [--costcenter costcenter.json] [--preview]
 */

const fs = require('fs');
const path = require('path');
const { fetchSmart, detectProxyUrl } = require('./lib_http_proxy');

function loadEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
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
  const args = { zone: 'malda', vendors: 'data/vendors_snapshot.csv', costcenter: 'costcenter.json', preview: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--preview' || a === '--dry-run') args.preview = true;
    else if (a === '--zone' && argv[i + 1]) args.zone = argv[++i].trim().toLowerCase();
    else if (a === '--vendors' && argv[i + 1]) args.vendors = argv[++i].trim();
    else if (a === '--costcenter' && argv[i + 1]) args.costcenter = argv[++i].trim();
  }
  return args;
}

function escCell(v) {
  const s = String(v == null ? '' : v);
  return /[,"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function vendorsCsv(file, zone) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) throw new Error('Vendor file is empty.');
  const out = [lines[0].trim() + ',Zone'];
  for (let i = 1; i < lines.length; i++) out.push(lines[i].trim() + ',' + zone);
  return out.join('\n');
}

function costCenterCsv(file, zone) {
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(list) || !list.length) throw new Error('Cost Center Map is empty.');
  const out = ['Cost Cen_Code,Unit Name,Division Name,Zone'];
  list.forEach((entry) => {
    if (!entry || !entry['Cost Cen_Code'] || !entry['Unit Name'] || !entry['Division Name']) return;
    out.push([
      escCell(entry['Cost Cen_Code']),
      escCell(entry['Unit Name']),
      escCell(entry['Division Name']),
      zone
    ].join(','));
  });
  return out.join('\n');
}

async function ingest(vmUrl, secret, endpoint, dataset, csv, zone) {
  const qs = new URLSearchParams({ dataset, replaceScope: 'zone', reportDate: '' });
  const res = await fetchSmart(vmUrl + endpoint + '?' + qs.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'X-MZO-VM-SECRET': secret
    },
    body: csv
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status !== 'success') {
    throw new Error(data.error || ('VM HTTP ' + res.status));
  }
  const info = data.zones && data.zones[zone];
  console.log(`${dataset}: ${info ? info.rowsTotal : data.totalInputRows} rows (scope ${data.detectedScope})`);
}

async function run() {
  const args = parseArgs(process.argv);
  const envFile = loadEnvFile(path.join(__dirname, '..', 'data', 'stock_vm.env'));
  const vmUrl = String(process.env.STOCK_ALLOTMENT_VM_URL || envFile.STOCK_ALLOTMENT_VM_URL || 'https://stock-vm.130.210.43.11.sslip.io').replace(/\/+$/, '');
  const secret = String(process.env.STOCK_ALLOTMENT_VM_SECRET || process.env.STOCK_ALLOTMENT_VM_SHARED_SECRET || envFile.STOCK_ALLOTMENT_VM_SECRET || envFile.STOCK_ALLOTMENT_VM_SHARED_SECRET || '').trim();
  if (!secret) {
    console.error('Missing STOCK_ALLOTMENT_VM_SECRET (set env var or populate data/stock_vm.env).');
    process.exit(1);
  }
  const proxy = detectProxyUrl();
  if (proxy) console.log(`Using proxy: ${proxy}`);

  const vendorsPath = path.resolve(__dirname, '..', args.vendors);
  const costPath = path.resolve(__dirname, '..', args.costcenter);
  const vendors = vendorsCsv(vendorsPath, args.zone);
  const costcenter = costCenterCsv(costPath, args.zone);
  console.log(`vendors CSV: ${vendors.split('\n').length - 1} rows; costcenter CSV: ${costcenter.split('\n').length - 1} rows; zone ${args.zone}`);

  const endpoint = args.preview ? '/api/zones-vm/preview' : '/api/zones-vm/ingest';
  await ingest(vmUrl, secret, endpoint, 'vendors', vendors, args.zone);
  await ingest(vmUrl, secret, endpoint, 'costcenter', costcenter, args.zone);
  console.log(args.preview ? 'Preview done (nothing written).' : 'Maps seeded to VM.');
}

run().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
