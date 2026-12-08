'use strict';
// The four in-memory throttles (research W6; constitution IV). Each is a BoundedMap keyed by the sender key (the
// number, or the LID when there is no number). A restart sets them all to zero; a full map evicts its oldest entry.
// Either can only give a sender one extra reply, never extra access (fails closed).
//
//   strangerReply  one FR-016 stranger reply per 24 h                        cap 50,000
//   joinAttempts   3 replies per 24 h (from the first) to JOIN / DAFTAR / form  cap 50,000
//   userNotice     one fixed reply per 24 h to an active user (FR-034)       cap 10,000
//   deniedOnce     one auth_denied per unresolvable sender per 24 h (FR-010)  cap 50,000
//   teamHelp       3 STOP/START help, unknown-team and no-team replies per 24 h  cap 10,000 (feature 003, research T6)
//
// once*(key) returns true the first time in the window (and records it), false after. join(key) returns true for the
// first 3 attempts in the window.

const { BoundedMap } = require('../boundedMap');

const DAY_MS = 24 * 60 * 60_000;
const JOIN_LIMIT = 3;
const TEAM_HELP_LIMIT = 3;
const CAPS = Object.freeze({ strangerReply: 50_000, joinAttempts: 50_000, userNotice: 10_000, deniedOnce: 50_000, teamHelp: 10_000 });

function createThrottles({ now = Date.now, caps = CAPS } = {}) {
  const map = name => new BoundedMap({ max: caps[name], ttlMs: DAY_MS, now });
  const strangerReply = map('strangerReply');
  const joinAttempts = map('joinAttempts');
  const userNotice = map('userNotice');
  const deniedOnce = map('deniedOnce');
  const teamHelp = map('teamHelp');

  const once = m => key => {
    if (m.has(key)) return false;
    m.set(key, true);
    return true;
  };

  return {
    stranger: once(strangerReply),
    notice: once(userNotice),
    denied: once(deniedOnce),
    // The 24 h window starts at the first attempt; later attempts keep its expiry.
    join(key) {
      const entry = joinAttempts.get(key);
      if (!entry) {
        joinAttempts.set(key, { n: 1, first: now() });
        return true;
      }
      if (entry.n >= JOIN_LIMIT) return false;
      entry.n += 1;
      return true;
    },
    // Up to 3 team help replies per user in the 24 h from the first (a window like join's, separate from notice()).
    teamHelp(key) {
      const entry = teamHelp.get(key);
      if (!entry) {
        teamHelp.set(key, { n: 1 });
        return true;
      }
      if (entry.n >= TEAM_HELP_LIMIT) return false;
      entry.n += 1;
      return true;
    },
    sizes: () => ({ strangerReply: strangerReply.size, joinAttempts: joinAttempts.size,
      userNotice: userNotice.size, deniedOnce: deniedOnce.size, teamHelp: teamHelp.size }),
    sweep() { for (const m of [strangerReply, joinAttempts, userNotice, deniedOnce, teamHelp]) m.sweep(); },
  };
}

module.exports = { createThrottles, CAPS, JOIN_LIMIT, TEAM_HELP_LIMIT, DAY_MS };
