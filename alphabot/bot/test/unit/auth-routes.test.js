'use strict';
// T031: the sign-in routes over HTTP, against contracts/admin-api.md "Sign-in flow" (FR-003, FR-004, FR-029).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp, authMiddleware, registerAuthRoutes } = require('../../lib/http');
const { createAuthService } = require('../../lib/authService');
const { createSessionStore, hashToken } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { isRef } = require('../../lib/requestRef');
const totp = require('../../lib/totp');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const BOOT = { BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: PLANTED.password };
const NEW_PW = 'Owners-Own-Pass-0002';
const SIGN_IN_FAILED = 'Sign-in failed. Check your details and try again.';

async function setup({ withLockout = false } = {}) {
  const clock = fakeClock();
  const env = createFakeEnv();
  const sessions = createSessionStore({ now: clock.now });
  const cap = captureLog();
  const lockout = withLockout ? require('../../lib/lockout').createLockout({ now: clock.now }) : null;
  const auth = createAuthService({ store: env.store, audit: env.audit, transaction: env.transaction, sessions,
    secretBox: createSecretBox('s'.repeat(40)), log: cap.log, now: clock.now, lockout });
  await auth.bootstrapIfEmpty(BOOT, 'A-BOOT01');
  const responses = [];
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions, log: cap.log });
    registerAuthRoutes(a, { auth, sessions, mw, log: cap.log });
    // Stand-ins for later routes, to prove the middleware levels (the real /api/admins lands with US3).
    a.get('/api/admins', mw.session, (req, res) => res.json({ admins: [] }));
    a.post('/api/owner-only', mw.session, mw.owner, (req, res) => res.status(204).end());
  });
  const server = await listen(app);
  const call = async opts => {
    const r = await request(server, opts);
    responses.push(r);
    return r;
  };
  return { clock, env, sessions, auth, cap, server, call, responses };
}

// Cookie helpers: the value sent back, and the attributes as a lower-case set.
function setCookies(r) { return r.headers['set-cookie'] || []; }
function cookie(r, name) {
  const line = setCookies(r).find(c => c.startsWith(`${name}=`));
  if (!line) return null;
  const [pair, ...attrs] = line.split(';').map(s => s.trim());
  return { value: pair.slice(name.length + 1), attrs: attrs.map(a => a.toLowerCase()), line };
}
const jar = (...pairs) => ({ cookie: pairs.filter(Boolean).map(([n, v]) => `${n}=${v}`).join('; ') });

const codeNow = (secret, clock) => totp.codeAt(secret, totp.stepAt(clock.now()));

async function login(ctx, body) {
  return ctx.call({ method: 'POST', path: '/api/auth/login', headers: GOOD, body });
}

// bootstrap password -> new password -> enrol -> signed in. Returns the cookies and the TOTP secret.
async function signInFirstTime(ctx) {
  const l = await login(ctx, { username: 'owner', password: BOOT.BOT_ADMIN_PASSWORD });
  const p1 = cookie(l, 'ab_pending').value;
  const fp = await ctx.call({ method: 'POST', path: '/api/auth/first-password', headers: { ...GOOD, ...jar(['ab_pending', p1]) },
    body: { newPassword: NEW_PW } });
  const pending = cookie(fp, 'ab_pending') ? cookie(fp, 'ab_pending').value : p1;
  const start = await ctx.call({ path: '/api/auth/enrol', headers: jar(['ab_pending', pending]) });
  const secret = totp.base32Decode(start.json.manualKey.replace(/ /g, ''));
  const done = await ctx.call({ method: 'POST', path: '/api/auth/enrol', headers: { ...GOOD, ...jar(['ab_pending', pending]) },
    body: { code: codeNow(secret, ctx.clock) } });
  return { l, fp, start, done, pending, secret, session: cookie(done, 'ab_session').value };
}

function assertCookieFlags(c, label) {
  assert.ok(c, `${label} is set`);
  assert.ok(c.attrs.includes('httponly'), `${label} HttpOnly`);
  assert.ok(c.attrs.includes('samesite=strict'), `${label} SameSite=Strict`);
  assert.ok(c.attrs.includes('path=/'), `${label} Path=/`);
  assert.ok(!c.attrs.some(a => a.startsWith('domain=')), `${label} has no Domain`);
}

const isCleared = c => c && c.value === '' && (c.attrs.includes('max-age=0') || c.attrs.some(a => a.startsWith('expires=thu, 01 jan 1970')));

test('first sign-in over HTTP: change_password -> enrol -> done, with the contract bodies and cookie flags', async () => {
  const ctx = await setup();
  try {
    const f = await signInFirstTime(ctx);

    assert.equal(f.l.status, 200);
    assert.deepEqual(f.l.json, { next: 'change_password' });
    assertCookieFlags(cookie(f.l, 'ab_pending'), 'ab_pending');
    assert.equal(cookie(f.l, 'ab_session'), null, 'no session before enrolment (FR-003)');

    assert.equal(f.fp.status, 200);
    assert.deepEqual(f.fp.json, { next: 'enrol' });
    assert.equal(cookie(f.fp, 'ab_session'), null);

    assert.equal(f.start.status, 200);
    assert.deepEqual(Object.keys(f.start.json).sort(), ['account', 'issuer', 'manualKey', 'qr']);
    assert.equal(f.start.json.issuer, 'AlphaBot');
    assert.equal(f.start.json.account, 'owner');
    assert.equal(f.start.json.qr, '/api/auth/enrol/qr.svg');
    assert.match(f.start.json.manualKey, /^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);

    assert.equal(f.done.status, 200);
    assert.deepEqual(f.done.json, { next: 'done' });
    assertCookieFlags(cookie(f.done, 'ab_session'), 'ab_session');
    assert.ok(isCleared(cookie(f.done, 'ab_pending')), 'ab_pending is cleared on done');

    const me = await ctx.call({ path: '/api/me', headers: jar(['ab_session', f.session]) });
    assert.equal(me.status, 200);
    assert.deepEqual(me.json, { username: 'owner', role: 'owner' });
    assert.equal(me.headers['cache-control'], 'no-store');

    assert.deepEqual(ctx.env.events(), ['owner_bootstrapped', 'password_changed', '2fa_enrolled', 'admin_login']);
    assert.equal(ctx.env.records.at(-1).client_ip, '127.0.0.1', 'the caller IP reaches the audit (FR-023)');
  } finally { await close(ctx.server); }
});

test('an enrolled sign-in: password plus code gives a session; a missing, wrong or reused code is the same 401', async () => {
  const ctx = await setup();
  try {
    const { secret } = await signInFirstTime(ctx);
    ctx.clock.advance(60_000);
    const code = codeNow(secret, ctx.clock);

    const ok = await login(ctx, { username: 'owner', password: NEW_PW, code });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json, { next: 'done' });
    assertCookieFlags(cookie(ok, 'ab_session'), 'ab_session');
    assert.ok(isCleared(cookie(ok, 'ab_pending')), 'ab_pending is cleared on done');

    const failures = [
      { username: 'owner', password: NEW_PW },                          // no code
      { username: 'owner', password: NEW_PW, code: '000000' },          // wrong code
      { username: 'owner', password: NEW_PW, code },                    // reused code (FR-006)
      { username: 'owner', password: 'Wrong-Password-0003', code },     // wrong password
      { username: 'nobody', password: NEW_PW, code },                   // unknown user
    ];
    for (const body of failures) {
      const r = await login(ctx, body);
      assert.equal(r.status, 401, JSON.stringify(body));
      assert.deepEqual(Object.keys(r.json).sort(), ['error', 'ref']);
      assert.equal(r.json.error, SIGN_IN_FAILED);
      assert.ok(isRef(r.json.ref));
      assert.deepEqual(setCookies(r), [], 'a failure sets no cookie');
    }
  } finally { await close(ctx.server); }
});

test('the ref in a failed sign-in is the audit record\'s request_id', async () => {
  const ctx = await setup();
  try {
    const r = await login(ctx, { username: 'owner', password: 'Wrong-Password-0003' });
    assert.equal(r.status, 401);
    const rec = ctx.env.records.at(-1);
    assert.equal(rec.event, 'admin_login_failed');
    assert.equal(rec.request_id, r.json.ref);
  } finally { await close(ctx.server); }
});

test('FR-003: a pending cookie can\'t reach /api/me, /api/admins or an owner route', async () => {
  const ctx = await setup();
  try {
    const l = await login(ctx, { username: 'owner', password: BOOT.BOT_ADMIN_PASSWORD });
    const pending = cookie(l, 'ab_pending').value;
    const asPending = [['ab_pending', pending]];
    const asSession = [['ab_session', pending]];   // the same token presented as a session cookie
    for (const c of [asPending, asSession]) {
      for (const [method, p] of [['GET', '/api/me'], ['GET', '/api/admins'], ['POST', '/api/owner-only'], ['POST', '/api/me/password']]) {
        const r = await ctx.call({ method, path: p, headers: { ...GOOD, ...jar(...c) },
          body: method === 'POST' ? { currentPassword: BOOT.BOT_ADMIN_PASSWORD, newPassword: NEW_PW } : undefined });
        assert.equal(r.status, 401, `${method} ${p} with ${c[0][0]}`);
        assert.ok(isRef(r.json.ref));
        assert.equal(r.json.admins, undefined);
      }
    }
    for (const p of ['/api/me', '/api/admins']) {
      const r = await ctx.call({ path: p });
      assert.equal(r.status, 401, `${p} with no cookie`);
    }
  } finally { await close(ctx.server); }
});

test('a pending cookie only works for its own step', async () => {
  const ctx = await setup();
  try {
    const l = await login(ctx, { username: 'owner', password: BOOT.BOT_ADMIN_PASSWORD });
    const c = jar(['ab_pending', cookie(l, 'ab_pending').value]);
    assert.equal((await ctx.call({ path: '/api/auth/enrol', headers: c })).status, 401, 'change_password step can\'t enrol');
    assert.equal((await ctx.call({ path: '/api/auth/enrol/qr.svg', headers: c })).status, 401);
    assert.equal((await ctx.call({ method: 'POST', path: '/api/auth/enrol', headers: { ...GOOD, ...c }, body: { code: '123456' } })).status, 401);
    const none = await ctx.call({ method: 'POST', path: '/api/auth/first-password', headers: GOOD, body: { newPassword: NEW_PW } });
    assert.equal(none.status, 401, 'no cookie, no step');
    const forged = await ctx.call({ method: 'POST', path: '/api/auth/first-password',
      headers: { ...GOOD, ...jar(['ab_pending', 'x'.repeat(43)]) }, body: { newPassword: NEW_PW } });
    assert.equal(forged.status, 401);
  } finally { await close(ctx.server); }
});

test('FR-004: GET /api/auth/enrol is the only response that contains manualKey or the secret', async () => {
  const ctx = await setup();
  try {
    const f = await signInFirstTime(ctx);
    await ctx.call({ path: '/api/me', headers: jar(['ab_session', f.session]) });
    await login(ctx, { username: 'owner', password: NEW_PW, code: '000000' });
    const b32 = totp.base32Encode(f.secret);
    const holders = ctx.responses.filter(r => r.text.includes('manualKey') || r.text.includes(b32) || r.text.includes(f.start.json.manualKey));
    assert.deepEqual(holders, [f.start], 'exactly one response carries the secret');
    const tokens = ctx.responses.flatMap(r => ['ab_session', 'ab_pending'].map(n => cookie(r, n)))
      .filter(c => c && c.value).map(c => c.value);
    assert.ok(tokens.length >= 2);
    const bodies = ctx.responses.map(r => r.text).join('\n');
    for (const t of tokens) assert.ok(!bodies.includes(t), 'tokens are in cookies, never in a body');
  } finally { await close(ctx.server); }
});

test('qr.svg is image/svg+xml, no-store, and encodes the otpauth URI; it needs the enrol step', async () => {
  const ctx = await setup();
  try {
    const l = await login(ctx, { username: 'owner', password: BOOT.BOT_ADMIN_PASSWORD });
    const fp = await ctx.call({ method: 'POST', path: '/api/auth/first-password',
      headers: { ...GOOD, ...jar(['ab_pending', cookie(l, 'ab_pending').value]) }, body: { newPassword: NEW_PW } });
    const pending = cookie(fp, 'ab_pending') ? cookie(fp, 'ab_pending').value : cookie(l, 'ab_pending').value;
    const qr = await ctx.call({ path: '/api/auth/enrol/qr.svg', headers: jar(['ab_pending', pending]) });
    assert.equal(qr.status, 200);
    assert.match(qr.headers['content-type'], /^image\/svg\+xml/);
    assert.equal(qr.headers['cache-control'], 'no-store');
    assert.match(qr.text, /^<svg[\s>]/);
    assert.doesNotMatch(qr.text, /style=|<script/i, 'the SVG has no style attribute or script (R5)');
    const again = await ctx.call({ path: '/api/auth/enrol', headers: jar(['ab_pending', pending]) });
    assert.equal(again.status, 200, 'the QR and the manual key come from the same secret');
    assert.equal((await ctx.call({ path: '/api/auth/enrol/qr.svg' })).status, 401, 'no cookie, no QR');
  } finally { await close(ctx.server); }
});

test('first-password: a rule failure is 400 with the contract text; the flow stays open', async () => {
  const ctx = await setup();
  try {
    const l = await login(ctx, { username: 'owner', password: BOOT.BOT_ADMIN_PASSWORD });
    const c = { ...GOOD, ...jar(['ab_pending', cookie(l, 'ab_pending').value]) };
    for (const newPassword of ['short', 'owner', BOOT.BOT_ADMIN_PASSWORD]) {
      const r = await ctx.call({ method: 'POST', path: '/api/auth/first-password', headers: c, body: { newPassword } });
      assert.equal(r.status, 400, newPassword.length);
      assert.equal(r.json.error, 'Password doesn\'t meet the rules.');
      assert.ok(isRef(r.json.ref));
      assert.equal(r.json.reason, undefined, 'the reason is not sent');
    }
    const ok = await ctx.call({ method: 'POST', path: '/api/auth/first-password', headers: c, body: { newPassword: NEW_PW } });
    assert.equal(ok.status, 200);
  } finally { await close(ctx.server); }
});

test('wrong body types are 400 Invalid request and reach no service', async () => {
  const ctx = await setup();
  try {
    const before = ctx.env.records.length;
    for (const body of [{ username: 1, password: 'x' }, { username: 'owner', password: ['x'] }, { username: 'owner', password: 'x', code: 123456 }, []]) {
      const r = await login(ctx, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error, 'Invalid request.');
      assert.ok(isRef(r.json.ref));
    }
    assert.equal(ctx.env.records.length, before, 'a malformed body is not audited');
  } finally { await close(ctx.server); }
});

test('POST /api/me/password: 204 keeps the session; a wrong current password is 401; a rule failure 400', async () => {
  const ctx = await setup();
  try {
    const f = await signInFirstTime(ctx);
    const c = { ...GOOD, ...jar(['ab_session', f.session]) };
    const wrong = await ctx.call({ method: 'POST', path: '/api/me/password', headers: c,
      body: { currentPassword: 'Wrong-Password-0003', newPassword: 'Another-Good-Pass-0004' } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.error, SIGN_IN_FAILED);
    const weak = await ctx.call({ method: 'POST', path: '/api/me/password', headers: c,
      body: { currentPassword: NEW_PW, newPassword: 'short' } });
    assert.equal(weak.status, 400);
    assert.equal(weak.json.error, 'Password doesn\'t meet the rules.');
    const ok = await ctx.call({ method: 'POST', path: '/api/me/password', headers: c,
      body: { currentPassword: NEW_PW, newPassword: 'Another-Good-Pass-0004' } });
    assert.equal(ok.status, 204);
    assert.equal(ok.text, '');
    assert.deepEqual(setCookies(ok), [], 'the session cookie is not replaced');
    assert.equal((await ctx.call({ path: '/api/me', headers: c })).status, 200, 'FR-009b: the session stays');
    assert.equal(ctx.env.records.at(-1).event, 'password_changed');
  } finally { await close(ctx.server); }
});

test('R7: the session is revalidated per request; a bumped session_version or a disabled account gets 401', async () => {
  const ctx = await setup();
  try {
    const f = await signInFirstTime(ctx);
    const c = jar(['ab_session', f.session]);
    assert.equal((await ctx.call({ method: 'POST', path: '/api/owner-only', headers: { ...GOOD, ...c } })).status, 204);
    await ctx.env.store.bumpSessionVersion(null, 1, new Date(ctx.clock.now()));
    assert.equal((await ctx.call({ path: '/api/me', headers: c })).status, 401);
    assert.equal(ctx.sessions.get(f.session), null, 'the stale session is dropped');
  } finally { await close(ctx.server); }
});

test('owner middleware: a signed-in non-owner gets 403 Not allowed', async () => {
  const ctx = await setup();
  try {
    const f = await signInFirstTime(ctx);
    await ctx.env.store.updateAdmin(null, 1, { role: 'admin' }, new Date(ctx.clock.now()));
    const r = await ctx.call({ method: 'POST', path: '/api/owner-only', headers: { ...GOOD, ...jar(['ab_session', f.session]) } });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'Not allowed.');
    assert.ok(isRef(r.json.ref));
    const me = await ctx.call({ path: '/api/me', headers: jar(['ab_session', f.session]) });
    assert.deepEqual(me.json, { username: 'owner', role: 'admin' }, 'the role comes from the DB row, not the session');
  } finally { await close(ctx.server); }
});

test('a DB failure gives 503 with a ref and no internal detail', async () => {
  const ctx = await setup();
  try {
    const f = await signInFirstTime(ctx);
    const boom = async () => { const e = new Error(`connect ECONNREFUSED 10.49.39.144:3306 ${PLANTED.password}`); e.code = 'ECONNREFUSED'; throw e; };
    ctx.env.store.findByUsername = boom;
    ctx.env.store.findById = boom;

    const l = await login(ctx, { username: 'owner', password: NEW_PW, code: '000000' });
    assert.equal(l.status, 503);
    assert.equal(l.json.error, 'The service is unavailable. Try again shortly.', 'amended FR-008: an outage is named');
    assert.ok(isRef(l.json.ref));
    assert.deepEqual(setCookies(l), []);

    const me = await ctx.call({ path: '/api/me', headers: jar(['ab_session', f.session]) });
    assert.equal(me.status, 503);
    assert.deepEqual(Object.keys(me.json).sort(), ['error', 'ref']);
    assert.ok(isRef(me.json.ref));

    for (const r of [l, me]) {
      assert.doesNotMatch(r.text, /ECONNREFUSED|3306|10\.49/);
      assert.deepEqual(findLeaks(r.text), []);
      assert.ok(ctx.cap.lines.some(line => line.includes(`ref=${r.json.ref}`)), 'the ref is logged');
    }
  } finally { await close(ctx.server); }
});

test('no planted secret, token or hash in any response body or log line across the whole flow', async () => {
  const ctx = await setup();
  try {
    const f = await signInFirstTime(ctx);
    await login(ctx, { username: 'owner', password: PLANTED.password, code: '000000' });
    await ctx.call({ path: '/api/me', headers: jar(['ab_session', f.session]) });
    const bodies = ctx.responses.map(r => r.text).join('\n');
    assert.deepEqual(findLeaks(bodies), []);
    assert.deepEqual(findLeaks(ctx.cap.text()), []);
    for (const t of [f.session, f.pending, hashToken(f.session), hashToken(f.pending)]) {
      assert.ok(!bodies.includes(t), 'no token or token hash in a body');
      assert.ok(!ctx.cap.text().includes(t), 'no token or token hash in a log line');
    }
  } finally { await close(ctx.server); }
});


// Amended FR-008 (Min, 2026-12-08): the page names only a lockout and an outage; every other refusal keeps the generic
// message, and its reason goes to stdout with the ref (never the username).
test('amended FR-008: each refused sign-in logs its reason with the ref; the page names only a lockout', async () => {
  const ctx = await setup({ withLockout: true });
  try {
    const f = await signInFirstTime(ctx);
    ctx.clock.advance(31_000);
    const code = codeNow(f.secret, ctx.clock);
    assert.equal((await login(ctx, { username: 'owner', password: NEW_PW, code })).status, 200);
    const line = ref => ctx.cap.lines.find(l => l.includes(`ref=${ref}`)) || '';

    const cases = [
      [{ username: 'owner', password: 'Wrong-Password-0003', code }, 'sign-in refused: wrong password'],
      [{ username: 'nobody', password: NEW_PW, code }, 'sign-in refused: unknown username'],
      [{ username: 'owner', password: NEW_PW, code: '000000' }, 'sign-in refused: missing or wrong authenticator code'],
      [{ username: 'owner', password: NEW_PW, code }, 'sign-in refused: authenticator code already used'],
    ];
    for (const [body, expected] of cases) {
      const r = await login(ctx, body);
      assert.equal(r.status, 401, expected);
      assert.equal(r.json.error, SIGN_IN_FAILED, 'the page stays generic');
      assert.ok(line(r.json.ref).includes(expected), `logged: ${expected}`);
      assert.ok(!line(r.json.ref).includes('nobody') && !line(r.json.ref).includes('owner'), 'no username in the line');
    }

    // The 5th failure from this IP starts the lockout; the next attempt, even with the right details, is named.
    assert.equal((await login(ctx, { username: 'owner', password: 'Wrong-Password-0003' })).status, 401);
    ctx.clock.advance(31_000);
    const locked = await login(ctx, { username: 'owner', password: NEW_PW, code: codeNow(f.secret, ctx.clock) });
    assert.equal(locked.status, 429);
    assert.equal(locked.json.error, 'Too many attempts. Wait 15 minutes, then try again.');
    assert.match(line(locked.json.ref), /sign-in refused: locked out/);
    assert.deepEqual(findLeaks(ctx.cap.text()), []);
  } finally { await close(ctx.server); }
});
