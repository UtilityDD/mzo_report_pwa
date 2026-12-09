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

fs.chmodSync(dir, 0o555);
const blocked = path.join(dir, 'blocked.json');
let skipped = false;
try {
  const result = writeLocalMeta(blocked, meta);
  skipped = result === 'skipped';
} finally {
  fs.chmodSync(dir, 0o755);
  fs.rmSync(dir, { recursive: true, force: true });
}
assert.strictEqual(skipped, true, 'a read-only directory must not fail the sync');

console.log('disconnection sync meta write test passed');
