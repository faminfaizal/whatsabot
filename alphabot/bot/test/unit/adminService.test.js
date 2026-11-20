'use strict';
// T053: the owner's admin actions (FR-018 to FR-021), on the in-memory store and audit.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminService, OTP_TTL_MS } = require('../../lib/adminService');
const { createAuthService } = require('../../lib/authService');
const { createSessionStore } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const passwords = require('../../lib/passwords');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');

const OTP = 'One-Time-Pass-0001';

async function setup() {
  const clock = fakeClock();
  const env = createFakeEnv();
  const sessions = createSessionStore({ now: clock.now });
  const cap = captureLog();
  const deps = { store: env.store, audit: env.audit, transaction: env.transaction, reader: null, sessions, log: cap.log, now: clock.now };
  const admins = createAdminService(deps);
  const auth = createAuthService({ ...deps, secretBox: createSecretBox('s'.repeat(40)) });
  const hash = await passwords.hash('Seed-Password-0001');
  const seed = async (username, role, extra = {}) => {
    const id = await env.store.insertAdmin(null, { username, role, password_hash: hash, must_change_password: false,
      otp_expires_at: null, created_by: null }, new Date(clock.now()));
    if (Object.keys(extra).length) await env.store.updateAdmin(null, id, extra, new Date(clock.now()));
    return id;
  };
  let n = 0;
  // The actor as the session check would hand it over: the fresh row, plus the request ref.
  const as = async id => ({ ...(await env.store.findById(null, id)), ref: `A-TEST${String(n++ % 100).padStart(2, '0')}` });
  const signIn = async id => {
    const a = await env.store.findById(null, id);
    return sessions.create({ adminId: a.id, username: a.username, sessionVersion: a.session_version }).token;
  };
  return { clock, env, sessions, cap, admins, auth, seed, as, signIn };
}

const last = env => env.records.at(-1);

test('add: username rules, case-insensitive uniqueness, role, one-time password policy, 72 h expiry, admin_added', async () => {
  const c = await setup();
  const owner = await c.seed('owner', 'owner');
  const r = await c.admins.addAdmin(await c.as(owner), { username: 'Siti', role: 'admin', oneTimePassword: OTP });
  assert.deepEqual(r, { ok: true, id: 2 });
  const siti = await c.env.store.findById(null, 2);
  assert.equal(siti.username, 'siti');
  assert.equal(siti.role, 'admin');
  assert.equal(siti.must_change_password, true);
  assert.equal(siti.otp_expires_at.getTime(), c.clock.now() + OTP_TTL_MS);
  assert.equal(siti.created_by, 'owner');
  assert.ok(await passwords.verify(OTP, siti.password_hash));
  assert.deepEqual(last(c.env), { request_id: last(c.env).request_id, actor_type: 'admin', actor_id: 'owner',
    event: 'admin_added', target: 'siti', result: 'ok', detail: { role: 'admin' } });

  const o = await c.as(owner);
  assert.deepEqual(await c.admins.addAdmin(o, { username: 'SITI', role: 'auditor', oneTimePassword: OTP }), { ok: false, code: 'taken' });
  for (const username of ['ab', 'has space', 'x'.repeat(33), '+60123456789', undefined, 5]) {
    assert.deepEqual(await c.admins.addAdmin(o, { username, role: 'admin', oneTimePassword: OTP }), { ok: false, code: 'invalid' }, String(username));
  }
  for (const role of ['root', 'Owner', '', undefined]) {
    assert.deepEqual(await c.admins.addAdmin(o, { username: 'ali', role, oneTimePassword: OTP }), { ok: false, code: 'invalid' }, String(role));
  }
  for (const oneTimePassword of ['short', 'ali', 'admin123', undefined]) {
    assert.deepEqual(await c.admins.addAdmin(o, { username: 'ali', role: 'admin', oneTimePassword }),
      { ok: false, code: 'invalid_password' }, String(oneTimePassword));
  }
  assert.equal(await c.env.store.countAdmins(), 2);
  assert.deepEqual(c.env.events(), ['admin_added'], 'refused input is not audited; only the add is');
});

test('role change: from/to in the audit, and the new role applies on the target\'s next request', async () => {
  const c = await setup();
  const owner = await c.seed('owner', 'owner');
  const siti = await c.seed('siti', 'admin');
  const token = await c.signIn(siti);
  assert.equal((await c.auth.authenticate(token)).admin.role, 'admin');
  assert.deepEqual(await c.admins.changeRole(await c.as(owner), siti, { role: 'owner' }), { ok: true });
  assert.deepEqual(last(c.env).detail, { from: 'admin', to: 'owner' });
  assert.equal(last(c.env).target, 'siti');
  const again = await c.auth.authenticate(token);
  assert.ok(again, 'a role change does not end the session');
  assert.equal(again.admin.role, 'owner');
  assert.deepEqual(await c.admins.changeRole(await c.as(owner), siti, { role: 'superuser' }), { ok: false, code: 'invalid' });
  assert.deepEqual(await c.admins.changeRole(await c.as(owner), 99, { role: 'admin' }), { ok: false, code: 'not_found' });
  assert.deepEqual(await c.admins.changeRole(await c.as(owner), 0, { role: 'admin' }), { ok: false, code: 'not_found' });
});

test('disable ends the target\'s sessions; enable sets a new one-time password, clears TOTP and forces a change', async () => {
  const c = await setup();
  const owner = await c.seed('owner', 'owner');
  const siti = await c.seed('siti', 'admin', { totp_secret_enc: 'v1.x.y.z', totp_last_step: 5 });
  const token = await c.signIn(siti);
  assert.deepEqual(await c.admins.disable(await c.as(owner), siti), { ok: true });
  assert.equal(c.sessions.get(token), null, 'the in-memory session is gone');
  assert.equal(await c.auth.authenticate(token), null);
  const off = await c.env.store.findById(null, siti);
  assert.equal(off.status, 'disabled');
  assert.equal(off.session_version, 1);
  assert.equal(last(c.env).event, 'admin_disabled');

  const o = await c.as(owner);
  assert.deepEqual(await c.admins.enable(o, siti, { oneTimePassword: 'siti' }), { ok: false, code: 'invalid_password' });
  assert.deepEqual(await c.admins.enable(o, siti, { oneTimePassword: OTP }), { ok: true });
  const on = await c.env.store.findById(null, siti);
  assert.equal(on.status, 'active');
  assert.equal(on.must_change_password, true);
  assert.equal(on.totp_secret_enc, null);
  assert.equal(on.totp_last_step, null);
  assert.equal(on.otp_expires_at.getTime(), c.clock.now() + OTP_TTL_MS);
  assert.ok(await passwords.verify(OTP, on.password_hash));
  assert.equal(last(c.env).event, 'admin_enabled');
  assert.deepEqual(await c.admins.enable(o, siti, { oneTimePassword: OTP }), { ok: false, code: 'invalid' }, 'only a disabled admin');
});

test('reset 2FA clears the authenticator and ends sessions; reset password keeps it and ends sessions', async () => {
  const c = await setup();
  const owner = await c.seed('owner', 'owner');
  const siti = await c.seed('siti', 'admin', { totp_secret_enc: 'v1.x.y.z', totp_last_step: 5 });

  let token = await c.signIn(siti);
  assert.deepEqual(await c.admins.reset2fa(await c.as(owner), siti), { ok: true });
  assert.equal(c.sessions.get(token), null);
  let row = await c.env.store.findById(null, siti);
  assert.equal(row.totp_secret_enc, null);
  assert.equal(row.must_change_password, false, 'the password is untouched');
  assert.deepEqual([last(c.env).event, last(c.env).detail], ['2fa_reset', { via: 'dashboard' }]);

  await c.env.store.updateAdmin(null, siti, { totp_secret_enc: 'v1.a.b.c' }, new Date(c.clock.now()));
  token = await c.signIn(siti);
  assert.deepEqual(await c.admins.resetPassword(await c.as(owner), siti, { oneTimePassword: OTP }), { ok: true });
  assert.equal(c.sessions.get(token), null);
  row = await c.env.store.findById(null, siti);
  assert.equal(row.totp_secret_enc, 'v1.a.b.c', 'FR-018: the authenticator stays enrolled');
  assert.equal(row.must_change_password, true);
  assert.equal(row.otp_expires_at.getTime(), c.clock.now() + OTP_TTL_MS);
  assert.deepEqual([last(c.env).event, last(c.env).detail], ['password_reset', { via: 'dashboard' }]);
  assert.deepEqual(await c.admins.resetPassword(await c.as(owner), siti, { oneTimePassword: 'x' }), { ok: false, code: 'invalid_password' });
});

test('revoke sessions ends them and bumps session_version (a copy of the cookie elsewhere fails too)', async () => {
  const c = await setup();
  const owner = await c.seed('owner', 'owner');
  const siti = await c.seed('siti', 'auditor');
  const token = await c.signIn(siti);
  assert.deepEqual(await c.admins.revokeSessions(await c.as(owner), siti), { ok: true });
  assert.equal(c.sessions.get(token), null);
  assert.equal((await c.env.store.findById(null, siti)).session_version, 1);
  assert.equal(last(c.env).event, 'admin_session_revoked');
  assert.equal((await c.env.store.findById(null, siti)).status, 'active', 'revoking is not disabling');
});

test('the last active owner can\'t be disabled or demoted: refused and audited as denied', async () => {
  const c = await setup();
  const owner = await c.seed('owner', 'owner');
  await c.seed('ex', 'owner', { status: 'disabled' });   // a disabled owner doesn't count
  const o = await c.as(owner);
  assert.deepEqual(await c.admins.disable(o, owner), { ok: false, code: 'last_owner' });
  assert.deepEqual([last(c.env).event, last(c.env).result, last(c.env).target], ['admin_disabled', 'denied', 'owner']);
  assert.deepEqual(await c.admins.changeRole(o, owner, { role: 'admin' }), { ok: false, code: 'last_owner' });
  assert.deepEqual([last(c.env).event, last(c.env).result, last(c.env).detail], ['admin_role_changed', 'denied', { from: 'owner', to: 'admin' }]);
  const row = await c.env.store.findById(null, owner);
  assert.deepEqual([row.role, row.status], ['owner', 'active']);

  // With a second active owner, the first can step down.
  const second = await c.seed('second', 'owner');
  assert.deepEqual(await c.admins.changeRole(o, owner, { role: 'admin' }), { ok: true });
  assert.deepEqual(await c.admins.disable(await c.as(second), second), { ok: false, code: 'last_owner' });
  assert.deepEqual(await c.admins.changeRole(await c.as(second), owner, { role: 'owner' }), { ok: true }, 'promoting is always allowed');
});

test('FR-020: an admin or auditor is refused every owner action, audited as denied, and nothing changes', async () => {
  const c = await setup();
  const owner = await c.seed('owner', 'owner');
  const siti = await c.seed('siti', 'admin');
  const aud = await c.seed('aud', 'auditor');
  const before = JSON.stringify([...c.env.store._rows.values()]);
  for (const actorId of [siti, aud]) {
    const a = await c.as(actorId);
    const name = a.username;
    const calls = [
      ['admin_added', () => c.admins.addAdmin(a, { username: 'new1', role: 'owner', oneTimePassword: OTP }), 'new1'],
      ['admin_role_changed', () => c.admins.changeRole(a, actorId, { role: 'owner' }), name],
      ['admin_disabled', () => c.admins.disable(a, owner), 'owner'],
      ['admin_enabled', () => c.admins.enable(a, owner, { oneTimePassword: OTP }), 'owner'],
      ['2fa_reset', () => c.admins.reset2fa(a, owner), 'owner'],
      ['password_reset', () => c.admins.resetPassword(a, owner, { oneTimePassword: OTP }), 'owner'],
      ['admin_session_revoked', () => c.admins.revokeSessions(a, owner), 'owner'],
      ['admin_disabled', () => c.admins.disable(a, 999), null],
    ];
    for (const [event, call, target] of calls) {
      assert.deepEqual(await call(), { ok: false, code: 'forbidden' }, `${name}: ${event}`);
      assert.deepEqual([last(c.env).event, last(c.env).actor_id, last(c.env).target, last(c.env).result],
        [event, name, target, 'denied'], `${name}: ${event} audited`);
    }
  }
  assert.equal(JSON.stringify([...c.env.store._rows.values()]), before, 'no row changed');
  assert.deepEqual(c.env.dropped, []);
});

test('FR-025: when the audit write fails the change rolls back, sessions stay, and the result is unavailable', async () => {
  const c = await setup();
  const owner = await c.seed('owner', 'owner');
  const siti = await c.seed('siti', 'admin');
  const token = await c.signIn(siti);
  c.env.failAuditOnce('admin_disabled');
  assert.deepEqual(await c.admins.disable(await c.as(owner), siti), { ok: false, code: 'unavailable' });
  const row = await c.env.store.findById(null, siti);
  assert.deepEqual([row.status, row.session_version], ['active', 0]);
  assert.ok(c.sessions.get(token), 'no in-memory change without a commit');
  assert.match(c.cap.lines.at(-1), /ERROR admin_disabled failed \(Error\) ref=A-TEST\d\d$/);

  c.env.failAuditOnce('admin_added');
  assert.deepEqual(await c.admins.addAdmin(await c.as(owner), { username: 'ali', role: 'admin', oneTimePassword: OTP }),
    { ok: false, code: 'unavailable' });
  assert.equal(await c.env.store.findByUsername(null, 'ali'), null);
});

test('FR-021: the list has exactly the contract fields, the one-time password state, and no secret', async () => {
  const c = await setup();
  const owner = await c.seed('owner', 'owner', { totp_secret_enc: PLANTED.totpSecretBase32, last_login_at: new Date(c.clock.now()) });
  await c.admins.addAdmin(await c.as(owner), { username: 'siti', role: 'admin', oneTimePassword: PLANTED.oneTimePassword });
  await c.admins.addAdmin(await c.as(owner), { username: 'aud', role: 'auditor', oneTimePassword: OTP });
  c.clock.advance(OTP_TTL_MS - 1000);
  await c.admins.addAdmin(await c.as(owner), { username: 'late', role: 'auditor', oneTimePassword: OTP });
  c.clock.advance(2000);   // siti's and aud's one-time passwords are now past 72 h; late's is not

  const list = await c.admins.list();
  assert.deepEqual(list.map(a => a.username), ['aud', 'late', 'owner', 'siti']);
  for (const a of list) {
    assert.deepEqual(Object.keys(a).sort(), ['createdAt', 'enrolled', 'id', 'lastLoginAt', 'oneTimePassword', 'role', 'status', 'username']);
  }
  const by = Object.fromEntries(list.map(a => [a.username, a]));
  assert.deepEqual([by.owner.enrolled, by.owner.oneTimePassword], [true, 'none']);
  assert.equal(by.owner.lastLoginAt, '2026-11-20T08:00:00.000Z');
  assert.deepEqual([by.siti.enrolled, by.siti.oneTimePassword, by.siti.lastLoginAt], [false, 'expired', null]);
  assert.equal(by.late.oneTimePassword, 'pending');
  assert.match(by.siti.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.deepEqual(findLeaks(JSON.stringify(list)), []);
  assert.doesNotMatch(JSON.stringify(list), /scrypt|v1\./);
});
