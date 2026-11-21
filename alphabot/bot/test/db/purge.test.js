'use strict';
// T064 / FR-030 to FR-032 / constitution V: the purge procedure (migration 003) against real MySQL. The anchor it
// writes is hashed in SQL, so every "intact" below is also the SQL-versus-Node canonical-form cross-check.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { createAudit, verifyAll, purge } = require('../../lib/audit');
const { withTransaction } = require('../../lib/db');
const { newRef } = require('../../lib/requestRef');

let pool, app, root;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
  app = await h.connect('app');
  root = await h.connect('root');
});
test.after(async () => { await root.end(); await app.end(); await pool.end(); });

const audit = createAudit();
const clearLog = () => root.query('DELETE FROM alphabot_audit.audit_log');   // the throwaway test database only
async function append(n, actor = 'owner') {
  for (let i = 0; i < n; i++) {
    await withTransaction(pool, tx => audit.append(tx, { request_id: newRef(), actor_type: 'admin', actor_id: actor,
      event: 'admin_login', client_ip: '10.0.0.5', result: 'ok', detail: { replaced_session: false } }));
  }
}
const rows = async () => (await app.execute('SELECT * FROM alphabot_audit.audit_log ORDER BY id'))[0];
const anchors = all => all.filter(r => r.event === 'audit_purged');
const detailOf = r => JSON.parse(r.detail);
// Root back-dates rows (their hashes no longer match, but only rows that are about to be deleted are touched).
const backdate = (ids, days = 400) => root.query(`UPDATE alphabot_audit.audit_log SET ts = ts - INTERVAL ${days} DAY WHERE id IN (${ids.join(',')})`);

test('CALL purge_older_than(30) is refused, and so is anything under 90 days; nothing changes', async () => {
  await clearLog();
  await append(2);
  const before = await rows();
  for (const days of [30, 89, 0, -1]) {
    await assert.rejects(app.query(`CALL alphabot_audit.purge_older_than(${days})`), err => err.errno === 1644 && /at least 90 days/.test(err.sqlMessage), String(days));
    await assert.rejects(purge(pool, days), TypeError);
  }
  assert.deepEqual(await rows(), before);
});

test('a partial purge removes only the old rows, writes exactly one anchor, and the log stays intact', async () => {
  await clearLog();
  await append(6);
  const all = await rows();
  await backdate(all.slice(0, 3).map(r => r.id));
  const deleted = await purge(pool, 365);
  assert.equal(deleted, 3);

  const after = await rows();
  assert.deepEqual(after.slice(0, 3).map(r => r.id), all.slice(3).map(r => r.id), 'the three newest original rows are kept');
  const [anchor] = anchors(after);
  assert.equal(anchors(after).length, 1);
  assert.equal(after.length, 4);
  assert.equal(after.at(-1).id, anchor.id, 'the anchor is the newest row');
  assert.deepEqual([anchor.actor_type, anchor.actor_id, anchor.result, anchor.request_id], ['system', 'system', 'ok', 'PURGE']);
  const d = detailOf(anchor);
  assert.equal(d.deleted, 3);
  assert.match(d.cutoff, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal(d.boundary_prev_hash, all[3].prev_hash, 'boundary = the prev_hash of the first kept row');
  assert.equal(anchor.prev_hash, all[5].hash, 'the anchor continues the chain as it stood before the delete');
  assert.deepEqual(await verifyAll(app), { status: 'intact', rows: 4 });
  assert.deepEqual(await verifyAll(app, { pageSize: 2 }), { status: 'intact', rows: 4 });
});

test('a run with nothing old still writes exactly one anchor (deleted: 0) and stays intact', async () => {
  const before = await rows();
  assert.equal(await purge(pool, 365), 0);
  const after = await rows();
  assert.equal(after.length, before.length + 1);
  assert.equal(anchors(after).length, 2);
  assert.equal(detailOf(after.at(-1)).deleted, 0);
  assert.deepEqual(await verifyAll(app), { status: 'intact', rows: after.length });
});

test('an edit after a purge is still reported at its row (SC-004)', async () => {
  const kept = (await rows())[1];
  await root.execute('UPDATE alphabot_audit.audit_log SET actor_id = ? WHERE id = ?', ['mallory', kept.id]);
  try {
    assert.deepEqual(await verifyAll(app), { status: 'broken', firstBadId: kept.id, reason: 'hash' });
  } finally {
    await root.execute('UPDATE alphabot_audit.audit_log SET actor_id = ? WHERE id = ?', [kept.actor_id, kept.id]);
  }
  assert.equal((await verifyAll(app)).status, 'intact');
});

test('a purge that removes every row leaves only the anchor, pointing at itself, and verification is intact', async () => {
  await root.query('UPDATE alphabot_audit.audit_log SET ts = ts - INTERVAL 400 DAY');
  const count = (await rows()).length;
  assert.equal(await purge(pool, 365), count);
  const after = await rows();
  assert.equal(after.length, 1);
  const d = detailOf(after[0]);
  assert.equal(after[0].event, 'audit_purged');
  assert.equal(d.deleted, count);
  assert.equal(d.boundary_prev_hash, after[0].prev_hash, 'boundary = the anchor\'s own prev_hash');
  assert.deepEqual(await verifyAll(app), { status: 'intact', rows: 1 });

  await append(2);   // new records continue after the anchor
  assert.deepEqual(await verifyAll(app), { status: 'intact', rows: 3 });
});

test('an empty log gets an anchor on the genesis hash and is intact', async () => {
  await clearLog();
  assert.equal(await purge(pool, 365), 0);
  const after = await rows();
  assert.equal(after.length, 1);
  assert.equal(after[0].prev_hash, '0'.repeat(64));
  assert.equal(detailOf(after[0]).boundary_prev_hash, '0'.repeat(64));
  assert.deepEqual(await verifyAll(app), { status: 'intact', rows: 1 });
});

test('the app account can CALL the procedure but still can\'t DELETE', async () => {
  await assert.rejects(app.query('DELETE FROM alphabot_audit.audit_log'), err => [1142, 1227].includes(err.errno));
  await assert.doesNotReject(purge(pool, 365));
  await clearLog();   // leave an empty log for the next test file
});
