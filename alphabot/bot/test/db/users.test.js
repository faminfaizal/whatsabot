'use strict';
// T041 (FR-028, research W10, W18): re-approving a revoked user refreshes the same row; the last-seen batch writes
// every pending user.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { withTransaction } = require('../../lib/db');
const { createAudit } = require('../../lib/audit');
const { registrationStore: store } = require('../../lib/registrationStore');
const { createRegistrationService } = require('../../lib/registrationService');
const { newRef } = require('../../lib/requestRef');

const quiet = { info() {}, warn() {}, error() {} };
let pool;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

let seq = 0;
const phone = () => `6016${String(process.pid % 10000).padStart(4, '0')}${String(++seq).padStart(3, '0')}`;
const service = () => createRegistrationService({ store, audit: createAudit(), transaction: fn => withTransaction(pool, fn), reader: pool, log: quiet });
const admin = { type: 'admin', id: 'owner' };

test('FR-028: re-approving a revoked user refreshes the same row and keeps the LID', async () => {
  const svc = service();
  const p = phone();
  const lid = `8${p}`;
  const first = await svc.create({ phone: p, lid }, { name: 'Old Name', staffId: 'S-1', department: 'OLD', reason: 'first time' }, 'en', newRef('W'));
  const a = await svc.decide(first.ref, 'approve', admin, 'dashboard', {}, newRef());
  assert.equal(a.ok, true);
  const nocId = await withTransaction(pool, tx => store.insertRole(tx, { name: `R${seq}${process.pid % 1000}`.slice(0, 20), enabled: true }, new Date()));
  await withTransaction(pool, async tx => {
    await store.setUserExpiry(tx, a.userId, new Date('2027-01-01T00:00:00Z'), new Date());
    await store.setUserState(tx, a.userId, 'revoked', new Date());
  });

  const second = await svc.create({ phone: p }, { name: 'New Name', staffId: 'S-2', department: 'NEW', reason: 'second time' }, 'ms', newRef('W'));
  assert.equal(second.created, true, 'a revoked user may register again (FR-021)');
  const b = await svc.decide(second.ref, 'approve', admin, 'dashboard', { roleId: nocId }, newRef());
  assert.equal(b.userId, a.userId, 'the same users row');

  const u = await store.getUserById(pool, a.userId);
  assert.deepEqual([u.state, u.roleId, u.name, u.staffId, u.department, u.lang, u.accessExpiresAt, u.revokedAt, u.lid],
    ['active', nocId, 'New Name', 'S-2', 'NEW', 'ms', null, null, lid]);
  const [[n]] = await pool.execute('SELECT COUNT(*) AS n FROM alphabot.users WHERE phone = ?', [p]);
  assert.equal(Number(n.n), 1);
});

test('W18: the last-seen batch writes every pending user, in chunks of 500', async () => {
  const svc = service();
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const r = await svc.create({ phone: phone() }, { name: 'Seen User', staffId: 'S-3', department: 'NOC', reason: 'last seen' }, 'en', newRef('W'));
    ids.push((await svc.decide(r.ref, 'approve', admin, 'dashboard', {}, newRef())).userId);
  }
  const at = [new Date('2026-12-01T01:00:00.000Z'), new Date('2026-12-01T02:00:00.000Z'), new Date('2026-12-01T03:00:00.000Z')];
  const written = await store.touchLastSeen(pool, ids.map((id, i) => [id, at[i]]));
  assert.equal(written, 3);
  for (let i = 0; i < 3; i++) assert.equal((await store.getUserById(pool, ids[i])).lastSeenAt.toISOString(), at[i].toISOString());
});
