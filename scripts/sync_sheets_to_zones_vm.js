'use strict';

/**
 * Phase 2 Sync Runner: mirrors published Google Sheet CSVs into the Oracle VM
 * per-zone Scoped Merge Engine (/api/zones-vm/ingest -> /opt/mzo/data/zones/<zone>/<dataset>.csv.gz).
 *
 * Works over HTTPS from any PC (using data/stock_vm.env) OR locally on the VM (http://127.0.0.1:3817).
 *
 * Usage:
 *   node scripts/sync_sheets_to_zones_vm.js [--only unbilled,loss,docket] [--preview] [--replace-scope zone]
 */

const fs = require('fs');
const path = require('path');
const { fetchSmart, detectProxyUrl } = require('./lib_http_proxy');

const DATASETS = [
  { slug: 'unbilled', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQw4ZHZXq2QUdLR4U0Khh7JEa99IeRzFBbrHWu-EhImdNM3nCtJZo6uwqItxqtwjeegXRC7IOV3a_dF/pub?output=csv' },
  { slug: 'docket', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTT56PULgjKw_-wu8lmMWNE6SC1KBDyAKxeHaMloZJWUQ9HQsJoqosYF33DrQK3NX9Bvfn0mjfx-dkP/pub?gid=1059428699&single=true&output=csv' },
  { slug: 'load_ext', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQP_B-Zl5XhnYkmJiDXKB7B8ksrRRezuLrRqTzEPz4lEw_yDcpGOTnmm0oI8dW9apwuHg9yGqaAqjDS/pub?gid=0&single=true&output=csv' },
  { slug: 'collection', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQ2S20QZ57pQpdawzKFHAIqD_OpCNmbmMbYlttluLVA0JZpVK405pS0-2ZIqm-X9jAA8ZB1XwF2serr/pub?gid=1977250749&single=true&output=csv' },
  { slug: 'loss', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSYyqn0urGdbqXarhELRbSCeRvgUCSHID_1Z4E_kptBTR5u69R0HHX0Jk23n6KseriNct2q9XwXu04E/pub?output=csv' },
  { slug: 'pending_mc', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQmOUW4jxUtEGWhPHaoNBsvpBcGzhHJZRUx_9mxFBp91sfg4yD8WIqIK_xv0vlFs2yP-Ljz09JW1U2c/pub?gid=0&single=true&output=csv' },
  { slug: 'cmo', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vS7GVh5HflVhouhVfFOEN2RuA1kCBedmD4Q0CJP02K61DAtWuo3P8XIS8CO7ocZQuJ20uCJBa9qsgZ6/pub?gid=1066071765&single=true&output=csv' },
  { slug: 'defective', url: 'https://docs.google.com/spreadsheets/d/1dMLSX2bZBqZMPooh7_CrniCjqgy4MijaFW62GKJJldA/export?format=csv&gid=0' },
  { slug: 'defective_details', url: 'https://docs.google.com/spreadsheets/d/1dMLSX2bZBqZMPooh7_CrniCjqgy4MijaFW62GKJJldA/export?format=csv&gid=1638574999' },
  { slug: 'disconnection', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSkl9m38XuD5aewajE7Fc0hucP9DWz1UwEqJZeu5wELWZivSEEXWrhl7RiHFSezGeGiGdDB53s1bWit/pub?gid=0&single=true&output=csv' },
  { slug: 'dd_visit', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSCKEl95dh4kyG-QPJbFJ5x7U7yo7h5bJGuMewsMr2hjMAlCj7UWxqvL_a-2hdyQd-laI8BAX3hU5_T/pub?gid=0&single=true&output=csv' },
  { slug: 'upcoming_dd', url: 'https://docs.google.com/spreadsheets/d/1aUeVnSc-OmFqqrUdoZxv8v8659u52zlIWddnpJgU9Uk/gviz/tq?tqx=out:csv&gid=487034861' }
];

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
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

function parseArgs(argv) {
  const args = { only: null, exclude: null, preview: false, replaceScope: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--preview' || a === '--dry-run') args.preview = true;
    else if (a === '--only' && argv[i + 1]) args.only = new Set(argv[++i].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
    else if (a === '--exclude' && argv[i + 1]) args.exclude = new Set(argv[++i].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
    else if (a === '--replace-scope' && argv[i + 1]) args.replaceScope = argv[++i].trim().toLowerCase();
  }
  return args;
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

  let list = args.only ? DATASETS.filter((d) => args.only.has(d.slug)) : DATASETS.slice();
  if (args.exclude) list = list.filter((d) => !args.exclude.has(d.slug));
  if (!list.length) {
    console.error('No matching datasets selected. Available:', DATASETS.map((d) => d.slug).join(', '));
    process.exit(1);
  }

  const proxy = detectProxyUrl();
  if (proxy) console.log(`Using proxy: ${proxy}`);
  const endpoint = args.preview ? '/api/zones-vm/preview' : '/api/zones-vm/ingest';
  let okCount = 0;
  let failCount = 0;

  for (const ds of list) {
    process.stdout.write(`[${ds.slug}] fetching sheet... `);
    try {
      const sheetRes = await fetchSmart(ds.url, { redirect: 'follow' });
      if (!sheetRes.ok) throw new Error('Sheet HTTP ' + sheetRes.status);
      const csv = await sheetRes.text();
      if (!csv || !csv.trim()) throw new Error('Empty CSV');

      const qs = new URLSearchParams({ dataset: ds.slug, replaceScope: args.replaceScope || 'zone' });
      const vmRes = await fetchSmart(vmUrl + endpoint + '?' + qs.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'X-MZO-VM-SECRET': secret
        },
        body: csv
      });
      const data = await vmRes.json().catch(() => ({}));
      if (!vmRes.ok || data.status !== 'success') {
        throw new Error(data.error || ('VM HTTP ' + vmRes.status));
      }
      const zSummary = Object.entries(data.zones || {})
        .map(([z, info]) => `${z}:${info.rowsTotal != null ? info.rowsTotal : info.incomingRows}r(${info.scope})`)
        .join(', ');
      console.log(`OK [${data.detectedScope}] ${zSummary} (unmapped=${data.unmappedRows || 0})`);
      okCount++;
    } catch (err) {
      console.log('FAIL: ' + err.message);
      failCount++;
    }
  }

  console.log(`\nDone (${args.preview ? 'preview' : 'ingest'}): ${okCount} succeeded, ${failCount} failed.`);
  if (failCount > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
