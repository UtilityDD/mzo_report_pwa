'use strict';

const assert = require('assert');
const http = require('http');

async function run() {
  // Spin up an in-memory mock PocketBase server
  let collectionCreated = false;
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

    if (req.method === 'POST' && u.pathname === '/api/collections/_superusers/auth-with-password') {
      return send(200, { token: 'mock-pb-token' });
    }
    if (req.method === 'GET' && u.pathname === '/api/collections/consumer_followups') {
      return collectionCreated ? send(200, { name: 'consumer_followups' }) : send(404, { message: 'Not found' });
    }
    if (req.method === 'POST' && u.pathname === '/api/collections') {
      collectionCreated = true;
      return send(200, { name: body.name });
    }
    if (req.method === 'GET' && u.pathname === '/api/collections/consumer_followups/records') {
      const filter = u.searchParams.get('filter') || '';
      const filtered = records.filter((r) => {
        const mZone = filter.match(/zone_id="([^"]+)"/);
        if (mZone && r.zone_id !== mZone[1]) return false;
        const mMod = filter.match(/module="([^"]+)"/);
        if (mMod && r.module !== mMod[1]) return false;
        const mCon = filter.match(/consumer_id="([^"]+)"/);
        if (mCon && r.consumer_id !== mCon[1]) return false;
        const mEntry = filter.match(/entry_id="([^"]+)"/);
        if (mEntry && r.entry_id !== mEntry[1]) return false;
        const mId = filter.match(/\bid="([^"]+)"/);
        if (mId && r.id !== mId[1]) return false;
        return true;
      });
      return send(200, { items: filtered, totalItems: filtered.length });
    }
    if (req.method === 'POST' && u.pathname === '/api/collections/consumer_followups/records') {
      const rec = { id: 'rec_' + (seq++), ...body };
      records.push(rec);
      return send(200, rec);
    }
    if (req.method === 'PATCH' && u.pathname.startsWith('/api/collections/consumer_followups/records/')) {
      const id = u.pathname.split('/').pop();
      const idx = records.findIndex((r) => r.id === id);
      if (idx < 0) return send(404, { message: 'Not found' });
      records[idx] = { ...records[idx], ...body };
      return send(200, records[idx]);
    }
    if (req.method === 'DELETE' && u.pathname.startsWith('/api/collections/consumer_followups/records/')) {
      const id = u.pathname.split('/').pop();
      const idx = records.findIndex((r) => r.id === id);
      if (idx < 0) return send(404, { message: 'Not found' });
      records.splice(idx, 1);
      return send(200, {});
    }
    return send(404, { message: 'Unhandled mock path: ' + u.pathname });
  });

  await new Promise((r) => mockPb.listen(0, '127.0.0.1', r));
  const port = mockPb.address().port;
  process.env.PB_URL = 'http://127.0.0.1:' + port;
  process.env.PB_SUPERUSER_EMAIL = 'admin@test.local';
  process.env.PB_SUPERUSER_PASSWORD = 'secret';

  const followupsVm = require('../vm/followups_vm');
  followupsVm.resetCacheForTest();

  try {
    // 1. Create follow-up in malda (auto-creates collection)
    const r1 = await followupsVm.upsertFollowup({
      zoneId: 'malda',
      module: 'nsc',
      consumerId: '300123456',
      officeCode: '6611101',
      status: 'Material Pending',
      remarks: 'Pole required',
      updatedBy: 'dm1'
    });
    assert.strictEqual(collectionCreated, true);
    assert.strictEqual(r1.zoneId, 'malda');
    assert.strictEqual(r1.status, 'Material Pending');

    // 2. Update same consumer in malda -> patches existing record instead of duplicating
    const r2 = await followupsVm.upsertFollowup({
      zoneId: 'malda',
      module: 'nsc',
      consumerId: '300123456',
      officeCode: '6611101',
      status: 'Work Done',
      remarks: 'Energized',
      updatedBy: 'dm1'
    });
    assert.strictEqual(r2.id, r1.id);
    assert.strictEqual(r2.status, 'Work Done');

    // 3. Create consumer in zone2 -> strict cross-zone isolation
    await followupsVm.upsertFollowup({
      zoneId: 'zone2',
      module: 'nsc',
      consumerId: '700999888',
      officeCode: '7711101',
      status: 'Pending',
      updatedBy: 'z2admin'
    });

    const maldaList = await followupsVm.listFollowups({ zoneId: 'malda', module: 'nsc' });
    const zone2List = await followupsVm.listFollowups({ zoneId: 'zone2', module: 'nsc' });
    assert.strictEqual(maldaList.length, 1);
    assert.strictEqual(maldaList[0].consumerId, '300123456');
    assert.strictEqual(zone2List.length, 1);
    assert.strictEqual(zone2List[0].consumerId, '700999888');

    // 4. Multi-entry timeline (entryId) keeps multiple comments per consumer and supports delete
    await followupsVm.upsertFollowup({
      zoneId: 'malda',
      module: 'disconnection',
      consumerId: '401649039',
      entryId: 'uuid-1',
      remarks: 'First visit',
      updatedBy: 'AE'
    });
    await followupsVm.upsertFollowup({
      zoneId: 'malda',
      module: 'disconnection',
      consumerId: '401649039',
      entryId: 'uuid-2',
      remarks: 'Second visit',
      updatedBy: 'ZM'
    });
    const dcList = await followupsVm.listFollowups({ zoneId: 'malda', module: 'disconnection' });
    assert.strictEqual(dcList.length, 2);
    const delOut = await followupsVm.deleteFollowup({ zoneId: 'malda', module: 'disconnection', entryId: 'uuid-1' });
    assert.strictEqual(delOut.deletedCount, 1);
    const dcAfter = await followupsVm.listFollowups({ zoneId: 'malda', module: 'disconnection' });
    assert.strictEqual(dcAfter.length, 1);
    assert.strictEqual(dcAfter[0].entryId, 'uuid-2');

    console.log('followups_vm tests passed (auto-collection, upsert/patch, zone isolation, timeline, delete)');
  } finally {
    mockPb.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
