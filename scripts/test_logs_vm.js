'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const logsVm = require('../vm/activity_logs_vm');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mzo-logs-vm-'));
const file = path.join(tmpDir, 'activity_logs.ndjson');

try {
  logsVm.appendEntry({ timestamp: '2026-12-14T10:00:00.000Z', username: 'u1', name: 'User One', type: 'login', details: 'IP 1' }, file);
  logsVm.appendEntry({ timestamp: '2026-12-15T08:00:00.000Z', username: 'u1', name: 'User One', type: 'page_visit', details: 'Visited page: nsc.html' }, file);
  logsVm.appendEntry({ timestamp: '2026-12-15T09:00:00.000Z', username: 'u2', name: 'User Two', type: 'page_visit', details: 'Visited page: docket.html' }, file);

  const all = logsVm.queryEntries({ limit: 10 }, file);
  assert.strictEqual(all.length, 3);
  assert.strictEqual(all[0].username, 'u2', 'newest first');
  assert.strictEqual(all[2].type, 'login');

  const sinceFiltered = logsVm.queryEntries({ since: '2026-12-15T00:00:00.000Z' }, file);
  assert.strictEqual(sinceFiltered.length, 2);

  const userVisits = logsVm.queryEntries({ username: 'U1', type: 'page_visit' }, file);
  assert.strictEqual(userVisits.length, 1);
  assert.strictEqual(userVisits[0].details, 'Visited page: nsc.html');

  const limited = logsVm.queryEntries({ limit: 1 }, file);
  assert.strictEqual(limited.length, 1);
  assert.strictEqual(limited[0].username, 'u2');

  console.log('activity_logs_vm tests passed');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
