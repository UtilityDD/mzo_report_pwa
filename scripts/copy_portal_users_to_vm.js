/**
 * Copy portal_users from the live login project to the Oracle VM store.
 * Prints counts only. Does not write a PIN dump into the repo.
 *
 * Required:
 *   STOCK_ALLOTMENT_VM_URL or LOGIN_VM_URL
 *   STOCK_ALLOTMENT_VM_SECRET or LOGIN_VM_SECRET  (32+ chars)
 *
 * Source (the project that holds the PINs users actually know):
 *   1. data/supabase_config.json insightUrl/insightKey (when insightLive is true)
 *   2. data/supabase_config.json supabaseUrl/supabaseKey
 *   The old project is used only with ALLOW_OLD_SOURCE=1 (its PINs are stale).
 *
 * SOURCE_CSV=<file> reads a Supabase "Export to CSV" of portal_users instead
 * (use it when the API is restricted). A blank PIN in the source stays blank (no login). Before APPLY=1 the VM list is saved to BACKUP_DIR (default
 * ~/mzo_login_backups), outside the repo.
 *
 * Merge: a VM row is kept when its PIN was changed on the VM after the source
 * row (hashed PIN and newer updated_at), or when its username is in KEEP_USERS
 * (comma list). Everything else takes the source row. Users only on the VM stay.
 *
 * Usage:
 *   node scripts/copy_portal_users_to_vm.js            # dry run, counts only
 *   APPLY=1 node scripts/copy_portal_users_to_vm.js    # write the merged list
 *   KEEP_USERS=a,b APPLY=1 node scripts/copy_portal_users_to_vm.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const OLD_URL = 'https://unsmtschmcvftfqwabaq.supabase.co';
const OLD_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVuc210c2NobWN2ZnRmcXdhYmFxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTM1NzA1MTYsImV4cCI6MjA2OTE0NjUxNn0.X3_q0FyEjam4ct03sjiqINz0_Hfu0AlWgRcymA3us9o';

function loadSource() {
  const cfgPath = path.join(__dirname, '..', 'data', 'supabase_config.json');
  if (fs.existsSync(cfgPath)) {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || {};
    if (cfg.insightLive && cfg.insightUrl && cfg.insightKey) {
      return { url: cfg.insightUrl, key: cfg.insightKey };
    }
    if (cfg.supabaseUrl && cfg.supabaseKey) {
      return { url: cfg.supabaseUrl, key: cfg.supabaseKey };
    }
  }
  if (String(process.env.ALLOW_OLD_SOURCE || '').trim() === '1') {
    return { url: OLD_URL, key: OLD_KEY };
  }
  throw new Error('No live login project in data/supabase_config.json (insightLive). The old project has stale PINs; set ALLOW_OLD_SOURCE=1 only if you really mean it.');
}

function vmBase() {
  return String(process.env.LOGIN_VM_URL || process.env.STOCK_ALLOTMENT_VM_URL || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/login-vm$/, '')
    .replace(/\/api\/stock-vm$/, '');
}

function vmSecret() {
  return String(process.env.LOGIN_VM_SECRET || process.env.STOCK_ALLOTMENT_VM_SECRET || '').trim();
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function readCsvUsers(file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const head = rows[0] || [];
  if (!head.includes('username') || !head.includes('pin')) throw new Error('CSV needs username and pin columns.');
  return rows.slice(1).filter((r) => r.length > 1).map((r) => {
    const o = {};
    head.forEach((h, i) => { o[h] = r[i] == null ? '' : r[i]; });
    return o;
  });
}

async function fetchUsers() {
  if (process.env.SOURCE_CSV) return readCsvUsers(process.env.SOURCE_CSV);
  const src = loadSource();
  const url = `${String(src.url).replace(/\/$/, '')}/rest/v1/portal_users?select=*&order=username.asc`;
  const res = await fetch(url, {
    headers: {
      apikey: src.key,
      Authorization: `Bearer ${src.key}`,
      Accept: 'application/json',
      'Accept-Profile': 'mzo_insight'
    }
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Source portal_users HTTP ${res.status}`);
  }
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('Source portal_users did not return a list.');
  return rows;
}

const isHash = (v) => String(v || '').startsWith('scrypt$');
const keyOf = (u) => String(u.username || u.Username || '').trim().toLowerCase();
const timeOf = (u) => Date.parse(u.updated_at || '') || 0;

async function fetchVmUsers(base, secret) {
  const res = await fetch(base + '/api/login-vm/users', {
    headers: { Accept: 'application/json', 'X-MZO-VM-SECRET': secret }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === 'error') throw new Error(data.error || `VM users HTTP ${res.status}`);
  return Array.isArray(data.users) ? data.users : [];
}

function mergeUsers(source, vm, keepNames) {
  const vmMap = new Map(vm.map((u) => [keyOf(u), u]));
  const seen = new Set();
  const stats = { source: source.length, keptVm: 0, fromSource: 0, added: 0, vmOnly: 0 };
  const out = source.map((src) => {
    const k = keyOf(src);
    seen.add(k);
    const mine = vmMap.get(k);
    if (!mine) { stats.added++; return src; }
    const changedOnVm = isHash(mine.pin) && mine.pin !== src.pin && timeOf(mine) > timeOf(src);
    if (changedOnVm || keepNames.has(k)) { stats.keptVm++; return mine; }
    stats.fromSource++;
    return src;
  });
  vm.forEach((u) => { if (!seen.has(keyOf(u))) { stats.vmOnly++; out.push(u); } });
  return { rows: out, stats };
}

async function main() {
  const base = vmBase();
  const secret = vmSecret();
  if (!base || secret.length < 32) {
    throw new Error('Set LOGIN_VM_URL/STOCK_ALLOTMENT_VM_URL and a 32+ character VM secret.');
  }

  const users = await fetchUsers();
  const vmUsers = await fetchVmUsers(base, secret);
  const keepNames = new Set(String(process.env.KEEP_USERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  const { rows, stats } = mergeUsers(users, vmUsers, keepNames);
  console.log(`[copy-login-vm] source users: ${stats.source}, VM users now: ${vmUsers.length}`);
  console.log(`[copy-login-vm] result: ${rows.length} (from source ${stats.fromSource}, kept VM ${stats.keptVm}, new ${stats.added}, VM-only ${stats.vmOnly})`);

  if (String(process.env.APPLY || '').trim() !== '1') {
    console.log('[copy-login-vm] dry run, nothing written. Re-run with APPLY=1 to write.');
    return;
  }
  const dir = process.env.BACKUP_DIR || path.join(require('os').homedir(), 'mzo_login_backups');
  fs.mkdirSync(dir, { recursive: true });
  const bak = path.join(dir, `vm_users_${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(bak, JSON.stringify(vmUsers, null, 2), { mode: 0o600 });
  console.log(`[copy-login-vm] VM list backed up (${vmUsers.length} users) to ${bak}`);
  const res = await fetch(base + '/api/login-vm/import', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-MZO-VM-SECRET': secret
    },
    body: JSON.stringify({ users: rows, force: true })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === 'error') {
    throw new Error(data.error || `VM import HTTP ${res.status}`);
  }
  console.log(`[copy-login-vm] VM stored users: ${data.count}${data.backup ? ' (backup kept on VM)' : ''}`);
}

main().catch((err) => {
  console.error('[copy-login-vm] FAILED:', err.message);
  process.exit(1);
});
