'use strict';
// T070: cli.js recover-owner with injected stdin (prompt) and stdout (out) (contracts/operator.md §4; FR-040).
const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../../cli');
const passwords = require('../../lib/passwords');
const { OTP_TTL_MS } = require('../../lib/adminService');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');

const ENV = { BOT_SECRET: 's'.repeat(40), ADMIN_ORIGIN: 'http://10.49.39.144:8061', DB_HOST: '10.49.39.144',
  DB_USER: 'alphabot_app', DB_PASSWORD: PLANTED.password, DB_CA_FILE: '/data/mysql-ca.pem' };

async function setup() {
  const clock = fakeClock();
  const env = createFakeEnv();
  const cap = captureLog();
  const hash = await passwords.hash('Seed-Password-0001');
  const add = (username, role, extra = {}) => env.store.insertAdmin(null, { username, role, password_hash: hash,
    must_change_password: false, otp_expires_at: null, created_by: null }, new Date(clock.now()))
    .then(async id => { if (Object.keys(extra).length) await env.store.updateAdmin(null, id, extra, new Date(clock.now())); return id; });
  const lines = [];
  const asked = [];
  const go = (argv, answers = []) => run(argv, { env: ENV, out: l => lines.push(l), log: cap.log, makePool: () => ({ end: async () => {} }),
    store: env.store, audit: env.audit, makeTransaction: () => env.transaction, now: clock.now,
    prompt: async q => { asked.push(q); if (!answers.length) throw new Error('cancelled'); return answers.shift(); } });
  return { clock, env, cap, add, lines, asked, go };
}

const ONE_TIME = 'Recovery-Pass-0001';

test('refuses anyone who is not an active owner, audited as denied, nothing changes', async () => {
  const c = await setup();
  await c.add('siti', 'admin');
  await c.add('ex', 'owner', { status: 'disabled' });
  await c.add('boss', 'owner');
  for (const name of ['siti', 'ex', 'nobody', 'Not Valid!']) {
    c.lines.length = 0;
    assert.equal(await c.go(['recover-owner', '--username', name, '--reset', '2fa']), 1, name);
    assert.deepEqual(c.lines, ['refused: not an active owner'], name);
  }
  assert.equal(c.env.records.length, 4);
  assert.ok(c.env.records.every(r => r.event === '2fa_reset' && r.result === 'denied' && r.actor_type === 'system' && r.detail.via === 'cli'));
  assert.deepEqual(c.asked, [], 'no password prompt for a refused user');
  assert.equal((await c.env.store.findByUsername(null, 'siti')).session_version, 0);
});

test('--reset 2fa clears the authenticator, bumps session_version and writes 2fa_reset (system, via cli)', async () => {
  const c = await setup();
  const id = await c.add('boss', 'owner', { totp_secret_enc: 'v1.a.b.c', totp_last_step: 7 });
  assert.equal(await c.go(['recover-owner', '--username', 'Boss', '--reset', '2fa']), 0);
  assert.deepEqual(c.lines, ['done: boss must enrol a new authenticator at next sign-in']);
  const row = await c.env.store.findById(null, id);
  assert.deepEqual([row.totp_secret_enc, row.totp_last_step, row.session_version, row.must_change_password], [null, null, 1, false]);
  const rec = c.env.records.at(-1);
  assert.deepEqual([rec.event, rec.actor_type, rec.actor_id, rec.target, rec.result, rec.detail], ['2fa_reset', 'system', 'system', 'boss', 'ok', { via: 'cli' }]);
  assert.deepEqual(c.asked, []);
});

test('--reset password asks twice, applies the policy, sets a 72 h expiry and keeps the authenticator', async () => {
  const c = await setup();
  const id = await c.add('boss', 'owner', { totp_secret_enc: 'v1.a.b.c' });
  assert.equal(await c.go(['recover-owner', '--reset', 'password', '--username', 'boss'], [ONE_TIME, ONE_TIME]), 0);
  assert.deepEqual(c.lines, ['done: give boss the one-time password you typed; it expires in 72 h']);
  assert.equal(c.asked.length, 2);
  const row = await c.env.store.findById(null, id);
  assert.ok(await passwords.verify(ONE_TIME, row.password_hash));
  assert.deepEqual([row.must_change_password, row.session_version, row.totp_secret_enc], [true, 1, 'v1.a.b.c']);
  assert.equal(row.otp_expires_at.getTime(), c.clock.now() + OTP_TTL_MS);
  const rec = c.env.records.at(-1);
  assert.deepEqual([rec.event, rec.actor_type, rec.target, rec.result, rec.detail], ['password_reset', 'system', 'boss', 'ok', { via: 'cli' }]);
});

test('password mode: a mismatch, a weak password or a cancel changes nothing', async () => {
  const c = await setup();
  const id = await c.add('boss', 'owner');
  const before = JSON.stringify(await c.env.store.findById(null, id));
  assert.equal(await c.go(['recover-owner', '--username', 'boss', '--reset', 'password'], [ONE_TIME, 'Different-Pass-0002']), 1);
  assert.equal(c.lines.pop(), 'refused: the two entries differ');
  for (const weak of ['short', 'boss', 'admin123']) {
    assert.equal(await c.go(['recover-owner', '--username', 'boss', '--reset', 'password'], [weak, weak]), 1, weak);
    assert.match(c.lines.pop(), /^refused: the password must be 12 to 128 characters/);
  }
  assert.equal(await c.go(['recover-owner', '--username', 'boss', '--reset', 'password']), 1);
  assert.equal(c.lines.pop(), 'cancelled');
  assert.equal(JSON.stringify(await c.env.store.findById(null, id)), before);
  assert.deepEqual(c.env.events(), []);
});

test('FR-040: no secret reaches the output or the log, and bad arguments print usage', async () => {
  const c = await setup();
  await c.add('boss', 'owner');
  await c.go(['recover-owner', '--username', 'boss', '--reset', 'password'], [PLANTED.oneTimePassword, PLANTED.oneTimePassword]);
  c.env.failAuditOnce('2fa_reset');
  const failed = await c.go(['recover-owner', '--username', 'boss', '--reset', '2fa']);
  assert.equal(failed, 1);
  assert.match(c.lines.at(-1), /^error: could not recover the owner \(ref A-[0-9A-HJKMNP-TV-Z]{6}\)$/);
  assert.deepEqual(findLeaks(c.lines.join('\n') + c.cap.text() + JSON.stringify(c.env.records)), []);
  assert.ok(!c.lines.join('\n').includes('scrypt'));

  for (const argv of [['recover-owner'], ['recover-owner', '--username', 'boss'], ['recover-owner', '--username', 'boss', '--reset', 'nope'],
    ['recover-owner', '--reset', '2fa', '--reset', 'password'], ['recover-owner', '--username', 'boss', '--reset', '2fa', 'x']]) {
    c.lines.length = 0;
    assert.equal(await c.go(argv), 1, argv.join(' '));
    assert.match(c.lines[0], /^usage: node cli\.js verify-audit \| recover-owner/);
  }
});
