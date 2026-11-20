'use strict';
// Injectable fake clock for tests: pass `clock.now` wherever code takes a `now` function.

function fakeClock(start = Date.UTC(2026, 10, 20, 8, 0, 0)) {
  let t = start;
  return {
    now: () => t,
    advance(ms) { t += ms; return t; },
    set(ms) { t = ms; return t; },
  };
}

module.exports = { fakeClock };
