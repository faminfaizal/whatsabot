'use strict';
// T020 (research W7; constitution V v1.1.0): one msg_summary per non-zero kind at 00:00 UTC, then reset.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMsgCounter, KINDS } = require('../../lib/wa/msgCounter');
const { fakeClock } = require('../helpers/clock');
const { fakeTimers } = require('../helpers/fakeTimers');

test('the kinds are the seven in research W7, the three team ones in research T6 and the two of feature 004', () => {
  assert.deepEqual([...KINDS].sort(),
    ['active_user_other', 'group_ignored', 'inactive_user', 'lang_same', 'rate_limited_more', 'stranger', 'stranger_join',
      'team_cmd_help', 'team_cmd_same', 'team_cmd_unknown', 'unknown_command', 'unresolved']);
  assert.throws(() => createMsgCounter().count('something_else'), TypeError);
});

test('at 00:00 UTC each non-zero kind is written once with its count and start, then counting restarts', async () => {
  const clock = fakeClock(Date.UTC(2026, 11, 8, 22, 0, 0));
  const timers = fakeTimers(clock);
  const c = createMsgCounter({ now: clock.now, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  const written = [];
  c.start(async d => { written.push({ at: new Date(clock.now()).toISOString(), ...d }); });
  for (let i = 0; i < 3; i++) c.count('stranger');
  c.count('group_ignored');
  await timers.runFor(60 * 60_000);
  assert.deepEqual(written, [], 'nothing before midnight');
  await timers.runFor(60 * 60_000);
  assert.deepEqual(written, [
    { at: '2026-12-09T00:00:00.000Z', kind: 'stranger', count: 3, since: '2026-12-08T22:00:00.000Z' },
    { at: '2026-12-09T00:00:00.000Z', kind: 'group_ignored', count: 1, since: '2026-12-08T22:00:00.000Z' },
  ]);
  c.count('lang_same');
  await timers.runFor(24 * 60 * 60_000);
  assert.deepEqual(written.slice(2), [
    { at: '2026-12-10T00:00:00.000Z', kind: 'lang_same', count: 1, since: '2026-12-09T00:00:00.000Z' },
  ]);
  c.stop();
});

test('a stop flush writes what is left; a failed write is kept for the next flush', async () => {
  const clock = fakeClock(Date.UTC(2026, 11, 8, 10, 0, 0));
  const c = createMsgCounter({ now: clock.now });
  c.count('unresolved');
  c.count('stranger');
  let fail = true;
  const written = [];
  const write = async d => { if (fail && d.kind === 'unresolved') throw new Error('db down'); written.push([d.kind, d.count]); };
  await c.flush(write);
  assert.deepEqual(written, [['stranger', 1]]);
  fail = false;
  c.count('unresolved');
  await c.flush(write);
  assert.deepEqual(written, [['stranger', 1], ['unresolved', 2]]);
  await c.flush(write);
  assert.equal(written.length, 2, 'nothing to write when every count is zero');
});
