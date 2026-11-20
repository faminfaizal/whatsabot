'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionStore } = require('../../lib/sessions');
const { fakeClock } = require('../helpers/clock');

const MIN = 60_000;
const ADMIN = { adminId: 7, username: 'siti', sessionVersion: 0 };

function store(opts = {}) {
  const clock = fakeClock();
  return { clock, s: createSessionStore({ now: clock.now, ...opts }) };
}

test('a new session is valid and carries the admin and its session_version', () => {
  const { s } = store();
  const { token, replaced } = s.create(ADMIN);
  assert.equal(replaced, false);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const got = s.get(token);
  assert.equal(got.adminId, 7);
  assert.equal(got.username, 'siti');
  assert.equal(got.sessionVersion, 0);
});

test('FR-010: 30 minutes idle ends a session; activity keeps it alive', () => {
  const { s, clock } = store();
  const { token } = s.create(ADMIN);
  clock.advance(29 * MIN);
  assert.ok(s.get(token));
  s.touch(token);
  clock.advance(30 * MIN);
  assert.ok(s.get(token), 'exactly 30 min since the last activity is still allowed');
  clock.advance(1);
  assert.equal(s.get(token), null);
});

test('FR-010: 8 hours after sign-in a session ends, even while active', () => {
  const { s, clock } = store();
  const { token } = s.create(ADMIN);
  for (let i = 0; i < 23; i++) { clock.advance(20 * MIN); s.touch(token); assert.ok(s.get(token), `at ${(i + 1) * 20} min`); }
  clock.advance(20 * MIN);   // 8 h exactly
  assert.equal(s.get(token), null);
});

test('FR-013a: one session per admin; a new sign-in replaces the old', () => {
  const { s } = store();
  const first = s.create(ADMIN);
  const second = s.create(ADMIN);
  assert.equal(second.replaced, true);
  assert.equal(s.get(first.token), null);
  assert.ok(s.get(second.token));
  assert.equal(s.hasSessionFor(7), true);
});

test('constitution IV: the admin index never outgrows the session map', () => {
  const { s, clock } = store({ maxSessions: 3 });
  const tokens = [1, 2, 3, 4, 5].map(id => s.create({ ...ADMIN, adminId: id }).token);   // cap eviction of 1 and 2
  assert.deepEqual(s.sizes(), { sessions: 3, index: 3, pending: 0 });
  assert.equal(s.hasSessionFor(1), false);
  s.end(tokens[2]);                                    // sign-out
  assert.deepEqual(s.sizes(), { sessions: 2, index: 2, pending: 0 });
  s.endForAdmin(4);                                    // revoke
  assert.deepEqual(s.sizes(), { sessions: 1, index: 1, pending: 0 });
  clock.advance(31 * MIN);
  s.sweep();                                           // idle expiry
  assert.deepEqual(s.sizes(), { sessions: 0, index: 0, pending: 0 });
});

test('a pending flow works only for its own step and expires after 10 minutes', () => {
  const { s, clock } = store();
  const token = s.createPending({ adminId: 7, username: 'siti', step: 'change_password', codeVerified: true });
  assert.equal(s.getPending(token, 'enrol'), null);
  assert.equal(s.getPending(token, 'change_password').codeVerified, true);
  assert.equal(s.get(token), null, 'a pending token is never a session');
  clock.advance(10 * MIN);
  assert.equal(s.getPending(token, 'change_password'), null);
});

test('a pending flow can move to the next step and hold the new TOTP secret', () => {
  const { s } = store();
  const token = s.createPending({ adminId: 7, username: 'siti', step: 'change_password' });
  s.updatePending(token, { step: 'enrol', totpSecret: Buffer.from('x') });
  assert.equal(s.getPending(token, 'change_password'), null);
  assert.deepEqual(s.getPending(token, 'enrol').totpSecret, Buffer.from('x'));
  s.endPending(token);
  assert.equal(s.getPending(token, 'enrol'), null);
});

test('pending flows are capped at 200', () => {
  const { s } = store();
  for (let i = 0; i < 250; i++) s.createPending({ adminId: i, username: `u${i}`, step: 'enrol' });
  assert.equal(s.sizes().pending, 200);
});

test('SC-005: a fresh store (a restart) accepts no earlier token', () => {
  const { s } = store();
  const { token } = s.create(ADMIN);
  const pending = s.createPending({ adminId: 7, username: 'siti', step: 'enrol' });
  const { s: restarted } = store();
  assert.equal(restarted.get(token), null);
  assert.equal(restarted.getPending(pending, 'enrol'), null);
});

test('only SHA-256 hashes of tokens are stored, never the tokens', () => {
  const { s } = store();
  const { token } = s.create(ADMIN);
  const pending = s.createPending({ adminId: 8, username: 'ali', step: 'enrol' });
  const dump = JSON.stringify(s._dump());
  assert.ok(!dump.includes(token));
  assert.ok(!dump.includes(pending));
  for (const key of s._dump().sessionKeys.concat(s._dump().pendingKeys)) assert.match(key, /^[0-9a-f]{64}$/);
});

test('garbage tokens are simply invalid', () => {
  const { s } = store();
  for (const bad of [undefined, null, '', 'x', 42, {}]) {
    assert.equal(s.get(bad), null);
    assert.equal(s.getPending(bad, 'enrol'), null);
  }
});
