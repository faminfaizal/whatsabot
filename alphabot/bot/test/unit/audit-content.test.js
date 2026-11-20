'use strict';
// T049: what goes into audit records (FR-024). The US1 flows run over HTTP with planted values; no record holds a
// password, code, secret or token, and every detail key is one the events table in data-model.md allows.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp, authMiddleware, registerAuthRoutes } = require('../../lib/http');
const { createAuthService } = require('../../lib/authService');
const { createSessionStore, hashToken } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { EVENTS } = require('../../lib/audit');
const totp = require('../../lib/totp');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const NEW_PW = 'Owners-Own-Pass-0002';

function cookieValue(r, name) {
  const line = (r.headers['set-cookie'] || []).find(c => c.startsWith(`${name}=`));
  return line ? line.split(';')[0].slice(name.length + 1) : null;
}

// Runs bootstrap, failures, first sign-in, enrolment, a code sign-in and a password change. Returns everything a
// record must not contain.
async function driveUs1() {
  const clock = fakeClock();
  const env = createFakeEnv();
  const sessions = createSessionStore({ now: clock.now });
  const cap = captureLog();
  const auth = createAuthService({ store: env.store, audit: env.audit, transaction: env.transaction, sessions,
    secretBox: createSecretBox('s'.repeat(40)), log: cap.log, now: clock.now });
  await auth.bootstrapIfEmpty({ BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: PLANTED.password }, 'A-BOOT01');
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir: __dirname }, a => {
    registerAuthRoutes(a, { auth, mw: authMiddleware({ auth, sessions, log: cap.log }) });
  });
  const server = await listen(app);
  const post = (path, body, cookie) => request(server, { method: 'POST', path, body,
    headers: cookie ? { ...GOOD, cookie } : GOOD });
  const secrets = [];
  try {
    // Failures first: wrong password, unknown user, a planted code.
    await post('/api/auth/login', { username: 'owner', password: PLANTED.oneTimePassword, code: PLANTED.totpCode });
    await post('/api/auth/login', { username: PLANTED.phone, password: PLANTED.password });

    const l = await post('/api/auth/login', { username: 'owner', password: PLANTED.password });
    const pending = cookieValue(l, 'ab_pending');
    await post('/api/auth/first-password', { newPassword: PLANTED.password }, `ab_pending=${pending}`);   // same: refused
    await post('/api/auth/first-password', { newPassword: NEW_PW }, `ab_pending=${pending}`);
    const start = await request(server, { path: '/api/auth/enrol', headers: { cookie: `ab_pending=${pending}` } });
    const secret = totp.base32Decode(start.json.manualKey.replace(/ /g, ''));
    const enrolCode = totp.codeAt(secret, totp.stepAt(clock.now()));
    const done = await post('/api/auth/enrol', { code: enrolCode }, `ab_pending=${pending}`);
    const session1 = cookieValue(done, 'ab_session');

    clock.advance(60_000);
    const code2 = totp.codeAt(secret, totp.stepAt(clock.now()));
    const again = await post('/api/auth/login', { username: 'owner', password: NEW_PW, code: code2 });
    const session2 = cookieValue(again, 'ab_session');
    await post('/api/auth/login', { username: 'owner', password: NEW_PW, code: code2 });   // reused
    await post('/api/me/password', { currentPassword: NEW_PW, newPassword: PLANTED.oneTimePassword }, `ab_session=${session2}`);

    secrets.push(NEW_PW, enrolCode, code2, start.json.manualKey, start.json.manualKey.replace(/ /g, ''),
      totp.base32Encode(secret), secret.toString('hex'), pending, session1, session2,
      hashToken(pending), hashToken(session1), hashToken(session2));
  } finally { await close(server); }
  return { env, secrets };
}

test('FR-024: no audit record holds a planted value, a code, the TOTP secret, a token or a token hash', async () => {
  const { env, secrets } = await driveUs1();
  assert.deepEqual(env.events(), ['owner_bootstrapped', 'admin_login_failed', 'admin_login_failed', 'password_changed',
    '2fa_enrolled', 'admin_login', 'admin_login', 'admin_login_failed', 'password_changed']);
  const text = JSON.stringify(env.records);
  assert.deepEqual(findLeaks(text), []);
  for (const s of secrets) assert.ok(!text.includes(s), `a record contains a secret (${s.length} chars)`);
});

test('FR-024: every detail key is in the events table, and the policy dropped nothing', async () => {
  const { env } = await driveUs1();
  assert.deepEqual(env.dropped, []);
  for (const rec of env.records) {
    const rule = EVENTS[rec.event];
    assert.ok(rule, `unknown event ${rec.event}`);
    assert.ok(rule.actors.includes(rec.actor_type), `${rec.event} actor_type ${rec.actor_type}`);
    assert.ok(rule.results.includes(rec.result), `${rec.event} result ${rec.result}`);
    for (const key of Object.keys(rec.detail || {})) assert.ok(rule.detail.includes(key), `${rec.event}.detail.${key}`);
  }
  const reasons = env.records.filter(r => r.event === 'admin_login_failed').map(r => r.detail.reason);
  assert.deepEqual(reasons, ['credentials', 'credentials', 'code_reused']);
  for (const r of reasons) assert.ok(['credentials', 'code_reused', 'otp_expired', 'disabled'].includes(r));
});

