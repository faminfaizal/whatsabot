'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const totp = require('../../lib/totp');
const rfc = require('../fixtures/rfc6238.json');

const SECRET = Buffer.from(rfc.secretAscii, 'ascii');

test('RFC 6238 Appendix B SHA1 vectors (6-digit)', () => {
  for (const v of rfc.vectors) {
    assert.equal(totp.codeAt(SECRET, totp.stepAt(v.time * 1000)), v.totp6, `t=${v.time}`);
    assert.equal(totp.codeAt(SECRET, totp.stepAt(v.time * 1000), 8), v.totp8, `t=${v.time} (8 digits)`);
  }
});

test('stepAt uses 30-second steps from the Unix epoch', () => {
  assert.equal(totp.stepAt(0), 0);
  assert.equal(totp.stepAt(29_999), 0);
  assert.equal(totp.stepAt(30_000), 1);
});

test('match accepts the current step and one either side; two steps off is refused', () => {
  const now = 1_111_111_111_000;
  const t = totp.stepAt(now);
  for (const d of [-1, 0, 1]) assert.equal(totp.match(SECRET, totp.codeAt(SECRET, t + d), now, null), t + d, `d=${d}`);
  for (const d of [-2, 2]) assert.equal(totp.match(SECRET, totp.codeAt(SECRET, t + d), now, null), null, `d=${d}`);
});

test('match refuses a step at or before lastStep (replay, FR-006)', () => {
  const now = 1_234_567_890_000;
  const t = totp.stepAt(now);
  const code = totp.codeAt(SECRET, t);
  assert.equal(totp.match(SECRET, code, now, t), null);
  assert.equal(totp.match(SECRET, code, now, t + 1), null);
  assert.equal(totp.match(SECRET, code, now, t - 1), t);
  assert.equal(totp.match(SECRET, totp.codeAt(SECRET, t - 1), now, t - 1), null);
});

test('match ignores anything that is not exactly 6 digits', () => {
  const now = 1_234_567_890_000;
  const code = totp.codeAt(SECRET, totp.stepAt(now));
  for (const bad of ['', `${code} `, `0${code}`, code.slice(1), 'abcdef', null, 123456]) {
    assert.equal(totp.match(SECRET, bad, now, null), null, String(bad));
  }
});

test('base32 (RFC 4648) encodes and decodes, ignoring case, spaces and padding', () => {
  assert.equal(totp.base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
  assert.deepEqual(totp.base32Decode('mzxw 6ytb oi======'), Buffer.from('foobar'));
  const s = totp.generateSecret();
  assert.equal(s.length, 20);
  assert.deepEqual(totp.base32Decode(totp.base32Encode(s)), s);
  assert.throws(() => totp.base32Decode('MZXW1'));   // 1 is not in the alphabet
});

test('the manual key is grouped by 4 for typing', () => {
  assert.equal(totp.groupKey('JBSWY3DPEHPK3PXPJBSW'), 'JBSW Y3DP EHPK 3PXP JBSW');
});

test('the otpauth URI matches contracts/admin-api.md', () => {
  const uri = totp.otpauthUri({ account: 'siti.admin', secret: Buffer.from('foobar') });
  assert.equal(uri, 'otpauth://totp/AlphaBot:siti.admin?secret=MZXW6YTBOI&issuer=AlphaBot&digits=6&period=30');
});
