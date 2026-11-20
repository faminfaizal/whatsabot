'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createSecretBox } = require('../../lib/secretBox');

const SECRET_A = 'a'.repeat(16) + crypto.randomBytes(24).toString('hex');
const SECRET_B = 'b'.repeat(16) + crypto.randomBytes(24).toString('hex');
const totpSecret = crypto.randomBytes(20);

test('encrypt then decrypt round-trips, bound to the admin id', () => {
  const box = createSecretBox(SECRET_A);
  const enc = box.encrypt(totpSecret, '7');
  assert.deepEqual(box.decrypt(enc, '7'), totpSecret);
});

test('stored format is v1.<iv>.<tag>.<ct> in base64url and fits admins.totp_secret_enc (160)', () => {
  const enc = createSecretBox(SECRET_A).encrypt(totpSecret, '7');
  assert.match(enc, /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/);
  assert.ok(enc.length <= 160);
});

test('each encryption uses a fresh IV', () => {
  const box = createSecretBox(SECRET_A);
  assert.notEqual(box.encrypt(totpSecret, '7'), box.encrypt(totpSecret, '7'));
});

test('a ciphertext copied to another admin row fails (AAD)', () => {
  const box = createSecretBox(SECRET_A);
  assert.throws(() => box.decrypt(box.encrypt(totpSecret, '7'), '8'));
});

test('a different BOT_SECRET fails', () => {
  const enc = createSecretBox(SECRET_A).encrypt(totpSecret, '7');
  assert.throws(() => createSecretBox(SECRET_B).decrypt(enc, '7'));
});

test('a tampered tag or ciphertext fails', () => {
  const box = createSecretBox(SECRET_A);
  const [v, iv, tag, ct] = box.encrypt(totpSecret, '7').split('.');
  const flip = s => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  assert.throws(() => box.decrypt([v, iv, flip(tag), ct].join('.'), '7'));
  assert.throws(() => box.decrypt([v, iv, tag, flip(ct)].join('.'), '7'));
});

test('malformed input fails', () => {
  const box = createSecretBox(SECRET_A);
  for (const bad of ['', 'v2.a.b.c', 'v1.a.b', null]) assert.throws(() => box.decrypt(bad, '7'), String(bad));
});

test('a BOT_SECRET under 32 bytes is refused', () => {
  assert.throws(() => createSecretBox('short-secret'));
});
