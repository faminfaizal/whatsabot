'use strict';
// Drives every FR-022 action once through HTTP on the in-memory store, with planted secrets in the inputs, and
// records which audit records each step wrote. Used by audit-coverage.test.js (T077) and leak-scan.test.js (T078).

const { createApp, authMiddleware, registerAuthRoutes, registerAdminRoutes } = require('../../lib/http');
const { createAuthService } = require('../../lib/authService');
const { createAdminService } = require('../../lib/adminService');
const { createSessionStore } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { createLockout } = require('../../lib/lockout');
const totp = require('../../lib/totp');
const { fakeClock } = require('./clock');
const { createFakeEnv } = require('./fakeEnv');
const { captureLog } = require('./captureLog');
const { PLANTED } = require('./planted');
const { listen, request, close } = require('./http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const MIN = 60_000;
const NEW_PASSWORD = 'Owners-Own-Pass-0002';
const SECOND_PASSWORD = 'Owners-Own-Pass-0003';
const RESET_OTP = 'Reset-One-Time-0004';

async function runFullFlow() {
  const clock = fakeClock();
  const env = createFakeEnv();
  const cap = captureLog();
  const sessions = createSessionStore({ now: clock.now });
  const pendingEnded = [];
  let auth;
  const lockout = createLockout({ now: clock.now, onEnded: info => pendingEnded.push(auth.recordLockoutEnded(info)) });
  const deps = { store: env.store, audit: env.audit, transaction: env.transaction, reader: null, sessions, log: cap.log, now: clock.now };
  auth = createAuthService({ ...deps, lockout, secretBox: createSecretBox('s'.repeat(40)) });
  const admins = createAdminService(deps);
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions, log: cap.log });
    registerAuthRoutes(a, { auth, mw });
    registerAdminRoutes(a, { admins, mw, log: cap.log });
  });
  const server = await listen(app);

  const responses = [];
  const steps = [];
  const cookieOf = (r, name) => {
    const line = (r.headers['set-cookie'] || []).find(c => c.startsWith(`${name}=`));
    return line ? line.split(';')[0] : null;
  };
  const call = async (cookie, method, path, body) => {
    const r = await request(server, { method, path, body, headers: { ...(method === 'GET' ? {} : GOOD), ...(cookie ? { cookie } : {}) } });
    responses.push(r);
    return r;
  };
  const step = async (name, fn) => {
    const before = env.records.length;
    const out = await fn();
    await Promise.all(pendingEnded.splice(0));
    steps.push({ name, records: env.records.slice(before) });
    return out;
  };
  const login = (body) => call(null, 'POST', '/api/auth/login', body);

  const tokens = [];
  let manual = null;
  let secret = null;
  try {
    await step('bootstrap', () => auth.bootstrapIfEmpty({ BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: PLANTED.password }, 'A-B7X7T1'));
    await step('failed sign-in', () => login({ username: 'owner', password: PLANTED.oneTimePassword, code: PLANTED.totpCode }));
    await call(`ab_session=${PLANTED.sessionToken}`, 'GET', '/api/me');   // a forged cookie: refused, not logged

    const first = await step('sign-in with the bootstrap password', () => login({ username: 'owner', password: PLANTED.password }));
    const pending = cookieOf(first, 'ab_pending');
    tokens.push(pending.split('=')[1]);
    await step('first password', () => call(pending, 'POST', '/api/auth/first-password', { newPassword: NEW_PASSWORD }));
    manual = await call(pending, 'GET', '/api/auth/enrol');
    await call(pending, 'GET', '/api/auth/enrol/qr.svg');
    secret = totp.base32Decode(manual.json.manualKey.replace(/ /g, ''));
    const enrolled = await step('enrolment', () => call(pending, 'POST', '/api/auth/enrol',
      { code: totp.codeAt(secret, totp.stepAt(clock.now())) }));
    let owner = cookieOf(enrolled, 'ab_session');
    tokens.push(owner.split('=')[1]);

    await step('add admin', () => call(owner, 'POST', '/api/admins', { username: 'siti', role: 'admin', oneTimePassword: PLANTED.oneTimePassword }));
    await call(owner, 'GET', '/api/admins');
    await step('change role', () => call(owner, 'POST', '/api/admins/2/role', { role: 'auditor' }));
    await step('disable', () => call(owner, 'POST', '/api/admins/2/disable', {}));
    await step('enable', () => call(owner, 'POST', '/api/admins/2/enable', { oneTimePassword: PLANTED.oneTimePassword }));
    await step('reset 2fa', () => call(owner, 'POST', '/api/admins/2/reset-2fa', {}));
    await step('reset password', () => call(owner, 'POST', '/api/admins/2/reset-password', { oneTimePassword: RESET_OTP }));
    await step('revoke sessions', () => call(owner, 'POST', '/api/admins/2/revoke-sessions', {}));
    await step('logout', () => call(owner, 'POST', '/api/auth/logout', {}));

    clock.advance(31_000);
    const again = await step('sign-in with a code', () => login({ username: 'owner', password: NEW_PASSWORD,
      code: totp.codeAt(secret, totp.stepAt(clock.now())) }));
    owner = cookieOf(again, 'ab_session');
    tokens.push(owner.split('=')[1]);
    await step('change own password', () => call(owner, 'POST', '/api/me/password', { currentPassword: NEW_PASSWORD, newPassword: SECOND_PASSWORD }));

    // Lockout last: it blocks this IP. The earlier failure has aged out of the 15 min window by then.
    clock.advance(16 * MIN);
    await step('five failures by an unknown username', async () => {
      for (let i = 0; i < 5; i++) await login({ username: PLANTED.phone, password: PLANTED.password });
    });
    await step('a refused attempt (counted, not recorded)', () => login({ username: PLANTED.phone, password: PLANTED.password }));
    clock.advance(16 * MIN);
    await step('the lockout ends', async () => { lockout.sweep(); });
  } finally {
    await close(server);
  }
  return { env, steps, responses, cap, tokens, manual, secret, planted: { RESET_OTP, NEW_PASSWORD, SECOND_PASSWORD } };
}

module.exports = { runFullFlow, ORIGIN };
