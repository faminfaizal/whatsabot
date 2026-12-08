'use strict';
// Fake setTimeout / clearTimeout on a fake clock (test/helpers/clock.js). Pass `setTimer` and `clearTimer` where code
// takes them; `runFor(ms)` moves the clock forward, firing due timers in order and letting their promises settle.

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

function fakeTimers(clock) {
  const pending = [];
  let seq = 0;
  return {
    setTimer(fn, ms) {
      const t = { fn, due: clock.now() + Math.max(0, ms), seq: ++seq };
      pending.push(t);
      return t;
    },
    clearTimer(t) {
      const i = pending.indexOf(t);
      if (i >= 0) pending.splice(i, 1);
    },
    async runFor(ms) {
      const end = clock.now() + ms;
      await settle();
      for (;;) {
        pending.sort((a, b) => a.due - b.due || a.seq - b.seq);
        const t = pending[0];
        if (!t || t.due > end) break;
        pending.shift();
        if (t.due > clock.now()) clock.set(t.due);
        t.fn();
        await settle();
      }
      clock.set(end);
    },
    count: () => pending.length,
  };
}

module.exports = { fakeTimers, settle };
