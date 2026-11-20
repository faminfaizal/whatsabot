'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuthService } = require('../../lib/authService');
const { createSessionStore } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { ConfigError } = require('../../lib/config');
const passwords = require('../../lib/passwords');
const totp = require('../../lib/totp');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');

const BOOT = { BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: 'Bootstrap-Pass-0001' };
const NEW_PW = 'Owners-Own-Pass-0002';
const IP = '10.0.0.5';
let refN = 0;
const ref = () => `A-TEST${String(refN++ % 100).padStart(2, '0')}`;

function setup() {
  const clock = fakeClock();
  const env = createFakeEnv();
  const sessions = createSessionStore({ now: clock.now });
  const cap = captureLog();
  const auth = createAuthService({ store: env.store, audit: env.audit, transaction: env.transaction, sessions,
    secretBox: createSecretBox('s'.repeat(40)), log: cap.log, now: clock.now });
  return { clock, env, sessions, auth, cap };
}

const codeNow = (secret, clock, d = 0) => totp.codeAt(secret, totp.stepAt(clock.now()) + d);
const secretFrom = start => totp.base32Decode(start.manualKey.replace(/ /g, ''));

// bootstrap -> change password -> enrol -> signed in. Returns the TOTP secret.
async function enrolOwner(ctx) {
  await ctx.auth.bootstrapIfEmpty(BOOT, ref());
  const l = await ctx.auth.login({ username: 'owner', password: BOOT.BOT_ADMIN_PASSWORD, ip: IP, ref: ref() });
  const fp = await ctx.auth.firstPassword({ pendingToken: l.pendingToken, newPassword: NEW_PW, ip: IP, ref: ref() });
  const start = ctx.auth.enrolStart(fp.pendingToken);
  const secret = secretFrom(start);
  const done = await ctx.auth.enrolConfirm({ pendingToken: fp.pendingToken, code: codeNow(secret, ctx.clock), ip: IP, ref: ref() });
  return { secret, done };
}

test('FR-001: bootstrap creates exactly one owner once, audited as owner_bootstrapped', async () => {
  const ctx = setup();
  assert.deepEqual(await ctx.auth.bootstrapIfEmpty(BOOT, ref()), { created: true, id: 1 });
  assert.deepEqual(await ctx.auth.bootstrapIfEmpty({ ...BOOT, BOT_ADMIN_USER: 'other' }, ref()), { created: false });
  assert.equal(await ctx.env.store.countAdmins(), 1);
  const owner = await ctx.env.store.findByUsername(null, 'owner');
  assert.equal(owner.role, 'owner');
  assert.equal(owner.must_change_password, true);
  assert.equal(owner.otp_expires_at, null, 'the bootstrap password has no 72 h expiry');
  assert.deepEqual(ctx.env.events(), ['owner_bootstrapped']);
  assert.equal(ctx.env.records[0].actor_type, 'system');
});

test('FR-002 / FR-025: weak settings or a failed audit write create no owner', async () => {
  const ctx = setup();
  await assert.rejects(ctx.auth.bootstrapIfEmpty({ ...BOOT, BOT_ADMIN_PASSWORD: 'admin123' }, ref()), ConfigError);
  ctx.env.failAuditOnce('owner_bootstrapped');
  await assert.rejects(ctx.auth.bootstrapIfEmpty(BOOT, ref()));
  assert.equal(await ctx.env.store.countAdmins(), 0);
  assert.deepEqual(ctx.env.events(), []);
});

test('US1: first sign-in goes change_password -> enrol -> done, with exactly the expected records', async () => {
  const ctx = setup();
  await ctx.auth.bootstrapIfEmpty(BOOT, ref());
  const l = await ctx.auth.login({ username: 'Owner', password: BOOT.BOT_ADMIN_PASSWORD, ip: IP, ref: ref() });
  assert.equal(l.next, 'change_password');
  assert.equal(ctx.sessions.get(l.pendingToken), null, 'no session before enrolment (FR-003)');
  const fp = await ctx.auth.firstPassword({ pendingToken: l.pendingToken, newPassword: NEW_PW, ip: IP, ref: ref() });
  assert.deepEqual(fp, { ok: true, next: 'enrol', pendingToken: l.pendingToken });
  const start = ctx.auth.enrolStart(fp.pendingToken);
  assert.equal(start.account, 'owner');
  assert.match(start.manualKey, /^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
  assert.deepEqual(ctx.auth.enrolStart(fp.pendingToken).manualKey, start.manualKey, 'the secret is created once per flow');
  const secret = secretFrom(start);
  assert.deepEqual(await ctx.auth.enrolConfirm({ pendingToken: fp.pendingToken, code: '000000', ip: IP, ref: ref() }),
    { ok: false, code: 'auth_failed' });
  const done = await ctx.auth.enrolConfirm({ pendingToken: fp.pendingToken, code: codeNow(secret, ctx.clock), ip: IP, ref: ref() });
  assert.equal(done.next, 'done');
  assert.ok(ctx.sessions.get(done.sessionToken));
  assert.deepEqual(ctx.env.events(), ['owner_bootstrapped', 'password_changed', '2fa_enrolled', 'admin_login']);
  const owner = await ctx.env.store.findByUsername(null, 'owner');
  assert.equal(owner.must_change_password, false);
  assert.match(owner.totp_secret_enc, /^v1\./);
  assert.equal(owner.totp_last_step, totp.stepAt(ctx.clock.now()));
  assert.equal(await passwords.verify(BOOT.BOT_ADMIN_PASSWORD, owner.password_hash), false, 'the bootstrap password stops working');
  assert.equal(ctx.auth.enrolStart(fp.pendingToken).ok, false, 'the pending flow is gone');
});

test('an enrolled sign-in needs the code; a reused or earlier code is refused (FR-005, FR-006)', async () => {
  const ctx = setup();
  const { secret } = await enrolOwner(ctx);
  ctx.clock.advance(60_000);
  const noCode = await ctx.auth.login({ username: 'owner', password: NEW_PW, ip: IP, ref: ref() });
  assert.deepEqual(noCode, { ok: false, code: 'auth_failed' });
  const code = codeNow(secret, ctx.clock);
  const ok = await ctx.auth.login({ username: 'owner', password: NEW_PW, code, ip: IP, ref: ref() });
  assert.equal(ok.next, 'done');
  ctx.clock.advance(5000);
  assert.deepEqual(await ctx.auth.login({ username: 'owner', password: NEW_PW, code, ip: IP, ref: ref() }), { ok: false, code: 'auth_failed' });
  assert.deepEqual(await ctx.auth.login({ username: 'owner', password: NEW_PW, code: codeNow(secret, ctx.clock, -1), ip: IP, ref: ref() }),
    { ok: false, code: 'auth_failed' });
  const reasons = ctx.env.records.filter(r => r.event === 'admin_login_failed').map(r => r.detail.reason);
  assert.deepEqual(reasons, ['credentials', 'code_reused', 'code_reused']);
});

test('FR-013a: a second sign-in replaces the first session and says so in admin_login', async () => {
  const ctx = setup();
  const { secret, done } = await enrolOwner(ctx);
  ctx.clock.advance(60_000);
  const second = await ctx.auth.login({ username: 'owner', password: NEW_PW, code: codeNow(secret, ctx.clock), ip: IP, ref: ref() });
  assert.equal(second.replaced, true);
  assert.equal(ctx.sessions.get(done.sessionToken), null);
  const logins = ctx.env.records.filter(r => r.event === 'admin_login');
  assert.deepEqual(logins.map(r => r.detail.replaced_session), [false, true]);
});

test('FR-009: a one-time password stops working after 72 hours; FR-009a: the new password must differ', async () => {
  const ctx = setup();
  const otp = 'Owner-Set-OneTime-1';
  await ctx.env.store.insertAdmin(null, { username: 'siti', role: 'admin', password_hash: await passwords.hash(otp),
    must_change_password: true, otp_expires_at: new Date(ctx.clock.now() + 72 * 3600_000), created_by: 'owner' }, new Date(ctx.clock.now()));
  const l = await ctx.auth.login({ username: 'siti', password: otp, ip: IP, ref: ref() });
  assert.equal(l.next, 'change_password');
  const same = await ctx.auth.firstPassword({ pendingToken: l.pendingToken, newPassword: otp, ip: IP, ref: ref() });
  assert.deepEqual(same, { ok: false, code: 'invalid_password', reason: 'same' });
  const weak = await ctx.auth.firstPassword({ pendingToken: l.pendingToken, newPassword: 'siti', ip: IP, ref: ref() });
  assert.equal(weak.code, 'invalid_password');
  ctx.clock.advance(72 * 3600_000);
  assert.deepEqual(await ctx.auth.login({ username: 'siti', password: otp, ip: IP, ref: ref() }), { ok: false, code: 'auth_failed' });
  assert.equal(ctx.env.records.at(-1).detail.reason, 'otp_expired');
});

test('FR-009b: changing your own password keeps the current session and is audited', async () => {
  const ctx = setup();
  const { done } = await enrolOwner(ctx);
  const owner = await ctx.env.store.findByUsername(null, 'owner');
  assert.deepEqual(await ctx.auth.changeOwnPassword({ adminId: owner.id, currentPassword: 'wrong-password-123', newPassword: 'Another-Pass-0003', ip: IP, ref: ref() }),
    { ok: false, code: 'auth_failed' });
  assert.deepEqual(await ctx.auth.changeOwnPassword({ adminId: owner.id, currentPassword: NEW_PW, newPassword: 'Another-Pass-0003', ip: IP, ref: ref() }),
    { ok: true });
  assert.ok(ctx.sessions.get(done.sessionToken));
  assert.deepEqual(ctx.env.records.at(-1).detail, { first_sign_in: false });
});

test('FR-008: every failure looks the same; the reason and actor are only in the audit', async () => {
  const ctx = setup();
  const { secret } = await enrolOwner(ctx);
  await ctx.env.store.insertAdmin(null, { username: 'gone', role: 'admin', password_hash: await passwords.hash('Gone-Admin-Pass-9'),
    must_change_password: false, created_by: 'owner' }, new Date(ctx.clock.now()));
  await ctx.env.store.updateAdmin(null, 2, { status: 'disabled' }, new Date(ctx.clock.now()));
  ctx.clock.advance(60_000);
  const attempts = [
    { username: 'nobody', password: NEW_PW, code: codeNow(secret, ctx.clock) },
    { username: 'owner', password: 'Wrong-Password-77', code: codeNow(secret, ctx.clock) },
    { username: 'owner', password: NEW_PW, code: '123456' },
    { username: 'gone', password: 'Gone-Admin-Pass-9' },
    { username: '', password: '' },
  ];
  for (const a of attempts) {
    assert.deepEqual(await ctx.auth.login({ ...a, ip: IP, ref: ref() }), { ok: false, code: 'auth_failed' }, a.username);
  }
  const failed = ctx.env.records.filter(r => r.event === 'admin_login_failed');
  assert.deepEqual(failed.map(r => [r.actor_id, r.detail.reason]),
    [['unknown', 'credentials'], ['owner', 'credentials'], ['owner', 'credentials'], ['gone', 'disabled'], ['unknown', 'credentials']]);
  assert.ok(failed.every(r => r.client_ip === IP && r.result === 'denied'));
});

test('FR-025: if the admin_login record can\'t be written, there is no session and the code is not used up', async () => {
  const ctx = setup();
  const { secret } = await enrolOwner(ctx);
  ctx.clock.advance(60_000);
  const owner = await ctx.env.store.findByUsername(null, 'owner');
  const before = ctx.sessions.sizes().sessions;
  ctx.env.failAuditOnce('admin_login');
  const out = await ctx.auth.login({ username: 'owner', password: NEW_PW, code: codeNow(secret, ctx.clock), ip: IP, ref: ref() });
  assert.deepEqual(out, { ok: false, code: 'unavailable' });
  assert.equal(ctx.sessions.sizes().sessions, before);
  assert.equal((await ctx.env.store.findByUsername(null, 'owner')).totp_last_step, owner.totp_last_step);
});

test('authenticate re-reads the admin: disabled or a bumped session_version ends the session (R7)', async () => {
  const ctx = setup();
  const { done } = await enrolOwner(ctx);
  assert.equal((await ctx.auth.authenticate(done.sessionToken)).admin.username, 'owner');
  await ctx.env.store.bumpSessionVersion(null, 1, new Date(ctx.clock.now()));
  assert.equal(await ctx.auth.authenticate(done.sessionToken), null);
  assert.equal(ctx.sessions.get(done.sessionToken), null);
  assert.equal(await ctx.auth.authenticate('not-a-real-token-at-all-xx'), null);
});
