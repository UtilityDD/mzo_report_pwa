'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeLocalMeta } = require('./sync_disconnection_to_supabase');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mzo-discon-meta-'));
const file = path.join(dir, 'disconnection_meta.json');
const meta = { version: 'v:test', stats: { totalConsumers: 1 } };

assert.strictEqual(writeLocalMeta(file, meta), 'written');
assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).version, 'v:test');

// Directory chmod does not deny writes on Windows or for privileged runners.
const originalWrite = fs.writeFileSync;
try {
  for (const code of ['EROFS', 'EPERM', 'EACCES', 'EIO']) {
    fs.writeFileSync = () => { throw Object.assign(new Error(code), { code }); };
    if (code === 'EIO') assert.throws(() => writeLocalMeta(file, meta), { code });
    else assert.strictEqual(writeLocalMeta(file, meta), 'skipped', code);
  }
} finally {
  fs.writeFileSync = originalWrite;
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('disconnection sync meta write test passed');
