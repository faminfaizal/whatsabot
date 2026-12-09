'use strict';
// T004 (feature 005; FR-031, research M9, SC-008): a timer-driven refresh (header X-Alphabot-Background: 1) checks the
// session but doesn't renew its 30 min idle timer. Without the header a poll keeps the session alive, as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp, authMiddleware, registerAuthRoutes } = require('../../lib/http');
const { createAuthService } = require('../../lib/authService');
const { createSessionStore } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { createLockout } = require('../../lib/lockout');
const passwords = require('../../lib/passwords');
const totp = require('../../lib/totp');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const BG = { 'x-alphabot-background': '1' };
const PW = 'Seed-Password-0001';
const MIN = 60_000;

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
  const sessions = createSessionStore({ now: clock.now });
  const lockout = createLockout({ now: clock.now });
  const deps = { store: env.store, audit: env.audit, transaction: env.transaction, reader: null, sessions, log: cap.log, now: clock.now };
  const auth = createAuthService({ ...deps, lockout, secretBox: createSecretBox('s'.repeat(40)) });
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions, log: cap.log });
    registerAuthRoutes(a, { auth, mw });
    // Stand-ins for the polled routes: the session middleware is the same one every route uses.
    a.get('/api/wa/status', mw.session, (req, res) => res.json({ status: 'connected' }));
    a.get('/api/team-sends/:id', mw.session, (req, res) => res.json({ status: 'running' }));
  });
  const server = await listen(app);
  const get = (cookie, p, headers = {}) => request(server, { method: 'GET', path: p, headers: { ...headers, cookie } });
  const signIn = async username => {
    clock.advance(31_000);
    const code = totp.codeAt(secrets[username], totp.stepAt(clock.now()));
    const r = await request(server, { method: 'POST', path: '/api/auth/login', headers: GOOD, body: { username, password: PW, code } });
    assert.equal(r.status, 200, r.text);
    return (r.headers['set-cookie'] || []).find(c => c.startsWith('ab_session=')).split(';')[0];
  };
  return { clock, env, server, get, signIn };
}

// Polls every 5 s for `minutes`, like the WhatsApp tab and the Teams send progress do.
function pollFor(c, cookie, minutes, headers, route = '/api/wa/status') {
  return async () => {
    const results = [];
    for (let t = 0; t < minutes * 60; t += 5) {
      c.clock.advance(5_000);
      results.push((await c.get(cookie, route, headers)).status);
    }
    return results;
  };
}

test('FR-031: 31 min of background polls (WhatsApp status and Teams send progress) end the session after 30 min', async () => {
  const c = await setup();
  try {
    const cookie = await c.signIn('siti');
    assert.equal((await c.get(cookie, '/api/me')).status, 200);
    const results = await pollFor(c, cookie, 31, BG)();
    assert.equal(results[0], 200);
    assert.equal(results.at(-1), 401, 'the last poll finds the session ended');
    assert.equal(results.filter(s => s === 200).length, 360, '30 min of 5 s polls were served, then the idle limit applied');

    const second = await c.signIn('owner');
    c.clock.advance(29 * MIN);
    for (let i = 0; i < 20; i++) assert.equal((await c.get(second, '/api/team-sends/7', BG)).status, 200);
    c.clock.advance(2 * MIN);
    assert.equal((await c.get(second, '/api/team-sends/7', BG)).status, 401, 'Teams polls did not keep it alive either');
  } finally { await close(c.server); }
});

test('without the header the same polls keep the session alive (today\'s behaviour: the header is what changes it)', async () => {
  const c = await setup();
  try {
    const cookie = await c.signIn('siti');
    const results = await pollFor(c, cookie, 31, {})();
    assert.ok(results.every(s => s === 200), 'never signed out while polling without the header');
  } finally { await close(c.server); }
});

test('one ordinary request at minute 20 renews the idle timer; background polls around it do not extend it further', async () => {
  const c = await setup();
  try {
    const cookie = await c.signIn('siti');
    await pollFor(c, cookie, 20, BG)();
    assert.equal((await c.get(cookie, '/api/me')).status, 200, 'an ordinary request at minute 20');
    const after = await pollFor(c, cookie, 29, BG)();
    assert.ok(after.every(s => s === 200), '29 min of background polls after it are still inside the renewed 30 min');
    c.clock.advance(2 * MIN);
    assert.equal((await c.get(cookie, '/api/wa/status', BG)).status, 401, 'but not past 30 min since the ordinary request');
  } finally { await close(c.server); }
});

test('the 8 h absolute limit is unchanged, and a disabled admin is refused on a background request as before', async () => {
  const c = await setup();
  try {
    const busy = await c.signIn('owner');
    for (let i = 0; i < 23; i++) {
      c.clock.advance(20 * MIN);
      assert.equal((await c.get(busy, '/api/me')).status, 200);
    }
    c.clock.advance(20 * MIN);
    assert.equal((await c.get(busy, '/api/wa/status', BG)).status, 401, 'absolute limit');

    const siti = await c.signIn('siti');
    const row = await c.env.store.findByUsername(null, 'siti');
    await c.env.store.updateAdmin(null, row.id, { status: 'disabled' }, new Date(c.clock.now()));
    assert.equal((await c.get(siti, '/api/wa/status', BG)).status, 401, 'a disabled admin is refused');
  } finally { await close(c.server); }
});

test('the WhatsApp and Teams pages send their timer-driven calls as background calls', () => {
  const dir = path.join(__dirname, '..', '..', 'admin', 'js');
  const wa = fs.readFileSync(path.join(dir, 'whatsapp.js'), 'utf8');
  const teams = fs.readFileSync(path.join(dir, 'teams.js'), 'utf8');
  const api = fs.readFileSync(path.join(dir, 'api.js'), 'utf8');
  assert.match(api, /X-Alphabot-Background/);
  assert.match(wa, /get\('\/api\/wa\/status', \{ background \}\)/);
  assert.match(wa, /if \(visible\(\)\) await refresh\(true\)/, 'the timer asks for a background refresh');
  assert.match(teams, /get\(`\/api\/team-sends\/\$\{watching\}`, \{ background: true \}\)/);
});
