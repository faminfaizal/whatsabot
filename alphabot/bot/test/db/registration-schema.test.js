'use strict';
// T006: migration 004 (data-model.md roles, users, registrations, approvers, settings rows), as alphabot_app.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');

let pool;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

// Unique per test file run, so rows never clash with other DB tests.
let seq = 0;
const phone = () => `6019${String(process.pid % 10000).padStart(4, '0')}${String(++seq).padStart(3, '0')}`;
const NOW = new Date('2026-12-08T08:00:00.000Z');
const LATER = new Date('2026-12-11T08:00:00.000Z');

async function insertRegistration(x, { ph, status = 'pending' }) {
  const [r] = await x.execute(
    `INSERT INTO alphabot.registrations (ref, phone, name, staff_id, department, reason, lang, status, created_at, expires_at)
     VALUES (?, ?, 'Test Name', 'S-1', 'NOC', 'testing', 'en', ?, ?, ?)`,
    [`X-${process.pid}-${++seq}`, ph, status, NOW, LATER]);
  return r.insertId;
}

test('migration 004 applies on top of 001-003, and a second run skips it', async () => {
  const out = [];
  assert.equal(await h.runMigrateAgain(line => out.push(line)), 0);
  assert.ok(out.includes('skip 004_registration'), out.join('\n'));
  assert.equal(out.at(-1), 'ok');
});

test('STAFF is seeded enabled and group-grantable, and is the default role', async () => {
  const [[staff]] = await pool.execute("SELECT id, name, enabled, group_grantable FROM alphabot.roles WHERE name = 'STAFF'");
  assert.ok(staff);
  assert.equal(Number(staff.enabled), 1);
  assert.equal(Number(staff.group_grantable), 1);
  const [rows] = await pool.execute(
    "SELECT name, value FROM alphabot.settings WHERE name IN ('admin_group_jid', 'registration_expiry_hours', 'default_role_id') ORDER BY name");
  assert.deepEqual(rows.map(r => [r.name, r.value]), [
    ['admin_group_jid', ''],
    ['default_role_id', String(staff.id)],
    ['registration_expiry_hours', '72'],
  ]);
});

test('one pending registration per number; a pending and a rejected one may coexist', async () => {
  const ph = phone();
  await insertRegistration(pool, { ph, status: 'rejected' });
  await insertRegistration(pool, { ph, status: 'pending' });
  await assert.rejects(insertRegistration(pool, { ph, status: 'pending' }),
    e => e.code === 'ER_DUP_ENTRY' && /uq_registrations_pending_phone/.test(e.message));
  const [rows] = await pool.execute('SELECT status, pending_phone FROM alphabot.registrations WHERE phone = ? ORDER BY id', [ph]);
  assert.deepEqual(rows.map(r => [r.status, r.pending_phone]), [['rejected', null], ['pending', ph]]);
});

test('roles.name is unique ignoring case', async () => {
  const name = `CASE${process.pid % 100000}`.slice(0, 20);
  await pool.execute('INSERT INTO alphabot.roles (name, created_at, updated_at) VALUES (?, ?, ?)', [name, NOW, NOW]);
  await assert.rejects(
    pool.execute('INSERT INTO alphabot.roles (name, created_at, updated_at) VALUES (?, ?, ?)', [name.toLowerCase(), NOW, NOW]),
    e => e.code === 'ER_DUP_ENTRY');
});

test('users.phone and users.lid are unique', async () => {
  const [[staff]] = await pool.execute("SELECT id FROM alphabot.roles WHERE name = 'STAFF'");
  const insert = (ph, lid) => pool.execute(
    `INSERT INTO alphabot.users (phone, lid, name, staff_id, department, lang, role_id, state, created_at, updated_at)
     VALUES (?, ?, 'Test Name', 'S-1', 'NOC', 'en', ?, 'active', ?, ?)`, [ph, lid, staff.id, NOW, NOW]);
  const a = phone();
  const lid = `9${a}`;
  await insert(a, lid);
  await assert.rejects(insert(a, null), e => e.code === 'ER_DUP_ENTRY');
  await assert.rejects(insert(phone(), lid), e => e.code === 'ER_DUP_ENTRY');
  await insert(phone(), null);
  await insert(phone(), null);   // many users without a LID
});

test('migration 005: a summary\'s message id is stored once and finds its registration (decisions by reply)', async () => {
  const { registrationStore: store } = require('../../lib/registrationStore');
  const ph = phone();
  const id = await insertRegistration(pool, { ph });
  const msgId = `3EB0TEST${process.pid}${seq}`;
  await store.markPosted(pool, id, NOW, msgId);
  await store.markPosted(pool, id, LATER, 'SECOND-POST');   // already posted: unchanged
  const r = await store.getRegistrationByGroupMsgId(pool, msgId);
  assert.equal(r.id, id);
  assert.equal(r.groupMsgId, msgId);
  assert.equal(await store.getRegistrationByGroupMsgId(pool, 'SECOND-POST'), null);
});
