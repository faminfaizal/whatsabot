'use strict';
// T055 / FR-019: two owners demote (or disable) each other at the same moment, from two processes. The
// lockActiveOwners row locks make exactly one change commit, so one active owner always remains.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const h = require('./harness');
const { adminStore } = require('../../lib/adminStore');
const { createAudit } = require('../../lib/audit');
const { createAdminService } = require('../../lib/adminService');
const { createSessionStore } = require('../../lib/sessions');
const { withTransaction } = require('../../lib/db');
const { newRef } = require('../../lib/requestRef');
const { captureLog } = require('../helpers/captureLog');

const pools = [];
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
});
test.after(async () => { await Promise.all(pools.map(p => p.end())); });

function service() {
  const pool = h.appPool();
  pools.push(pool);
  return { pool, admins: createAdminService({ store: adminStore, audit: createAudit(), transaction: fn => withTransaction(pool, fn),
    reader: pool, sessions: createSessionStore(), log: captureLog().log }) };
}

// Only these two owners are active: the throwaway DB's other owners (from earlier test files) are disabled first.
async function twoOwners(pool) {
  const root = await h.connect('root');
  try { await root.execute("UPDATE alphabot.admins SET status = 'disabled' WHERE role = 'owner'"); } finally { await root.end(); }
  const now = new Date();
  const ids = [];
  for (let i = 0; i < 2; i++) {
    ids.push(await adminStore.insertAdmin(pool, { username: `t055${crypto.randomBytes(4).toString('hex')}`, role: 'owner',
      password_hash: 'scrypt$15$8$1$x$y', must_change_password: false, otp_expires_at: null, created_by: null }, now));
  }
  return Promise.all(ids.map(id => adminStore.findById(pool, id)));
}

async function activeOwners(pool) {
  const [rows] = await pool.execute("SELECT id FROM alphabot.admins WHERE role = 'owner' AND status = 'active'");
  return rows.map(r => Number(r.id));
}

for (const [label, act] of [
  ['demote', (svc, actor, target) => svc.changeRole(actor, target.id, { role: 'admin' })],
  ['disable', (svc, actor, target) => svc.disable(actor, target.id)],
]) {
  test(`two owners ${label} each other at once: exactly one commits, one active owner remains`, async () => {
    const a = service(), b = service();
    for (let round = 0; round < 5; round++) {
      const [o1, o2] = await twoOwners(a.pool);
      const results = await Promise.all([
        act(a.admins, { ...o1, ref: newRef() }, o2),
        act(b.admins, { ...o2, ref: newRef() }, o1),
      ]);
      const codes = results.map(r => (r.ok ? 'ok' : r.code)).sort();
      assert.deepEqual(codes, ['last_owner', 'ok'], `round ${round}`);
      const left = await activeOwners(a.pool);
      assert.equal(left.length, 1, `round ${round}: one active owner remains`);
      assert.ok([o1.id, o2.id].includes(left[0]));
    }
  });
}
