'use strict';
// T032 (FR-019, FR-020, FR-027, FR-042a, FR-044; research W8, W9): the registration rules that need real MySQL locks.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { withTransaction } = require('../../lib/db');
const { createAudit, AuditUnavailableError } = require('../../lib/audit');
const { registrationStore: store } = require('../../lib/registrationStore');
const { createRegistrationService } = require('../../lib/registrationService');
const { newRef } = require('../../lib/requestRef');

const quiet = { info() {}, warn() {}, error() {} };
let pool;
let failNext = null;
const realAudit = createAudit();
const audit = {
  append: async (tx, rec) => {
    if (failNext && failNext === `${rec.event}:${rec.result}`) {
      failNext = null;
      throw new AuditUnavailableError('forced for the test');
    }
    return realAudit.append(tx, rec);
  },
};

test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

const service = () => createRegistrationService({ store, audit, transaction: fn => withTransaction(pool, fn), reader: pool, log: quiet });

let seq = 0;
const phone = () => `6017${String(process.pid % 10000).padStart(4, '0')}${String(++seq).padStart(3, '0')}`;
const FIELDS = { name: 'Test Person', staffId: 'S-9000', department: 'NOC', reason: 'database test' };

async function recordsFor(target) {
  const [rows] = await pool.execute(
    'SELECT event, actor_id, result, detail FROM alphabot_audit.audit_log WHERE target = ? ORDER BY id', [target]);
  return rows.map(r => ({ ...r, detail: typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail }));
}

test('FR-020: two submissions from one number at the same moment make one registration; the loser gets its ref', async () => {
  const svc = service();
  const p = phone();
  const [a, b] = await Promise.all([svc.create({ phone: p }, FIELDS, 'en', newRef('W')), svc.create({ phone: p }, FIELDS, 'en', newRef('W'))]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual([a.created, b.created].sort(), [false, true]);
  assert.equal(a.ref, b.ref);
  const [[n]] = await pool.execute('SELECT COUNT(*) AS n FROM alphabot.registrations WHERE phone = ?', [p]);
  assert.equal(Number(n.n), 1);
  assert.equal((await recordsFor(a.ref)).filter(r => r.event === 'join_requested').length, 1);
});

test('FR-027: approve, reject and the expiry sweep on one registration at once: exactly one wins', async () => {
  for (let round = 0; round < 5; round++) {
    const svc = service();
    const p = phone();
    const reg = await withTransaction(pool, tx => store.insertRegistration(tx, { phone: p, ...FIELDS, lang: 'en',
      expiresAt: new Date(Date.now() - 1000) }, new Date()));
    const [approve, reject] = await Promise.all([
      svc.decide(reg.ref, 'approve', { type: 'admin', id: 'owner' }, 'dashboard', {}, newRef()),
      svc.decide(reg.ref, 'reject', { type: 'approver', id: 'AP-1' }, 'group', { reason: 'race' }, newRef('W')),
      svc.expireDue(),
    ]);
    const recs = await recordsFor(reg.ref);
    const oks = recs.filter(r => r.result === 'ok');
    assert.equal(oks.length, 1, `round ${round}: one winner (${recs.map(r => `${r.event}:${r.result}`).join(', ')})`);
    const lostPeople = [approve, reject].filter(r => !r.ok);
    for (const r of lostPeople) assert.equal(r.code, 'already_decided');
    const denied = recs.filter(r => r.result === 'denied');
    assert.equal(denied.length, lostPeople.length, 'each losing person writes one denied record; a losing sweep writes none');
    for (const d of denied) assert.equal(d.detail.why, 'already_decided');
    const [[row]] = await pool.execute('SELECT status FROM alphabot.registrations WHERE id = ?', [reg.id]);
    const winner = { user_approved: 'approved', user_rejected: 'rejected', registration_expired: 'expired' }[oks[0].event];
    assert.equal(row.status, winner);
  }
});

test('FR-044: when the decision\'s audit record can\'t be written, the registration stays pending and no user exists', async () => {
  const svc = service();
  const p = phone();
  const created = await svc.create({ phone: p }, FIELDS, 'en', newRef('W'));
  failNext = 'user_approved:ok';
  const out = await svc.decide(created.ref, 'approve', { type: 'admin', id: 'owner' }, 'dashboard', {}, newRef());
  assert.deepEqual(out, { ok: false, code: 'unavailable' });
  const [[row]] = await pool.execute('SELECT status, notify_state, user_id FROM alphabot.registrations WHERE ref = ?', [created.ref]);
  assert.deepEqual({ ...row }, { status: 'pending', notify_state: null, user_id: null });
  const [users] = await pool.execute('SELECT id FROM alphabot.users WHERE phone = ?', [p]);
  assert.equal(users.length, 0);
  assert.deepEqual((await recordsFor(created.ref)).map(r => r.event), ['join_requested']);
});

test('FR-019: refs keep counting after rejected registrations are deleted', async () => {
  const svc = service();
  const first = await svc.create({ phone: phone() }, FIELDS, 'en', newRef('W'));
  await svc.decide(first.ref, 'reject', { type: 'admin', id: 'owner' }, 'dashboard', {}, newRef());
  await pool.execute('DELETE FROM alphabot.registrations WHERE ref = ?', [first.ref]);
  const next = await svc.create({ phone: phone() }, FIELDS, 'en', newRef('W'));
  const n = ref => Number(ref.slice(3));
  assert.ok(n(next.ref) > n(first.ref), `${next.ref} after ${first.ref}`);
  assert.match(next.ref, /^RG-\d{4,}$/);
});
