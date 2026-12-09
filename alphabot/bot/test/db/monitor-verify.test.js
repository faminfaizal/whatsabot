'use strict';
// T019: the Audit tab's integrity check against real MySQL while the purge runs and appends continue (research M7, SC-005).
// The check may end intact or changed, never broken; afterwards a plain verify is intact.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { createAudit, verifyAll, purge } = require('../../lib/audit');
const { withTransaction } = require('../../lib/db');
const { newRef } = require('../../lib/requestRef');
const { auditQuery } = require('../../lib/monitor/auditQuery');
const { createAuditService } = require('../../lib/monitor/auditService');

let pool, root;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
  root = await h.connect('root');
});
test.after(async () => { await root.end(); await pool.end(); });

const audit = createAudit();
const DAY = 86_400_000;
// The rows to be purged are written with an old ts (never changed afterwards: ts is part of the hash).
const oldAudit = createAudit({ now: () => Date.now() - 400 * DAY });
const append = (n, who = audit) => (async () => {
  for (let i = 0; i < n; i++) {
    await withTransaction(pool, tx => who.append(tx, { request_id: newRef(), actor_type: 'admin', actor_id: 'owner',
      event: 'admin_login', client_ip: '10.0.0.5', result: 'ok', detail: { replaced_session: false } }));
  }
})();
const quiet = { info() {}, warn() {}, error() {} };

function service() {
  return createAuditService({ query: auditQuery, reader: pool, view: { snapshot: async () => ({ upstreams: new Map() }) }, audit,
    transaction: fn => withTransaction(pool, fn), log: quiet, pageSize: 100 });
}

test('a check that runs while the purge and new appends run is intact or changed, never broken', async () => {
  await root.query('DELETE FROM alphabot_audit.audit_log');   // the throwaway test database only
  await append(1000, oldAudit);   // about to be purged
  await append(500);

  const svc = service();
  assert.equal(svc.startVerify({ username: 'owner' }, 'A-VERIFY').ok, true);
  const [deleted] = await Promise.all([purge(pool, 90), append(25)]);
  await svc.idle();

  assert.ok(deleted >= 1000, `${deleted} rows purged`);
  const result = svc.verifyStatus();
  assert.equal(result.state, 'done');
  assert.ok(['intact', 'changed'].includes(result.status), `status ${result.status}`);
  assert.notEqual(result.status, 'broken');
  assert.deepEqual((await verifyAll(pool)).status, 'intact', 'a plain check afterwards is intact');
});

test('after the purge, a check is intact and reports the span of what is left', async () => {
  const svc = service();
  svc.startVerify({ username: 'owner' }, 'A-VERIFY');
  await svc.idle();
  const result = svc.verifyStatus();
  assert.equal(result.status, 'intact');
  assert.ok(result.rows > 0);
  assert.ok(new Date(result.from) <= new Date(result.to));
  const [[last]] = await root.execute("SELECT detail, result FROM alphabot_audit.audit_log WHERE event = 'audit_verified' ORDER BY id DESC LIMIT 1");
  assert.equal(last.result, 'ok');
  assert.equal(JSON.parse(last.detail).status, 'intact');
});
