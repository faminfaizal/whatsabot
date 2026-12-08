'use strict';
// T060: sessions, sign-out and CSRF over HTTP with the fake clock (spec US4; FR-010, FR-013, FR-013a, FR-016, SC-005).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp, authMiddleware, registerAuthRoutes, registerAdminRoutes } = require('../../lib/http');
const { createAuthService } = require('../../lib/authService');
const { createAdminService } = require('../../lib/adminService');
const { createSessionStore } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { createLockout } = require('../../lib/lockout');
const passwords = require('../../lib/passwords');
const totp = require('../../lib/totp');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const PW = 'Seed-Password-0001';
const MIN = 60_000;

// An app instance on top of a shared store, clock and audit (a "restart" builds a second one on the same data).
function instance(env, clock, cap) {
  const sessions = createSessionStore({ now: clock.now });
  const lockout = createLockout({ now: clock.now });
  const deps = { store: env.store, audit: env.audit, transaction: env.transaction, reader: null, sessions, log: cap.log, now: clock.now };
  const auth = createAuthService({ ...deps, lockout, secretBox: createSecretBox('s'.repeat(40)) });
  const admins = createAdminService(deps);
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions, log: cap.log });
    registerAuthRoutes(a, { auth, mw });
    registerAdminRoutes(a, { admins, mw, log: cap.log });
  });
  return { app, sessions, auth };
}

async function setup() {
  const clock = fakeClock();
  const env = createFakeEnv();
  const cap = captureLog();
  const secrets = {};
  const hash = await passwords.hash(PW);
  for (const [name, role] of [['owner', 'owner'], ['siti', 'admin']]) {
    const id = await env.store.insertAdmin(null, { username: name, role, password_hash: hash, must_change_password: false,
      otp_expires_at: null, created_by: null }, new Date(clock.now()));
    secrets[name] = totp.generateSecret();
    await env.store.updateAdmin(null, id, { totp_secret_enc: createSecretBox('s'.repeat(40)).encrypt(secrets[name], String(id)) }, new Date(clock.now()));
  }
  const first = instance(env, clock, cap);
  const server = await listen(first.app);
  const call = (cookie, method, path, body, headers = GOOD) =>
    request(server, { method, path, body, headers: { ...(method === 'GET' ? {} : headers), ...(cookie ? { cookie } : {}) } });
  // A real sign-in over HTTP. Each call moves the clock one TOTP period on, so a code is never reused.
  const signIn = async (username, srv = server) => {
    clock.advance(31_000);
    const code = totp.codeAt(secrets[username], totp.stepAt(clock.now()));
    const r = await request(srv, { method: 'POST', path: '/api/auth/login', headers: GOOD, body: { username, password: PW, code } });
    assert.equal(r.status, 200, r.text);
    return (r.headers['set-cookie'] || []).find(c => c.startsWith('ab_session=')).split(';')[0];
  };
  return { clock, env, cap, server, call, signIn, first, secrets };
}

test('FR-010: a session ends after 30 min idle, and after 8 h even when it is used constantly', async () => {
  const c = await setup();
  try {
    const idle = await c.signIn('siti');
    assert.equal((await c.call(idle, 'GET', '/api/me')).status, 200);
    c.clock.advance(29 * MIN);
    assert.equal((await c.call(idle, 'GET', '/api/me')).status, 200, '29 min idle is fine, and the request resets the idle timer');
    c.clock.advance(31 * MIN);
    assert.equal((await c.call(idle, 'GET', '/api/me')).status, 401, '31 min idle ends it');

    const busy = await c.signIn('owner');
    for (let i = 0; i < 23; i++) {   // 23 x 20 min = 7 h 40 min, always inside the idle limit
      c.clock.advance(20 * MIN);
      assert.equal((await c.call(busy, 'GET', '/api/me')).status, 200, `after ${(i + 1) * 20} min`);
    }
    c.clock.advance(20 * MIN);   // 8 h in total
    assert.equal((await c.call(busy, 'GET', '/api/me')).status, 401, 'the absolute limit ends a busy session');
  } finally { await close(c.server); }
});

test('logout: 204, the cookie is cleared, the old cookie gets 401, and admin_logout is audited', async () => {
  const c = await setup();
  try {
    const s = await c.signIn('siti');
    const r = await c.call(s, 'POST', '/api/auth/logout', {});
    assert.equal(r.status, 204);
    assert.equal(r.text, '');
    const cleared = (r.headers['set-cookie'] || []).find(x => x.startsWith('ab_session='));
    assert.match(cleared, /^ab_session=;/);
    assert.match(cleared, /Max-Age=0/);
    assert.equal((await c.call(s, 'GET', '/api/me')).status, 401);
    const rec = c.env.records.at(-1);
    assert.deepEqual([rec.event, rec.actor_id, rec.result], ['admin_logout', 'siti', 'ok']);
    assert.equal((await c.call(s, 'POST', '/api/auth/logout', {})).status, 401, 'a second logout has no session');
  } finally { await close(c.server); }
});

test('logout still ends the session when the audit write fails', async () => {
  const c = await setup();
  try {
    const s = await c.signIn('siti');
    c.env.failAuditOnce('admin_logout');
    const r = await c.call(s, 'POST', '/api/auth/logout', {});
    assert.equal(r.status, 204);
    assert.equal((await c.call(s, 'GET', '/api/me')).status, 401, 'the session is gone');
    assert.ok(c.cap.text().includes('sign-out could not be audited'));
    assert.deepEqual(findLeaks(c.cap.text()), []);
  } finally { await close(c.server); }
});

test('revoke-sessions ends the target\'s session but not the owner\'s', async () => {
  const c = await setup();
  try {
    const siti = await c.signIn('siti');
    const owner = await c.signIn('owner');
    assert.equal((await c.call(owner, 'POST', '/api/admins/2/revoke-sessions', {})).status, 204);
    assert.equal((await c.call(siti, 'GET', '/api/me')).status, 401);
    assert.equal((await c.call(owner, 'GET', '/api/me')).status, 200);
  } finally { await close(c.server); }
});

test('FR-013a: a second sign-in ends the first, and says so in admin_login', async () => {
  const c = await setup();
  try {
    const one = await c.signIn('siti');
    const two = await c.signIn('siti');
    assert.notEqual(one, two);
    assert.equal((await c.call(one, 'GET', '/api/me')).status, 401, 'the first session is gone');
    assert.equal((await c.call(two, 'GET', '/api/me')).status, 200);
    const logins = c.env.records.filter(r => r.event === 'admin_login' && r.actor_id === 'siti');
    assert.deepEqual(logins.map(r => r.detail), [{ replaced_session: false }, { replaced_session: true }]);
  } finally { await close(c.server); }
});

test('FR-013 / SC-005: a new app instance (a restart) rejects the old cookie, and a fresh sign-in works', async () => {
  const c = await setup();
  const restarted = instance(c.env, c.clock, c.cap);
  const server2 = await listen(restarted.app);
  try {
    const old = await c.signIn('siti');
    assert.equal((await c.call(old, 'GET', '/api/me')).status, 200);
    const r = await request(server2, { path: '/api/me', headers: { cookie: old } });
    assert.equal(r.status, 401, 'the restarted instance has no such session');
    const fresh = await c.signIn('siti', server2);
    assert.equal((await request(server2, { path: '/api/me', headers: { cookie: fresh } })).status, 200);
  } finally { await close(server2); await close(c.server); }
});

test('FR-016: every write route without the header, without Origin or from a foreign Origin gets 403 and changes nothing', async () => {
  const c = await setup();
  try {
    const owner = await c.signIn('owner');
    const before = JSON.stringify([...c.env.store._rows.values()]);
    const recordsBefore = c.env.records.length;
    const writes = [
      ['/api/auth/login', { username: 'owner', password: PW }],
      ['/api/auth/first-password', { newPassword: 'Owners-Own-Pass-0002' }],
      ['/api/auth/enrol', { code: '123456' }],
      ['/api/auth/logout', {}],
      ['/api/me/password', { currentPassword: PW, newPassword: 'Owners-Own-Pass-0002' }],
      ['/api/admins', { username: 'new1', role: 'admin', oneTimePassword: 'One-Time-Pass-0001' }],
      ['/api/admins/2/role', { role: 'auditor' }],
      ['/api/admins/2/disable', {}],
      ['/api/admins/2/enable', { oneTimePassword: 'One-Time-Pass-0001' }],
      ['/api/admins/2/reset-2fa', {}],
      ['/api/admins/2/reset-password', { oneTimePassword: 'One-Time-Pass-0001' }],
      ['/api/admins/2/revoke-sessions', {}],
    ];
    const bad = [
      {},
      { 'x-requested-with': 'alphabot' },
      { origin: ORIGIN },
      { 'x-requested-with': 'alphabot', origin: 'http://evil.example' },
      { 'x-requested-with': 'XMLHttpRequest', origin: ORIGIN },
    ];
    for (const [path, body] of writes) {
      for (const headers of bad) {
        const r = await c.call(owner, 'POST', path, body, headers);
        assert.equal(r.status, 403, `${path} ${JSON.stringify(headers)}`);
        assert.equal(r.json.error, 'Request refused.');
      }
    }
    assert.equal(JSON.stringify([...c.env.store._rows.values()]), before, 'no row changed');
    assert.equal(c.env.records.length, recordsBefore, 'nothing audited');
    assert.equal((await c.call(owner, 'GET', '/api/me')).status, 200, 'the session survived the refused requests');
  } finally { await close(c.server); }
});

// Amended FR-008 (Min, 2026-12-08): the locked attempt is named (429) instead of the generic 401.
test('lockout over HTTP: 5 failures then a 429 for the right password, with no cookie', async () => {
  const c = await setup();
  try {
    for (let i = 0; i < 5; i++) {
      const r = await c.call(null, 'POST', '/api/auth/login', { username: 'siti', password: 'Wrong-Password-0003' });
      assert.equal(r.status, 401);
    }
    const code = totp.codeAt(c.secrets.siti, totp.stepAt(c.clock.now()));
    const r = await c.call(null, 'POST', '/api/auth/login', { username: 'siti', password: PW, code });
    assert.equal(r.status, 429);
    assert.equal(r.json.error, 'Too many attempts. Wait 15 minutes, then try again.');
    assert.equal((r.headers['set-cookie'] || []).length, 0);
    assert.equal(c.env.records.filter(r => r.event === 'admin_login_failed').length, 5);
    assert.equal(c.env.records.filter(r => r.event === 'admin_lockout').length, 2);
    assert.equal(c.env.records.at(-1).client_ip, '127.0.0.1');
  } finally { await close(c.server); }
});

// ---- T021 (feature 002; contracts/admin-api.md "Auth levels"; FR-042a, FR-045a) ----
// A probe app: the fake auth signs in whoever the cookie names, so each role can be tried directly.
async function writerProbe() {
  const env = createFakeEnv();
  const cap = captureLog();
  const people = { owner: 'owner', siti: 'admin', carol: 'auditor' };
  const auth = { authenticate: async token => (people[token] ? { admin: { id: 1, username: token, role: people[token], status: 'active' } } : null) };
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions: createSessionStore(), log: cap.log, audit: env.audit, transaction: env.transaction });
    a.post('/api/probe/link', mw.session, mw.writer('wa_link_started', () => 'wa'), (req, res) => res.status(202).json({ ok: true }));
    a.get('/api/probe/list', mw.session, mw.writerRead, (req, res) => res.json({ ok: true }));
  });
  const server = await listen(app);
  const call = (who, method, path) => request(server, { method, path, headers: { ...(method === 'GET' ? {} : GOOD), cookie: `ab_session=${who}` } });
  return { env, server, call };
}

test('T021 writer: owners and admins pass; an auditor gets 403 and one denied record naming the route\'s event', async () => {
  const p = await writerProbe();
  try {
    assert.equal((await p.call('owner', 'POST', '/api/probe/link')).status, 202);
    assert.equal((await p.call('siti', 'POST', '/api/probe/link')).status, 202);
    assert.deepEqual(p.env.records, [], 'allowed writes record nothing here (the route itself audits)');
    const r = await p.call('carol', 'POST', '/api/probe/link');
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'Not allowed.');
    assert.match(r.json.ref, /^A-/);
    assert.deepEqual(p.env.records.map(x => [x.event, x.actor_type, x.actor_id, x.target, x.result, x.detail, x.request_id]),
      [['wa_link_started', 'admin', 'carol', 'wa', 'denied', { why: 'not_allowed' }, r.json.ref]]);
    assert.deepEqual(p.env.dropped, []);
  } finally { await close(p.server); }
});

test('T021 writerRead: an auditor gets 403 on an owner-and-admin read, and reads are not audited', async () => {
  const p = await writerProbe();
  try {
    assert.equal((await p.call('siti', 'GET', '/api/probe/list')).status, 200);
    const r = await p.call('carol', 'GET', '/api/probe/list');
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'Not allowed.');
    assert.deepEqual(p.env.records, []);
  } finally { await close(p.server); }
});
