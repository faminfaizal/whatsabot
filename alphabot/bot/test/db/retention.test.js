'use strict';
// T054 (FR-039, FR-039a, SC-011; research W19): the two daily retention jobs, on back-dated rows in real MySQL.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { withTransaction } = require('../../lib/db');
const { createAudit } = require('../../lib/audit');
const { registrationStore: store } = require('../../lib/registrationStore');
const { createRetention } = require('../../lib/retention');
const { newRef } = require('../../lib/requestRef');

const DAY = 24 * 60 * 60_000;
let pool;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

let seq = 0;
const phone = () => `6015${String(process.pid % 10000).padStart(4, '0')}${String(++seq).padStart(3, '0')}`;
const ago = days => new Date(Date.now() - days * DAY);
const retention = () => createRetention({ store, audit: createAudit(), transaction: fn => withTransaction(pool, fn), newRef });

// A registration decided `days` ago with the given status.
async function decided(status, days, userId = null) {
  const id = await withTransaction(pool, async tx => {
    const r = await store.insertRegistration(tx, { phone: phone(), name: 'Old Person', staffId: 'S-1', department: 'NOC',
      reason: 'retention test', lang: 'en', expiresAt: ago(days - 3) }, ago(days + 1));
    return r.id;
  });
  if (status !== 'pending') {
    await pool.execute('UPDATE alphabot.registrations SET status = ?, decided_at = ?, user_id = ? WHERE id = ?', [status, ago(days), userId, id]);
  }
  return id;
}

async function user(state, revokedDaysAgo) {
  const [[role]] = await pool.execute("SELECT id FROM alphabot.roles WHERE name = 'STAFF'");
  const [res] = await pool.execute(`INSERT INTO alphabot.users (phone, lid, name, staff_id, department, lang, role_id, state,
    revoked_at, created_at, updated_at) VALUES (?, ?, 'Old Person', 'S-1', 'NOC', 'en', ?, ?, ?, ?, ?)`,
  [phone(), `7${seq}${process.pid}`, role.id, state, revokedDaysAgo === null ? null : ago(revokedDaysAgo), ago(400), ago(400)]);
  return Number(res.insertId);
}

const exists = async id => (await pool.execute('SELECT id FROM alphabot.registrations WHERE id = ?', [id]))[0].length === 1;

async function lastRecord(event) {
  const [rows] = await pool.execute('SELECT actor_id, target, result, detail FROM alphabot_audit.audit_log WHERE event = ? ORDER BY id DESC LIMIT 1', [event]);
  if (!rows.length) return null;
  const r = rows[0];
  return { ...r, detail: typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail };
}

test('FR-039: rejected and expired registrations go 30 days after the decision; pending and approved stay', async () => {
  const oldRejected = await decided('rejected', 31);
  const oldExpired = await decided('expired', 31);
  const recentRejected = await decided('rejected', 29);
  const oldApproved = await decided('approved', 40);
  const oldPending = await decided('pending', 40);
  const n = await retention().purgeRegistrations();
  assert.ok(n >= 2);
  assert.deepEqual(await Promise.all([oldRejected, oldExpired, recentRejected, oldApproved, oldPending].map(exists)),
    [false, false, true, true, true]);
  assert.deepEqual(await lastRecord('registrations_purged'), { actor_id: 'system', target: null, result: 'ok', detail: { count: n } });
  assert.equal(await retention().purgeRegistrations(), 0, 'a second run removes nothing');
});

test('FR-039a: a revoked user\'s details go 365 days after revocation; the row, its id and newer users stay', async () => {
  const old = await user('revoked', 366);
  const recent = await user('revoked', 364);
  const active = await user('active', null);
  const oldApproval = await decided('approved', 500, old);
  const n = await retention().purgeUsers();
  assert.ok(n >= 1);
  const u = await store.getUserById(pool, old);
  assert.deepEqual([u.id, u.phone, u.lid, u.name, u.staffId, u.department, u.state], [old, null, null, null, null, null, 'revoked']);
  assert.ok(u.purgedAt);
  assert.equal(await exists(oldApproval), false, 'the approved registration holding the same details goes too');
  for (const id of [recent, active]) assert.ok((await store.getUserById(pool, id)).phone, `user ${id} kept`);
  assert.deepEqual(await lastRecord('users_purged'), { actor_id: 'system', target: null, result: 'ok', detail: { count: n } });
  assert.equal(await retention().purgeUsers(), 0, 'already purged users are not counted again');
});
