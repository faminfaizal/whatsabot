'use strict';
// T054: the US3 scenario end to end over HTTP (spec US3; contracts/admin-api.md "Admins"): add, change a role,
// disable a signed-in admin, re-enable, reset 2FA, reset a password, try to demote the last owner, and check that
// an admin and an auditor can read the list but are refused (and audited) on every owner route.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp, authMiddleware, registerAuthRoutes, registerAdminRoutes } = require('../../lib/http');
const { createAuthService } = require('../../lib/authService');
const { createAdminService } = require('../../lib/adminService');
const { createSessionStore } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { isRef } = require('../../lib/requestRef');
const passwords = require('../../lib/passwords');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const OTP = 'One-Time-Pass-0001';
const FIELDS = ['createdAt', 'enrolled', 'id', 'lastLoginAt', 'oneTimePassword', 'role', 'status', 'username'];

async function setup() {
  const clock = fakeClock();
  const env = createFakeEnv();
  const sessions = createSessionStore({ now: clock.now });
  const cap = captureLog();
  const deps = { store: env.store, audit: env.audit, transaction: env.transaction, reader: null, sessions, log: cap.log, now: clock.now };
  const auth = createAuthService({ ...deps, secretBox: createSecretBox('s'.repeat(40)) });
  const admins = createAdminService(deps);
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions, log: cap.log });
    registerAuthRoutes(a, { auth, mw });
    registerAdminRoutes(a, { admins, mw, log: cap.log });
  });
  const server = await listen(app);
  const responses = [];
  const call = async (cookie, method, path, body) => {
    const r = await request(server, { method, path, body, headers: { ...(method === 'GET' ? {} : GOOD), ...(cookie ? { cookie } : {}) } });
    responses.push(r);
    return r;
  };
  // A signed-in session for an existing admin, as a successful sign-in would leave it.
  const sessionFor = async username => {
    const a = await env.store.findByUsername(null, username);
    return `ab_session=${sessions.create({ adminId: a.id, username: a.username, sessionVersion: a.session_version }).token}`;
  };
  await env.store.insertAdmin(null, { username: 'owner', role: 'owner', password_hash: await passwords.hash(PLANTED.password),
    must_change_password: false, otp_expires_at: null, created_by: null }, new Date(clock.now()));
  await env.store.updateAdmin(null, 1, { totp_secret_enc: PLANTED.totpSecretBase32 }, new Date(clock.now()));
  return { clock, env, sessions, cap, server, call, sessionFor, responses };
}

const isError = (r, status, text) => {
  assert.equal(r.status, status, r.text);
  assert.deepEqual(Object.keys(r.json).sort(), ['error', 'ref']);
  assert.equal(r.json.error, text);
  assert.ok(isRef(r.json.ref));
};

test('US3 over HTTP: the owner adds, changes, disables, enables, resets and revokes; the last owner is protected', async () => {
  const c = await setup();
  try {
    const owner = await c.sessionFor('owner');

    // Add: 201 with the id; a taken username, bad input and a weak one-time password are refused.
    const add = await c.call(owner, 'POST', '/api/admins', { username: 'Siti', role: 'admin', oneTimePassword: OTP });
    assert.equal(add.status, 201);
    assert.deepEqual(add.json, { id: 2 });
    assert.equal((await c.call(owner, 'POST', '/api/admins', { username: 'aud', role: 'auditor', oneTimePassword: OTP })).status, 201);
    isError(await c.call(owner, 'POST', '/api/admins', { username: 'SITI', role: 'admin', oneTimePassword: OTP }), 409, 'That username is taken.');
    isError(await c.call(owner, 'POST', '/api/admins', { username: 'x', role: 'admin', oneTimePassword: OTP }), 400, 'Invalid request.');
    isError(await c.call(owner, 'POST', '/api/admins', { username: 'ali', role: 'root', oneTimePassword: OTP }), 400, 'Invalid request.');
    isError(await c.call(owner, 'POST', '/api/admins', { username: 'ali', role: 'admin', oneTimePassword: 'short' }), 400, 'Password doesn\'t meet the rules.');
    isError(await c.call(owner, 'POST', '/api/admins', []), 400, 'Invalid request.');

    // The list: exactly the contract fields, the one-time password state, no secrets (FR-021).
    const list = await c.call(owner, 'GET', '/api/admins');
    assert.equal(list.status, 200);
    assert.equal(list.headers['cache-control'], 'no-store');
    assert.deepEqual(list.json.admins.map(a => [a.username, a.role, a.status, a.enrolled, a.oneTimePassword]),
      [['aud', 'auditor', 'active', false, 'pending'], ['owner', 'owner', 'active', true, 'none'], ['siti', 'admin', 'active', false, 'pending']]);
    for (const a of list.json.admins) assert.deepEqual(Object.keys(a).sort(), FIELDS);

    // Role change applies on siti's next request, without ending her session.
    const siti = await c.sessionFor('siti');
    assert.equal((await c.call(owner, 'POST', '/api/admins/2/role', { role: 'auditor' })).status, 204);
    assert.deepEqual((await c.call(siti, 'GET', '/api/me')).json, { username: 'siti', role: 'auditor' });
    assert.equal((await c.call(owner, 'POST', '/api/admins/2/role', { role: 'admin' })).status, 204);

    // Disable a signed-in admin: her next request is refused. Enable with a new one-time password.
    assert.equal((await c.call(owner, 'POST', '/api/admins/2/disable', {})).status, 204);
    assert.equal((await c.call(siti, 'GET', '/api/me')).status, 401);
    isError(await c.call(owner, 'POST', '/api/admins/2/enable', { oneTimePassword: 'siti' }), 400, 'Password doesn\'t meet the rules.');
    assert.equal((await c.call(owner, 'POST', '/api/admins/2/enable', { oneTimePassword: OTP })).status, 204);
    let row = await c.env.store.findById(null, 2);
    assert.deepEqual([row.status, row.must_change_password, row.totp_secret_enc], ['active', true, null]);

    // Reset 2FA, reset password and revoke each end the target's session.
    for (const [path, body] of [['reset-2fa', {}], ['reset-password', { oneTimePassword: OTP }], ['revoke-sessions', {}]]) {
      const s = await c.sessionFor('aud');
      const r = await c.call(owner, 'POST', `/api/admins/3/${path}`, body);
      assert.equal(r.status, 204, path);
      assert.equal(r.text, '');
      assert.equal((await c.call(s, 'GET', '/api/me')).status, 401, `${path} ends the session`);
    }

    // The last active owner can't be disabled or demoted, even by themself.
    isError(await c.call(owner, 'POST', '/api/admins/1/disable', {}), 409, 'The last active owner can\'t be disabled or demoted.');
    isError(await c.call(owner, 'POST', '/api/admins/1/role', { role: 'admin' }), 409, 'The last active owner can\'t be disabled or demoted.');
    row = await c.env.store.findById(null, 1);
    assert.deepEqual([row.role, row.status], ['owner', 'active']);

    // Unknown or malformed ids are 404; a body that isn't an object is 400.
    isError(await c.call(owner, 'POST', '/api/admins/99/disable', {}), 404, 'Not found.');
    isError(await c.call(owner, 'POST', '/api/admins/abc/disable', {}), 404, 'Not found.');
    isError(await c.call(owner, 'POST', '/api/admins/0/disable', {}), 404, 'Not found.');
    isError(await c.call(owner, 'POST', '/api/admins/2/role', [1]), 400, 'Invalid request.');

    // Every change is audited exactly once, by the owner; refused rule checks are audited as denied.
    const mine = c.env.records.filter(r => r.actor_id === 'owner').map(r => `${r.event}:${r.target}:${r.result}`);
    assert.deepEqual(mine, [
      'admin_added:siti:ok', 'admin_added:aud:ok',
      'admin_role_changed:siti:ok', 'admin_role_changed:siti:ok',
      'admin_disabled:siti:ok', 'admin_enabled:siti:ok',
      '2fa_reset:aud:ok', 'password_reset:aud:ok', 'admin_session_revoked:aud:ok',
      'admin_disabled:owner:denied', 'admin_role_changed:owner:denied',
    ]);
    assert.deepEqual(c.env.dropped, []);
  } finally { await close(c.server); }
});

test('FR-020: an admin and an auditor can read the list but get 403 on every owner route, audited as denied', async () => {
  const c = await setup();
  try {
    const owner = await c.sessionFor('owner');
    await c.call(owner, 'POST', '/api/admins', { username: 'siti', role: 'admin', oneTimePassword: OTP });
    await c.call(owner, 'POST', '/api/admins', { username: 'aud', role: 'auditor', oneTimePassword: OTP });
    const before = JSON.stringify([...c.env.store._rows.values()]);
    const routes = [
      ['/api/admins', { username: 'new1', role: 'owner', oneTimePassword: OTP }, 'admin_added'],
      ['/api/admins/1/role', { role: 'admin' }, 'admin_role_changed'],
      ['/api/admins/1/disable', {}, 'admin_disabled'],
      ['/api/admins/1/enable', { oneTimePassword: OTP }, 'admin_enabled'],
      ['/api/admins/1/reset-2fa', {}, '2fa_reset'],
      ['/api/admins/1/reset-password', { oneTimePassword: OTP }, 'password_reset'],
      ['/api/admins/1/revoke-sessions', {}, 'admin_session_revoked'],
    ];
    for (const who of ['siti', 'aud']) {
      const s = await c.sessionFor(who);
      assert.equal((await c.call(s, 'GET', '/api/admins')).status, 200, `${who} reads the list`);
      for (const [path, body, event] of routes) {
        isError(await c.call(s, 'POST', path, body), 403, 'Not allowed.');
        const rec = c.env.records.at(-1);
        assert.deepEqual([rec.event, rec.actor_id, rec.result], [event, who, 'denied'], `${who} ${path}`);
      }
      // Even promoting themself is refused.
      isError(await c.call(s, 'POST', `/api/admins/${who === 'siti' ? 2 : 3}/role`, { role: 'owner' }), 403, 'Not allowed.');
    }
    assert.equal(JSON.stringify([...c.env.store._rows.values()]), before, 'nothing changed');
    for (const path of ['/api/admins', '/api/admins/1/disable']) {
      assert.equal((await c.call(null, path === '/api/admins' ? 'GET' : 'POST', path, path === '/api/admins' ? undefined : {})).status, 401, `${path} without a session`);
    }
  } finally { await close(c.server); }
});

test('a DB failure gives 503 with a ref; nothing secret reaches a response or a log line', async () => {
  const c = await setup();
  try {
    const owner = await c.sessionFor('owner');
    await c.call(owner, 'POST', '/api/admins', { username: 'siti', role: 'admin', oneTimePassword: PLANTED.oneTimePassword });
    const list = c.env.store.listAdmins;
    c.env.store.listAdmins = async () => { const e = new Error(`ECONNRESET ${PLANTED.password} /app/x`); e.code = 'ECONNRESET'; throw e; };
    isError(await c.call(owner, 'GET', '/api/admins'), 503, 'Couldn\'t load. Try again.');
    c.env.store.listAdmins = list;
    c.env.failAuditOnce('admin_disabled');
    isError(await c.call(owner, 'POST', '/api/admins/2/disable', {}), 503, 'Couldn\'t save. Try again.');
    assert.equal((await c.env.store.findById(null, 2)).status, 'active', 'FR-025: nothing changed');

    const bodies = c.responses.map(r => r.text).join('\n');
    assert.deepEqual(findLeaks(bodies + c.cap.text()), []);
    assert.doesNotMatch(bodies, /scrypt|ECONNRESET|totp_secret|password_hash/, 'no internal detail in a response');
    assert.ok(c.cap.text().includes('admin list failed (ECONNRESET)'));
    assert.ok(c.cap.text().includes('admin_disabled failed'));
  } finally { await close(c.server); }
});
