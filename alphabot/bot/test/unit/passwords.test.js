'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const pw = require('../../lib/passwords');

test('policy (FR-009): length 12 to 128', () => {
  assert.equal(pw.policyError('short-pw-11'), 'too_short');
  assert.equal(pw.policyError('a'.repeat(12) + 'X1'), null);
  assert.equal(pw.policyError('x'.repeat(129)), 'too_long');
  assert.equal(pw.policyError('x'.repeat(128)), null);
});

test('policy: not the username, in any case', () => {
  assert.equal(pw.policyError('Siti.Admin.01', { username: 'siti.admin.01' }), 'is_username');
});

test('policy: every built-in default is refused, in any case', () => {
  for (const p of pw.KNOWN_DEFAULTS) {
    assert.equal(pw.policyError(p), p.length < 12 ? 'too_short' : 'common', p);
    assert.equal(pw.policyError(p.toUpperCase()), p.length < 12 ? 'too_short' : 'common', p);
  }
  assert.equal(pw.policyError('password1234'), 'common');
});

test('policy: non-strings are invalid', () => {
  assert.equal(pw.policyError(undefined), 'invalid');
  assert.equal(pw.policyError(12345678901234), 'invalid');
});

test('hash format is scrypt$15$8$1$<salt>$<key> and round-trips', async () => {
  const stored = await pw.hash('Correct-Horse-42');
  assert.match(stored, /^scrypt\$15\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==$/);
  assert.equal(await pw.verify('Correct-Horse-42', stored), true);
});

test('a wrong password, a wrong-length guess and an empty guess fail', async () => {
  const stored = await pw.hash('Correct-Horse-42');
  assert.equal(await pw.verify('Correct-Horse-43', stored), false);
  assert.equal(await pw.verify('', stored), false);
  assert.equal(await pw.verify('x'.repeat(5000), stored), false);
});

test('the same password hashes differently each time (random salt)', async () => {
  const [a, b] = await Promise.all([pw.hash('Same-Password-99'), pw.hash('Same-Password-99')]);
  assert.notEqual(a, b);
});

test('malformed or unknown stored hashes never verify', async () => {
  for (const bad of ['', 'plain', 'scrypt$15$8$1$abc', 'bcrypt$2b$10$abc$def', null]) {
    assert.equal(await pw.verify('Correct-Horse-42', bad), false, String(bad));
  }
});

test('verifyDummy runs a real scrypt and always returns false (unknown-username timing)', async () => {
  const before = pw._stats.scryptCalls;
  assert.equal(await pw.verifyDummy('anything-at-all'), false);
  assert.ok(pw._stats.scryptCalls > before);
});

test('normalizeUsername lowercases and enforces the data-model rule', () => {
  assert.equal(pw.normalizeUsername('Siti.Admin'), 'siti.admin');
  assert.equal(pw.normalizeUsername('  ab_c  '), null);       // surrounding spaces are not trimmed away
  assert.equal(pw.normalizeUsername('ab'), null);             // too short
  assert.equal(pw.normalizeUsername('_abc'), null);           // must start with a letter or digit
  assert.equal(pw.normalizeUsername('a'.repeat(33)), null);   // too long
  assert.equal(pw.normalizeUsername('abc def'), null);
  assert.equal(pw.normalizeUsername(42), null);
});
