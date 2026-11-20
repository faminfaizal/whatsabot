'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newRef, isRef } = require('../../lib/requestRef');

test('admin refs are A- plus 6 Crockford base32 characters', () => {
  for (let i = 0; i < 1000; i++) {
    const ref = newRef();
    assert.match(ref, /^A-[0-9A-HJKMNP-TV-Z]{6}$/);
    assert.ok(isRef(ref));
  }
});

test('refs never contain the ambiguous letters I, L, O or U', () => {
  const all = Array.from({ length: 2000 }, () => newRef().slice(2)).join('');
  assert.doesNotMatch(all, /[ILOU]/);
});

test('refs are random, not sequential', () => {
  const set = new Set(Array.from({ length: 1000 }, () => newRef()));
  assert.ok(set.size > 990);
});

test('isRef rejects anything else', () => {
  for (const bad of ['', 'A-', 'A-7KQ2M', 'A-7KQ2MXX', 'a-7kq2mx', 'A-7KQ2MI', 'Q 12345', null, 42]) {
    assert.equal(isRef(bad), false, String(bad));
  }
});
