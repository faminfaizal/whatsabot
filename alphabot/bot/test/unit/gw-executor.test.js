'use strict';
// T009 (research G1, G6; constitution II and VIII): the executor alone, on a fake fetch and a fake clock. GET only, no
// redirects, the timeouts, the 1 MiB cap, one call per device with the live cooldown, 4 calls in flight, and release on
// every failure path.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createExecutor, MAX_BYTES } = require('../../lib/gateway/executor');
const { createFakeFetch, gate } = require('../helpers/fakeFetch');
const { fakeClock } = require('../helpers/clock');
const { fakeTimers, settle } = require('../helpers/fakeTimers');

const BASE = 'http://10.49.39.144:5505';

function setup(options = {}) {
  const clock = fakeClock();
  const timers = fakeTimers(clock);
  const fetch = createFakeFetch();
  const executor = createExecutor({ fetchImpl: fetch, now: clock.now, setTimer: timers.setTimer, clearTimer: timers.clearTimer, ...options });
  return { clock, timers, fetch, executor };
}

test('every request is a GET with Accept only, no redirects, no body', async () => {
  const { fetch, executor } = setup();
  fetch.on('/ok', { json: { a: 1 } });
  const out = await executor.get(`${BASE}/ok`);
  assert.equal(out.ok, true);
  assert.equal(out.status, 200);
  assert.deepEqual(JSON.parse(out.text), { a: 1 });
  assert.match(out.contentType, /application\/json/);
  assert.ok(out.bytes > 0);
  const [call] = fetch.calls;
  assert.equal(call.method, 'GET');
  assert.equal(call.redirect, 'error');
  assert.deepEqual(call.headers, { accept: 'application/json' });
  assert.equal(call.body, undefined);
  assert.equal(executor.get.length, 1, 'get takes a URL and options; there is no method to pass');
});

test('an options object can never change the method', async () => {
  const { fetch, executor } = setup();
  fetch.on('/ok', { json: {} });
  await executor.get(`${BASE}/ok`, { method: 'DELETE', redirect: 'follow', body: 'x' });
  assert.equal(fetch.calls[0].method, 'GET');
  assert.equal(fetch.calls[0].redirect, 'error');
  assert.equal(fetch.calls[0].body, undefined);
});

test('a redirect is an error, and a non-2xx status is reported without its body', async () => {
  const { fetch, executor } = setup();
  fetch.on('/moved', { redirect: true });
  fetch.on('/boom', { status: 500, json: { detail: 'stack trace with password: x' } });
  assert.equal((await executor.get(`${BASE}/moved`)).why, 'upstream');
  const bad = await executor.get(`${BASE}/boom`);
  assert.deepEqual([bad.ok, bad.why, bad.status], [false, 'upstream', 500]);
  assert.equal(bad.text, undefined, 'the upstream\'s error text never leaves the executor');
});

test('a call stops at its timeout: 15 s by default, 60 s when asked', async () => {
  for (const [timeoutMs, before] of [[15_000, 14_999], [60_000, 59_999]]) {
    const { fetch, executor, timers } = setup();
    fetch.on('/slow', { hang: true });
    let done = null;
    executor.get(`${BASE}/slow`, { timeoutMs }).then(r => { done = r; });
    await timers.runFor(before);
    assert.equal(done, null, 'still waiting just before the timeout');
    await timers.runFor(2);
    await settle();
    assert.deepEqual([done.ok, done.why], [false, 'timeout']);
    assert.equal(done.ms, timeoutMs);
  }
  const { fetch, executor, timers } = setup();
  fetch.on('/slow', { hang: true });
  const p = executor.get(`${BASE}/slow`);
  await timers.runFor(15_000);
  assert.equal((await p).why, 'timeout', 'the default is 15 s');
});

test('an answer over 1 MiB is cut off and reported', async () => {
  const { fetch, executor } = setup();
  assert.equal(MAX_BYTES, 1_048_576);
  fetch.on('/big', { oversize: MAX_BYTES + 1 });
  fetch.on('/fits', { oversize: MAX_BYTES });
  const big = await executor.get(`${BASE}/big`);
  assert.deepEqual([big.ok, big.why], [false, 'too_large']);
  assert.equal(big.text, undefined);
  const fits = await executor.get(`${BASE}/fits`);
  assert.equal(fits.ok, true);
  assert.equal(fits.bytes, MAX_BYTES);
});

test('a network failure is "upstream", with no detail', async () => {
  const { fetch, executor } = setup();
  fetch.on('/down', { fail: true });
  assert.deepEqual([(await executor.get(`${BASE}/down`)).why], ['upstream']);
});

test('one call per device at a time: a second one is refused at once; other devices are free', () => {
  const { executor } = setup();
  const first = executor.acquireDevice('1:olt-kl-01');
  assert.equal(first.ok, true);
  const second = executor.acquireDevice('1:olt-kl-01');
  assert.equal(second.ok, false);
  assert.ok(second.waitS >= 1);
  assert.equal(executor.acquireDevice('1:olt-pj-02').ok, true, 'another device');
  assert.equal(executor.acquireDevice('2:olt-kl-01').ok, true, 'the same name on another upstream');
  first.release();
  first.release();   // twice is harmless
  assert.equal(executor.acquireDevice('1:olt-kl-01').ok, true, 'free again, no cooldown for a normal call');
});

test('a live-device call leaves a 10 s cooldown', async () => {
  const { executor, clock } = setup();
  executor.acquireDevice('1:x', true).release();
  const blocked = executor.acquireDevice('1:x', true);
  assert.deepEqual([blocked.ok, blocked.waitS], [false, 10]);
  clock.advance(4000);
  assert.equal(executor.acquireDevice('1:x', false).waitS, 6, 'any command for that device waits out the cooldown');
  clock.advance(6000);
  assert.equal(executor.acquireDevice('1:x', true).ok, true);
});

test('4 calls in flight; a fifth waits for a slot, at most 5 s; a restart of the executor starts empty', async () => {
  const { executor, timers } = setup();
  const gates = Array.from({ length: 4 }, () => gate());
  const running = gates.map(g => executor.withSlot(() => g.promise));
  await settle();
  let fifth = null;
  executor.withSlot(async () => 'fifth ran').then(r => { fifth = r; });
  await settle();
  assert.equal(fifth, null, 'waits, no slot yet');
  assert.deepEqual(executor.sizes(), { devices: 0, waiting: 1, running: 4 });
  gates[0].open();
  await settle();
  assert.deepEqual(fifth, { ok: true, value: 'fifth ran' });
  let sixth = null;
  const gate5 = gate();
  executor.withSlot(() => gate5.promise);
  await settle();
  executor.withSlot(async () => 'never').then(r => { sixth = r; });
  await timers.runFor(5000);
  assert.deepEqual(sixth, { ok: false, why: 'busy' }, 'gave up after 5 s');
  for (const g of gates) g.open();
  gate5.open();
  await Promise.all(running);
  await settle();
  assert.deepEqual(executor.sizes(), { devices: 0, waiting: 0, running: 0 });
  assert.deepEqual(setup().executor.sizes(), { devices: 0, waiting: 0, running: 0 });
});

test('at most 50 wait; the next is refused at once', async () => {
  const { executor } = setup();
  const g = gate();
  const all = Array.from({ length: 4 + 50 }, () => executor.withSlot(() => g.promise));
  await settle();
  assert.deepEqual(executor.sizes(), { devices: 0, waiting: 50, running: 4 });
  assert.deepEqual(await executor.withSlot(async () => 1), { ok: false, why: 'busy' });
  g.open();
  await Promise.all(all);
  assert.deepEqual(executor.sizes(), { devices: 0, waiting: 0, running: 0 });
});

test('the slot is released when the work throws, and the device guard stays bounded', async () => {
  const { executor } = setup({ deviceCap: 3 });
  await assert.rejects(executor.withSlot(async () => { throw new Error('x'); }), /x/);
  assert.equal(executor.sizes().running, 0);
  for (let i = 0; i < 10; i++) executor.acquireDevice(`1:d${i}`);
  assert.equal(executor.sizes().devices, 3, 'capped');
});

test('an entry a crashed path never released frees itself after its TTL', () => {
  const { executor, clock } = setup();
  assert.equal(executor.acquireDevice('1:x').ok, true);
  clock.advance(89_999);
  assert.equal(executor.acquireDevice('1:x').ok, false);
  clock.advance(2);
  assert.equal(executor.acquireDevice('1:x').ok, true);
});

// T030 (feature 005; research M10): trySlot never waits and never queues, shares the 4-call count with withSlot, and
// releases its slot on every path.
test('trySlot runs at once with a free slot, and is refused at once when 4 calls are in flight', async () => {
  const { executor } = setup();
  assert.deepEqual(await executor.trySlot(async () => 'ran'), { ok: true, value: 'ran' });
  assert.equal(executor.sizes().running, 0);

  const g = gate();
  const held = Array.from({ length: 4 }, () => executor.withSlot(() => g.promise));
  await settle();
  assert.equal(executor.sizes().running, 4);
  let called = false;
  assert.deepEqual(await executor.trySlot(async () => { called = true; }), { ok: false, why: 'busy' });
  assert.equal(called, false, 'the work did not start');
  assert.deepEqual(executor.sizes(), { devices: 0, waiting: 0, running: 4 }, 'it did not queue behind the four');
  g.open();
  await Promise.all(held);
  assert.deepEqual(await executor.trySlot(async () => 'again'), { ok: true, value: 'again' });
});

test('trySlot counts against the same 4 calls as withSlot, and frees its slot when the work throws', async () => {
  const { executor } = setup();
  const g = gate();
  const tries = Array.from({ length: 4 }, () => executor.trySlot(() => g.promise));
  await settle();
  assert.equal(executor.sizes().running, 4);
  assert.deepEqual(await executor.trySlot(async () => 1), { ok: false, why: 'busy' });
  const queued = executor.withSlot(async () => 'waited');   // a staff call still waits for a slot as before
  await settle();
  assert.equal(executor.sizes().waiting, 1);
  g.open();
  await Promise.all(tries);
  assert.deepEqual(await queued, { ok: true, value: 'waited' });
  await assert.rejects(executor.trySlot(async () => { throw new Error('x'); }), /x/);
  assert.equal(executor.sizes().running, 0);
});
