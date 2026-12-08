'use strict';
// T018 (research W5; FR-014): sends are at least 2 s apart, the queue holds at most 500, and an entry unsent after
// 10 minutes is dropped. A send while disconnected waits.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createOutbox } = require('../../lib/wa/outbox');
const { fakeClock } = require('../helpers/clock');
const { fakeTimers } = require('../helpers/fakeTimers');

function setup({ connected = true, fail = false } = {}) {
  const clock = fakeClock();
  const timers = fakeTimers(clock);
  const state = { connected, fail };
  const sentAt = [];
  const outbox = createOutbox({
    send: async (jid, text) => {
      if (state.fail) throw new Error('boom');
      sentAt.push([clock.now(), jid, text]);
      return { key: { id: `K${sentAt.length}` } };
    },
    isConnected: () => state.connected,
    now: clock.now, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
  });
  return { outbox, clock, timers, state, sentAt };
}

test('10 queued sends go out in order, at least 2 s apart, and each resolves when accepted', async () => {
  const { outbox, timers, sentAt } = setup();
  const results = Array.from({ length: 10 }, (_, i) => outbox.send('60111@s.whatsapp.net', `m${i}`));
  await timers.runFor(30_000);
  assert.equal(sentAt.length, 10);
  assert.deepEqual(sentAt.map(s => s[2]), Array.from({ length: 10 }, (_, i) => `m${i}`));
  for (let i = 1; i < sentAt.length; i++) assert.ok(sentAt[i][0] - sentAt[i - 1][0] >= 2000, `gap before m${i}`);
  assert.deepEqual(await results[0], { ok: true, key: { id: 'K1' } });
});

test('the 501st waiting entry is refused', async () => {
  const { outbox } = setup({ connected: false });
  for (let i = 0; i < 500; i++) outbox.send('60111@s.whatsapp.net', 'x');
  assert.equal(outbox.size(), 500);
  assert.deepEqual(await outbox.send('60111@s.whatsapp.net', 'one too many'), { ok: false, why: 'full' });
  outbox.stop();
});

test('a send while disconnected waits, goes out after wake(), and a 10-minute-old entry is dropped', async () => {
  const { outbox, timers, state, sentAt } = setup({ connected: false });
  const old = outbox.send('60111@s.whatsapp.net', 'old');
  await timers.runFor(9 * 60_000);
  assert.equal(sentAt.length, 0, 'nothing is sent while disconnected');
  const fresh = outbox.send('60111@s.whatsapp.net', 'fresh');
  await timers.runFor(2 * 60_000);
  state.connected = true;
  outbox.wake();
  await timers.runFor(5_000);
  assert.deepEqual(await old, { ok: false, why: 'expired' });
  assert.equal((await fresh).ok, true);
  assert.deepEqual(sentAt.map(s => s[2]), ['fresh']);
});

test('a failed send resolves with failed, never rejects, and the queue keeps going', async () => {
  const { outbox, timers, state, sentAt } = setup({ fail: true });
  const a = outbox.send('60111@s.whatsapp.net', 'a');
  await timers.runFor(1_000);
  assert.deepEqual(await a, { ok: false, why: 'failed' });
  state.fail = false;
  const b = outbox.send('60111@s.whatsapp.net', 'b');
  await timers.runFor(5_000);
  assert.equal((await b).ok, true);
  assert.equal(sentAt.length, 1);
});

// T004 (feature 003; research T3): replies overtake team messages, and the pacing and the cap are shared.
test('the low lane yields: queued replies go out before the remaining team messages, always 2 s apart', async () => {
  const { outbox, timers, sentAt } = setup();
  const J = '60111@s.whatsapp.net';
  outbox.send(J, 'low1', { lane: 'low' });
  await timers.runFor(100);
  assert.deepEqual(sentAt.map(s => s[2]), ['low1'], 'a lone low entry goes out at once');
  outbox.send(J, 'low2', { lane: 'low' });
  outbox.send(J, 'low3', { lane: 'low' });
  outbox.send(J, 'reply1');
  outbox.send(J, 'reply2');
  await timers.runFor(30_000);
  assert.deepEqual(sentAt.map(s => s[2]), ['low1', 'reply1', 'reply2', 'low2', 'low3']);
  for (let i = 1; i < sentAt.length; i++) assert.ok(sentAt[i][0] - sentAt[i - 1][0] >= 2000, `gap before ${sentAt[i][2]}`);
});

test('low-lane entries count towards the cap of 500 and expire after 10 minutes', async () => {
  const { outbox, timers, state } = setup({ connected: false });
  const J = '60111@s.whatsapp.net';
  const old = outbox.send(J, 'old', { lane: 'low' });
  for (let i = 0; i < 499; i++) outbox.send(J, 'x', { lane: 'low' });
  assert.equal(outbox.size(), 500);
  assert.deepEqual(await outbox.send(J, 'reply'), { ok: false, why: 'full' });
  assert.deepEqual(await outbox.send(J, 'more', { lane: 'low' }), { ok: false, why: 'full' });
  await timers.runFor(11 * 60_000);
  assert.deepEqual(await old, { ok: false, why: 'expired' });
  assert.equal(state.connected, false);
  outbox.stop();
});
