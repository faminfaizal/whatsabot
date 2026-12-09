'use strict';
// Daily message summary (research W7; constitution V v1.1.0). Messages that change nothing are counted here by kind
// instead of each writing an audit record. At 00:00 UTC, and on a graceful stop, flush() hands one
// { kind, count, since } per non-zero kind to `write` (the caller appends a system msg_summary record), then resets.
// A crash loses the counts since the last flush, as the amendment accepts. Bounded by construction: one integer per kind.
//
//   const c = createMsgCounter({ now });
//   c.count('stranger');
//   c.start(write);           // flushes at every 00:00 UTC
//   await c.flush(write);     // e.g. on SIGTERM

// Feature 003 adds the three team_cmd_* kinds (research T6): a repeated STOP/START, and help or unknown-team replies
// beyond their own daily limit.
const KINDS = Object.freeze(['stranger', 'stranger_join', 'inactive_user', 'active_user_other', 'unresolved',
  'group_ignored', 'lang_same', 'team_cmd_same', 'team_cmd_help', 'team_cmd_unknown',
  // Feature 004: a message that starts like a command but matches none, and further requests while rate limited.
  'unknown_command', 'rate_limited_more']);
const DAY_MS = 24 * 60 * 60_000;

function createMsgCounter({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = null } = {}) {
  let counts = Object.fromEntries(KINDS.map(k => [k, 0]));
  let since = now();
  let timer = null;
  let flushing = Promise.resolve();

  function count(kind) {
    if (!Object.prototype.hasOwnProperty.call(counts, kind)) throw new TypeError('msgCounter: unknown kind');
    counts[kind] += 1;
  }

  // Serialised, so the midnight flush and a stop flush never write the same counts twice. A kind whose write fails
  // is added back, to go out with the next flush.
  function flush(write) {
    flushing = flushing.then(async () => {
      const taken = counts;
      const from = new Date(since).toISOString();
      counts = Object.fromEntries(KINDS.map(k => [k, 0]));
      since = now();
      for (const kind of KINDS) {
        if (!taken[kind]) continue;
        try {
          await write({ kind, count: taken[kind], since: from });
        } catch {
          counts[kind] += taken[kind];
          if (log) log.warn(`message summary for ${kind} not written; kept for the next flush`);
        }
      }
    });
    return flushing;
  }

  const msToMidnight = () => DAY_MS - (now() % DAY_MS);

  function start(write) {
    if (timer) return;
    const tick = () => {
      timer = setTimer(async () => {
        await flush(write);
        tick();
      }, msToMidnight() || DAY_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
    };
    tick();
  }

  function stop() {
    if (timer) clearTimer(timer);
    timer = null;
  }

  return { count, flush, start, stop, peek: () => ({ ...counts }) };
}

module.exports = { createMsgCounter, KINDS };
