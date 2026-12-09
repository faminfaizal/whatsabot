'use strict';
// Per-user limits (feature 004, research G7; FR-021; constitution IV and V).
//
// A command with its own limit is counted only against its own per-user counter (limit: the lower of the command's and
// the role's, if the role sets one). Every other command, MENU included, counts against the user-wide counter (limit: the
// role's if set, else the default). Two windows each: a minute in memory (a counter in a window that starts with its
// first request; restarts from zero), and a day counted from the audit log (so a restart changes nothing), the day
// starting at 00:00 Malaysia time (UTC+8).
//
//   const limiter = createRateLimiter({ store, reader, now });
//   await limiter.check({ user, command, snapshot })
//       → { ok: true } | { ok: false, scope: 'minute' | 'day' | 'command_minute' | 'command_day', waitS, notify }
//   `notify` is true once per user and scope until the window ends: reply and record then; afterwards only count.

const { BoundedMap } = require('../boundedMap');

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MYT_MS = 8 * 60 * 60_000;
const CAPS = Object.freeze({ user: 5000, command: 10_000, notice: 5000 });

const dayStart = now => Math.floor((now + MYT_MS) / DAY_MS) * DAY_MS - MYT_MS;

function createRateLimiter({ store, reader, now = Date.now, caps = CAPS }) {
  const userWindow = new BoundedMap({ max: caps.user, ttlMs: 2 * MINUTE_MS, now });
  const commandWindow = new BoundedMap({ max: caps.command, ttlMs: 2 * MINUTE_MS, now });
  const notices = new BoundedMap({ max: caps.notice, ttlMs: DAY_MS, now });

  // The open minute window of a key ({ start, n }), or a new empty one. One small object per key, whatever the limit.
  const current = (map, key) => {
    const w = map.get(key);
    return w && now() - w.start < MINUTE_MS ? w : { start: now(), n: 0 };
  };

  function stop(userId, scope, until) {
    const waitMs = Math.max(1000, until - now());
    const key = `${userId}:${scope}`;
    const notify = !notices.has(key);
    if (notify) notices.set(key, true, { ttlMs: waitMs });
    return { ok: false, scope, waitS: Math.ceil(waitMs / 1000), notify };
  }

  const lower = (a, b) => (a === null || a === undefined ? b : b === null || b === undefined ? a : Math.min(a, b));

  // command: the matched command (with keywords), or null for MENU.
  async function check({ user, command = null, snapshot }) {
    const role = snapshot.roleLimits.get(user.roleId) || { ratePerMin: null, ratePerDay: null };
    const own = Boolean(command) && (command.ratePerMin !== null || command.ratePerDay !== null);
    const perMin = own ? lower(command.ratePerMin, role.ratePerMin) : (role.ratePerMin ?? snapshot.settings.ratePerMin);
    const perDay = own ? lower(command.ratePerDay, role.ratePerDay) : (role.ratePerDay ?? snapshot.settings.ratePerDay);
    // A command with one override keeps the user-wide value for the other window.
    const minLimit = perMin ?? role.ratePerMin ?? snapshot.settings.ratePerMin;
    const dayLimit = perDay ?? role.ratePerDay ?? snapshot.settings.ratePerDay;
    const scope = name => (own ? `command_${name}` : name);

    const map = own ? commandWindow : userWindow;
    const key = own ? `${user.id}:${command.id}` : String(user.id);
    const window = current(map, key);
    if (window.n >= minLimit) return stop(user.id, scope('minute'), window.start + MINUTE_MS);

    const since = new Date(dayStart(now()));
    const query = own
      ? { actorId: `U-${user.id}`, since, command: command.primary }
      : { actorId: `U-${user.id}`, since, exclude: snapshot.limitedKeywords };
    const used = await store.countCommandEvents(reader, query);
    if (used >= dayLimit) return stop(user.id, scope('day'), dayStart(now()) + DAY_MS);

    map.set(key, { start: window.start, n: window.n + 1 });
    return { ok: true };
  }

  return {
    check,
    sizes: () => ({ user: userWindow.size, command: commandWindow.size, notice: notices.size }),
    sweep() { userWindow.sweep(); commandWindow.sweep(); notices.sweep(); },
  };
}

module.exports = { createRateLimiter, dayStart, CAPS };
