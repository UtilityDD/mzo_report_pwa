'use strict';

const assert = require('assert');
const http = require('http');

async function run() {
  let createdCol = false;
  const records = [];
  let seq = 1;

  const mockPb = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let bodyText = '';
    for await (const c of req) bodyText += c;
    const body = bodyText ? JSON.parse(bodyText) : {};
    const send = (status, obj) => {
      const s = JSON.stringify(obj);
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) });
      res.end(s);
    };
    if (req.method === 'POST' && u.pathname === '/api/collections/_superusers/auth-with-password') return send(200, { token: 'tok' });
    if (req.method === 'GET' && u.pathname === '/api/collections/live_sheets') return createdCol ? send(200, { name: 'live_sheets' }) : send(404, { message: 'Not found' });
    if (req.method === 'POST' && u.pathname === '/api/collections') { createdCol = true; return send(200, { name: body.name }); }
    if (req.method === 'GET' && u.pathname === '/api/collections/live_sheets/records') {
      const filter = u.searchParams.get('filter') || '';
      const mZone = filter.match(/zone_id="([^"]+)"/);
      const filtered = records.filter((r) => !mZone || r.zone_id === mZone[1]);
      return send(200, { items: filtered, totalItems: filtered.length });
    }
    if (req.method === 'GET' && u.pathname.startsWith('/api/collections/live_sheets/records/')) {
      const id = u.pathname.split('/').pop();
      const rec = records.find((r) => r.id === id);
      return rec ? send(200, rec) : send(404, { message: 'Not found' });
    }
    if (req.method === 'POST' && u.pathname === '/api/collections/live_sheets/records') {
      const rec = { id: 'ls_' + (seq++), ...body };
      records.push(rec);
      return send(200, rec);
    }
    if (req.method === 'PATCH' && u.pathname.startsWith('/api/collections/live_sheets/records/')) {
      const id = u.pathname.split('/').pop();
      const idx = records.findIndex((r) => r.id === id);
      if (idx < 0) return send(404, { message: 'Not found' });
      records[idx] = { ...records[idx], ...body };
      return send(200, records[idx]);
    }
    if (req.method === 'DELETE' && u.pathname.startsWith('/api/collections/live_sheets/records/')) {
      const id = u.pathname.split('/').pop();
      const idx = records.findIndex((r) => r.id === id);
      if (idx < 0) return send(404, { message: 'Not found' });
      records.splice(idx, 1);
      return send(200, {});
    }
    return send(404, { message: 'Unhandled' });
  });

  await new Promise((r) => mockPb.listen(0, '127.0.0.1', r));
  process.env.PB_URL = 'http://127.0.0.1:' + mockPb.address().port;
  process.env.PB_SUPERUSER_EMAIL = 'admin@test.local';
  process.env.PB_SUPERUSER_PASSWORD = 'secret';

  const ls = require('../vm/live_sheets_vm');
  ls.resetCacheForTest();

  try {
    const s1 = await ls.createSheet({
      zoneId: 'malda',
      title: 'Urgent Transformer Oil Return',
      sheetUrl: 'https://docs.google.com/spreadsheets/d/abc123/edit?usp=sharing',
      targetScope: 'All Zone',
      dueDate: '2026-12-18',
      priority: 'urgent',
      createdBy: 'dm1'
    });
    assert.strictEqual(createdCol, true);
    assert.strictEqual(s1.priority, 'urgent');
    assert.strictEqual(s1.submissions.length, 0);

    const sub = await ls.markSubmitted(s1.id, { zoneId: 'malda', office: 'Manikchak CCC', level: 'ccc', submittedBy: 'ccc1', remarks: 'Filled 14 rows' });
    assert.strictEqual(sub.submissions.length, 1);
    assert.strictEqual(sub.submissions[0].office, 'Manikchak CCC');

    const closed = await ls.updateSheet(s1.id, { zoneId: 'malda', status: 'closed' });
    assert.strictEqual(closed.status, 'closed');

    // Zone isolation: zone2 sees 0 sheets
    const z2 = await ls.listSheets('zone2');
    assert.strictEqual(z2.length, 0);

    // Reject non-Google URLs
    let badErr = false;
    try { await ls.createSheet({ zoneId: 'malda', title: 'Bad', sheetUrl: 'https://evil.example/phish' }); } catch (_) { badErr = true; }
    assert.strictEqual(badErr, true);

    console.log('live_sheets_vm tests passed (create, submit, close, zone isolation, url validation)');
  } finally {
    mockPb.close();
  }
}

run().catch((err) => { console.error(err); process.exit(1); });
