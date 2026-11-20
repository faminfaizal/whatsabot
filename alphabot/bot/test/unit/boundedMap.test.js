'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { BoundedMap } = require('../../lib/boundedMap');
const { fakeClock } = require('../helpers/clock');

test('requires a positive max and ttl', () => {
  assert.throws(() => new BoundedMap({ max: 0, ttlMs: 1000 }));
  assert.throws(() => new BoundedMap({ max: 10, ttlMs: 0 }));
});

test('cap: the oldest entry is evicted first, with reason "cap"', () => {
  const evicted = [];
  const m = new BoundedMap({ max: 2, ttlMs: 60_000, onEvict: (k, v, reason) => evicted.push([k, v, reason]) });
  m.set('a', 1); m.set('b', 2); m.set('c', 3);
  assert.equal(m.size, 2);
  assert.equal(m.get('a'), undefined);
  assert.equal(m.get('c'), 3);
  assert.deepEqual(evicted, [['a', 1, 'cap']]);
});

test('re-setting a key moves it to the newest position and is not an eviction', () => {
  const evicted = [];
  const m = new BoundedMap({ max: 2, ttlMs: 60_000, onEvict: (k, v, r) => evicted.push([k, r]) });
  m.set('a', 1); m.set('b', 2); m.set('a', 10); m.set('c', 3);
  assert.equal(m.get('a'), 10);
  assert.equal(m.get('b'), undefined);
  assert.deepEqual(evicted, [['b', 'cap']]);
});

test('ttl: an expired entry is gone on read (lazy expiry) with reason "ttl"', () => {
  const clock = fakeClock();
  const evicted = [];
  const m = new BoundedMap({ max: 10, ttlMs: 1000, now: clock.now, onEvict: (k, v, r) => evicted.push([k, r]) });
  m.set('a', 1);
  clock.advance(999);
  assert.equal(m.get('a'), 1);
  clock.advance(1);
  assert.equal(m.get('a'), undefined);
  assert.equal(m.has('a'), false);
  assert.deepEqual(evicted, [['a', 'ttl']]);
});

test('per-entry ttl overrides the default', () => {
  const clock = fakeClock();
  const m = new BoundedMap({ max: 10, ttlMs: 1000, now: clock.now });
  m.set('long', 1, { ttlMs: 5000 });
  clock.advance(2000);
  assert.equal(m.get('long'), 1);
});

test('sweep() removes every expired entry and reports each one', () => {
  const clock = fakeClock();
  const evicted = [];
  const m = new BoundedMap({ max: 10, ttlMs: 1000, now: clock.now, onEvict: (k, v, r) => evicted.push([k, r]) });
  m.set('a', 1); m.set('b', 2);
  clock.advance(500);
  m.set('c', 3);
  clock.advance(600);
  assert.equal(m.sweep(), 2);
  assert.equal(m.size, 1);
  assert.deepEqual(evicted, [['a', 'ttl'], ['b', 'ttl']]);
});

test('delete() reports reason "delete"; deleting a missing key does nothing', () => {
  const evicted = [];
  const m = new BoundedMap({ max: 10, ttlMs: 1000, onEvict: (k, v, r) => evicted.push([k, r]) });
  m.set('a', 1);
  assert.equal(m.delete('a'), true);
  assert.equal(m.delete('a'), false);
  assert.deepEqual(evicted, [['a', 'delete']]);
});

test('an onEvict that throws does not break the map', () => {
  const m = new BoundedMap({ max: 1, ttlMs: 1000, onEvict: () => { throw new Error('boom'); } });
  m.set('a', 1);
  m.set('b', 2);
  assert.equal(m.size, 1);
  assert.equal(m.get('b'), 2);
});

test('SC-008: 100,000 distinct inserts never exceed the cap', () => {
  const max = 10_000;
  const m = new BoundedMap({ max, ttlMs: 15 * 60_000 });
  let peak = 0;
  for (let i = 0; i < 100_000; i++) {
    m.set(`10.0.${i >> 8}.${i & 255}#${i}`, { failures: [i] });
    if (m.size > peak) peak = m.size;
  }
  assert.equal(peak, max);
  assert.equal(m.size, max);
});

test('the sweep timer is unref\'d and stops cleanly', () => {
  const m = new BoundedMap({ max: 10, ttlMs: 1000, sweepMs: 60_000 });
  const timer = m.start();
  assert.equal(timer.hasRef(), false);
  m.stop();
});
