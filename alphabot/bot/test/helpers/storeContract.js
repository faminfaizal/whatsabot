'use strict';
// One set of checks for the admin store, run against the in-memory fake (unit) and real MySQL (db),
// so unit tests built on the fake can't drift from the real SQL.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

function storeContract(test, { getStore, getX }) {
  const now = new Date(Date.UTC(2026, 10, 20, 8, 0, 0, 250));
  const uniq = () => `t${crypto.randomBytes(4).toString('hex')}`;
  const base = u => ({ username: u, role: 'admin', password_hash: 'scrypt$15$8$1$x$y', must_change_password: true,
    otp_expires_at: new Date(now.getTime() + 72 * 3600_000), created_by: 'owner' });

  test('store: insert, then find by username and by id', async () => {
    const store = getStore(), x = getX(), u = uniq();
    const id = await store.insertAdmin(x, base(u), now);
    const byName = await store.findByUsername(x, u);
    const byId = await store.findById(x, id);
    assert.deepEqual(byName, byId);
    assert.equal(byName.id, id);
    assert.equal(byName.status, 'active');
    assert.equal(byName.must_change_password, true);
    assert.equal(byName.totp_secret_enc, null);
    assert.equal(byName.totp_last_step, null);
    assert.equal(byName.session_version, 0);
    assert.equal(byName.created_at.toISOString(), '2026-11-20T08:00:00.250Z');
    assert.equal(byName.otp_expires_at.toISOString(), '2026-11-23T08:00:00.250Z');
    assert.equal(await store.findByUsername(x, `${u}-missing`), null);
    assert.equal(await store.findById(x, 99_999_999), null);
  });

  test('store: usernames are unique', async () => {
    const store = getStore(), x = getX(), u = uniq();
    await store.insertAdmin(x, base(u), now);
    await assert.rejects(store.insertAdmin(x, base(u), now), err => err.code === 'ER_DUP_ENTRY');
  });

  test('store: updateAdmin changes only allowed columns', async () => {
    const store = getStore(), x = getX(), u = uniq();
    const id = await store.insertAdmin(x, base(u), now);
    assert.equal(await store.updateAdmin(x, id, { role: 'auditor', must_change_password: false, otp_expires_at: null }, now), 1);
    const a = await store.findById(x, id);
    assert.equal(a.role, 'auditor');
    assert.equal(a.must_change_password, false);
    assert.equal(a.otp_expires_at, null);
    await assert.rejects(store.updateAdmin(x, id, { username: 'renamed' }, now), TypeError);
    await assert.rejects(store.updateAdmin(x, id, { session_version: 9 }, now), TypeError);
    await assert.rejects(store.updateAdmin(x, id, {}, now), TypeError);
  });

  test('store: a TOTP step is accepted once, and never an earlier one (FR-006)', async () => {
    const store = getStore(), x = getX(), u = uniq();
    const id = await store.insertAdmin(x, base(u), now);
    assert.equal(await store.consumeTotpStep(x, id, 59_000_000), true);
    assert.equal(await store.consumeTotpStep(x, id, 59_000_000), false);
    assert.equal(await store.consumeTotpStep(x, id, 58_999_999), false);
    assert.equal(await store.consumeTotpStep(x, id, 59_000_001), true);
    assert.equal((await store.findById(x, id)).totp_last_step, 59_000_001);
  });

  test('store: bumpSessionVersion increments', async () => {
    const store = getStore(), x = getX(), u = uniq();
    const id = await store.insertAdmin(x, base(u), now);
    assert.equal(await store.bumpSessionVersion(x, id, now), true);
    assert.equal(await store.bumpSessionVersion(x, id, now), true);
    assert.equal((await store.findById(x, id)).session_version, 2);
  });

  test('store: lockActiveOwners lists active owners only', async () => {
    const store = getStore(), x = getX();
    const o1 = await store.insertAdmin(x, { ...base(uniq()), role: 'owner' }, now);
    const o2 = await store.insertAdmin(x, { ...base(uniq()), role: 'owner' }, now);
    const a1 = await store.insertAdmin(x, base(uniq()), now);
    await store.updateAdmin(x, o2, { status: 'disabled' }, now);
    const owners = await store.lockActiveOwners(x);
    assert.ok(owners.includes(o1));
    assert.ok(!owners.includes(o2));
    assert.ok(!owners.includes(a1));
  });

  test('store: settings and counts', async () => {
    const store = getStore(), x = getX();
    assert.equal(await store.getSetting(x, 'audit_retention_days'), '365');
    assert.equal(await store.getSetting(x, 'no_such_setting'), null);
    const before = await store.countAdmins(x);
    await store.insertAdmin(x, base(uniq()), now);
    assert.equal(await store.countAdmins(x), before + 1);
  });
}

module.exports = { storeContract };
