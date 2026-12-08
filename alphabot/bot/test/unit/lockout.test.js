'use strict';
// T059: sign-in lockout (FR-014, FR-017, FR-017a, SC-010), through the auth service with the fake clock, store and audit.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuthService } = require('../../lib/authService');
const { createSessionStore } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { createLockout } = require('../../lib/lockout');
const passwords = require('../../lib/passwords');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');

const PW = 'Seed-Password-0001';
const MIN = 60_000;

async function setup({ max } = {}) {
  const clock = fakeClock();
  const env = createFakeEnv();
  const cap = captureLog();
  let auth;
  const pending = [];
  const lockout = createLockout({ now: clock.now, max, onEnded: info => pending.push(auth.recordLockoutEnded(info)) });
  auth = createAuthService({ store: env.store, audit: env.audit, transaction: env.transaction, sessions: createSessionStore({ now: clock.now }),
    secretBox: createSecretBox('s'.repeat(40)), log: cap.log, now: clock.now, lockout });
  const hash = await passwords.hash(PW);
  for (const u of ['owner', 'siti']) {
    await env.store.insertAdmin(null, { username: u, role: 'owner', password_hash: hash, must_change_password: false,
      otp_expires_at: null, created_by: null }, new Date(clock.now()));
  }
  let n = 0;
  const login = (username, password, ip) => auth.login({ username, password, ip, ref: `A-LOCK${String(n++ % 100).padStart(2, '0')}` });
  const flush = () => Promise.all(pending.splice(0));
  const count = ev => env.records.filter(r => r.event === ev).length;
  return { clock, env, cap, auth, lockout, login, flush, count };
}

const BAD = 'Wrong-Password-0003';

test('5 failures from one IP lock it: the 6th is refused even with the right credentials (SC-010)', async () => {
  const c = await setup();
  for (let i = 0; i < 5; i++) {
    // Different usernames, so only the IP reaches 5.
    assert.deepEqual(await c.login(i % 2 ? 'owner' : `nobody${i}`, BAD, '10.0.0.5'), { ok: false, code: 'auth_failed' });
  }
  assert.equal(c.count('admin_lockout'), 1);
  assert.deepEqual(c.env.records.find(r => r.event === 'admin_lockout').detail, { scope: 'ip' });
  const refused = await c.login('siti', PW, '10.0.0.5');
  assert.deepEqual(refused, { ok: false, code: 'locked' }, 'correct credentials, still refused (named as a lockout: amended FR-008)');
  assert.equal((await c.login('siti', PW, '10.0.0.6')).ok, true, 'another IP is not affected');
});

test('5 failures for one username lock it, from any IP', async () => {
  const c = await setup();
  for (let i = 0; i < 5; i++) await c.login('Owner', BAD, `10.0.1.${i}`);   // case-insensitive, five different IPs
  assert.equal(c.count('admin_lockout'), 1);
  assert.deepEqual(c.env.records.find(r => r.event === 'admin_lockout').detail, { scope: 'username' });
  assert.equal((await c.login('owner', PW, '10.0.9.9')).ok, false, 'the right password from a new IP is refused');
  assert.equal((await c.login('siti', PW, '10.0.9.9')).ok, true, 'another username is fine');
});

test('the lockout check happens before the password is checked', async () => {
  const c = await setup();
  for (let i = 0; i < 5; i++) await c.login('owner', BAD, '10.0.0.5');
  let verified = 0;
  const realVerify = passwords.verify, realDummy = passwords.verifyDummy;
  passwords.verify = async (...a) => { verified++; return realVerify(...a); };
  passwords.verifyDummy = async (...a) => { verified++; return realDummy(...a); };
  try {
    await c.login('owner', PW, '10.0.0.5');
    await c.login('nobody', PW, '10.0.0.5');
  } finally { passwords.verify = realVerify; passwords.verifyDummy = realDummy; }
  assert.equal(verified, 0, 'no password work for a locked attempt');
});

test('FR-017a: 1,000 refusals then expiry give exactly 5 admin_login_failed, 1 admin_lockout and 1 admin_lockout_ended (refused: 1000)', async () => {
  const c = await setup();
  for (let i = 0; i < 5; i++) await c.login('owner', BAD, '10.0.0.5');
  for (let i = 0; i < 1000; i++) await c.login('owner', BAD, '10.0.0.5');
  assert.equal(c.count('admin_login_failed'), 5);
  assert.equal(c.count('admin_lockout'), 2, 'one for the IP and one for the username, both at the 5th failure');
  assert.equal(c.count('admin_lockout_ended'), 0);

  c.clock.advance(15 * MIN);
  c.lockout.sweep();
  await c.flush();
  const ended = c.env.records.filter(r => r.event === 'admin_lockout_ended');
  assert.deepEqual(ended.map(r => r.detail).sort((a, b) => a.scope.localeCompare(b.scope)),
    [{ scope: 'ip', refused: 1000 }, { scope: 'username', refused: 1000 }]);
  assert.ok(ended.every(r => r.actor_type === 'system' && r.actor_id === 'system' && r.result === 'rate_limited'));
  assert.equal(c.count('admin_login_failed'), 5, 'refusals wrote no record');
  assert.equal((await c.login('owner', PW, '10.0.0.5')).ok, true, 'the lockout is over');
  c.lockout.sweep();
  await c.flush();
  assert.equal(c.count('admin_lockout_ended'), 2, 'each lockout ends once');
});

test('an entry evicted by the cap also writes admin_lockout_ended', async () => {
  const c = await setup({ max: 2 });
  for (let i = 0; i < 5; i++) await c.login('owner', BAD, '10.0.0.5');   // locks ip 10.0.0.5 and username owner
  await c.login('owner', PW, '10.0.0.5');   // one refusal
  // Two other IPs push 10.0.0.5 out of the IP map, and two other usernames push "owner" out of the username map.
  await c.login('a1', BAD, '10.0.0.6');
  await c.login('a2', BAD, '10.0.0.7');
  await c.flush();
  const ended = c.env.records.filter(r => r.event === 'admin_lockout_ended').map(r => r.detail);
  assert.deepEqual(ended.sort((x, y) => x.scope.localeCompare(y.scope)), [{ scope: 'ip', refused: 1 }, { scope: 'username', refused: 1 }]);
  assert.deepEqual(c.lockout.sizes(), { ip: 2, username: 2 }, 'the cap holds');
});

test('unknown usernames are counted and recorded as "unknown"', async () => {
  const c = await setup();
  for (let i = 0; i < 5; i++) await c.login('ghost', BAD, `10.0.2.${i}`);
  assert.ok(c.env.records.filter(r => r.event === 'admin_login_failed').every(r => r.actor_id === 'unknown'));
  assert.equal(c.count('admin_lockout'), 1);
  assert.equal(c.env.records.find(r => r.event === 'admin_lockout').actor_id, 'unknown');
  assert.deepEqual(await c.login('ghost', PW, '10.0.3.1'), { ok: false, code: 'locked' }, 'an unknown username locks the same way');
});

test('failures older than 15 minutes don\'t count; a wrong current password in a password change does', async () => {
  const c = await setup();
  for (let i = 0; i < 4; i++) await c.login('owner', BAD, '10.0.0.5');
  c.clock.advance(16 * MIN);
  await c.login('owner', BAD, '10.0.0.5');
  assert.equal(c.count('admin_lockout'), 0, 'the window slid past the first four');

  const id = 1;
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(await c.auth.changeOwnPassword({ adminId: id, currentPassword: BAD, newPassword: 'Another-Good-Pass-0004', ip: '10.0.0.5', ref: 'A-LOCK99' }),
      { ok: false, code: 'auth_failed' });
  }
  assert.equal(c.count('admin_lockout'), 2, 'the password change failures reached 5 with the sign-in failure');
  assert.deepEqual(await c.auth.changeOwnPassword({ adminId: id, currentPassword: PW, newPassword: 'Another-Good-Pass-0004', ip: '10.0.0.5', ref: 'A-LOCK99' }),
    { ok: false, code: 'auth_failed' }, 'locked: even the right current password is refused');
});

test('FR-014: a new instance starts at zero', async () => {
  const c = await setup();
  for (let i = 0; i < 5; i++) await c.login('owner', BAD, '10.0.0.5');
  assert.equal((await c.login('owner', PW, '10.0.0.5')).ok, false);
  const fresh = createLockout({ now: c.clock.now });
  const auth = createAuthService({ store: c.env.store, audit: c.env.audit, transaction: c.env.transaction,
    sessions: createSessionStore({ now: c.clock.now }), secretBox: createSecretBox('s'.repeat(40)), log: c.cap.log, now: c.clock.now, lockout: fresh });
  assert.equal((await auth.login({ username: 'owner', password: PW, ip: '10.0.0.5', ref: 'A-LOCK98' })).ok, true);
});
