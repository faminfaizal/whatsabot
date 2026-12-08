'use strict';
// T019 (research W6; constitution IV): the throttles' rules, and that no number of distinct senders can push any map
// past its cap.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThrottles, CAPS } = require('../../lib/wa/throttles');
const { fakeClock } = require('../helpers/clock');

const HOUR = 60 * 60_000;

test('once per 24 h for the stranger reply, the user notice and auth_denied', () => {
  const clock = fakeClock();
  const t = createThrottles({ now: clock.now });
  for (const name of ['stranger', 'notice', 'denied']) {
    assert.equal(t[name]('60111'), true, name);
    assert.equal(t[name]('60111'), false, name);
    assert.equal(t[name]('60222'), true, `${name}: another sender`);
  }
  clock.advance(24 * HOUR);
  for (const name of ['stranger', 'notice', 'denied']) assert.equal(t[name]('60111'), true, `${name} after 24 h`);
});

test('JOIN: 3 per 24 h counted from the first attempt', () => {
  const clock = fakeClock();
  const t = createThrottles({ now: clock.now });
  assert.deepEqual([t.join('a'), t.join('a'), t.join('a'), t.join('a')], [true, true, true, false]);
  clock.advance(23 * HOUR);
  assert.equal(t.join('a'), false, 'later attempts do not extend or reset the window');
  clock.advance(HOUR);
  assert.equal(t.join('a'), true, 'a new window 24 h after the first attempt');
});

test('team help replies (feature 003): 3 per 24 h counted from the first, independent of the user notice', () => {
  const clock = fakeClock();
  const t = createThrottles({ now: clock.now });
  assert.equal(t.notice('a'), true);
  assert.deepEqual([t.teamHelp('a'), t.teamHelp('a'), t.teamHelp('a'), t.teamHelp('a')], [true, true, true, false]);
  clock.advance(23 * HOUR);
  assert.equal(t.teamHelp('a'), false, 'later attempts do not extend or reset the window');
  clock.advance(HOUR);
  assert.equal(t.teamHelp('a'), true, 'a new window 24 h after the first reply');
});

test('100,000 distinct senders never push any map past its cap', () => {
  const t = createThrottles();
  for (let i = 0; i < 100_000; i++) {
    const k = `60${i}`;
    t.stranger(k); t.join(k); t.notice(k); t.denied(k); t.teamHelp(k);
  }
  assert.deepEqual(t.sizes(), { ...CAPS });
});
