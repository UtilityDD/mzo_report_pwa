/**
 * Copy portal_users from the live login project to the Oracle VM store.
 * Prints counts only. Does not write a PIN dump into the repo.
 *
 * Required:
 *   STOCK_ALLOTMENT_VM_URL or LOGIN_VM_URL
 *   STOCK_ALLOTMENT_VM_SECRET or LOGIN_VM_SECRET  (32+ chars)
 *
 * Source order:
 *   1. data/supabase_config.json supabaseUrl/supabaseKey (old project)
 *   2. built-in old-project fallback used by server.js
 *
 * Usage:
 *   node scripts/copy_portal_users_to_vm.js
 *   FORCE=1 node scripts/copy_portal_users_to_vm.js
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
    if (cfg.supabaseUrl && cfg.supabaseKey) {
      return { url: cfg.supabaseUrl, key: cfg.supabaseKey };
    }
  }
  return { url: OLD_URL, key: OLD_KEY };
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

async function fetchUsers() {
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

async function main() {
  const base = vmBase();
  const secret = vmSecret();
  if (!base || secret.length < 32) {
    throw new Error('Set LOGIN_VM_URL/STOCK_ALLOTMENT_VM_URL and a 32+ character VM secret.');
  }

  const users = await fetchUsers();
  console.log(`[copy-login-vm] source users: ${users.length}`);

  const force = String(process.env.FORCE || '').trim() === '1';
  const res = await fetch(base + '/api/login-vm/import', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-MZO-VM-SECRET': secret
    },
    body: JSON.stringify({ users, force })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === 'error') {
    throw new Error(data.error || `VM import HTTP ${res.status}`);
  }
  console.log(`[copy-login-vm] VM stored users: ${data.count}`);
}

main().catch((err) => {
  console.error('[copy-login-vm] FAILED:', err.message);
  process.exit(1);
});
