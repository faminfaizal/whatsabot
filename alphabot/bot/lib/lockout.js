'use strict';
// Sign-in lockout, in memory (FR-014, FR-017, FR-017a; research R9; data-model.md "Lockout").
// Two bounded maps, one keyed by client IP and one by lowercased username. Each entry keeps up to 5 failure
// times inside a 15 min window. The 5th failure locks the key for 15 min. While locked, attempts are refused
// before any password check and only counted. When a locked entry ends (window passes, sweep, or cap eviction),
// onEnded({ scope, refused }) is called once so the caller can write one admin_lockout_ended record.
// A restart empties both maps: counters start at zero (FR-014).

const { BoundedMap } = require('./boundedMap');

const MIN = 60_000;
const SCOPES = Object.freeze(['ip', 'username']);

// The username key: lowercased, at most 64 characters, so an invalid or unknown name is counted the same way.
const userKey = username => String(username === undefined || username === null ? '' : username).toLowerCase().slice(0, 64);

function createLockout({ now = Date.now, max = 10_000, windowMs = 15 * MIN, maxFailures = 5, sweepMs = 60_000,
  onEnded = () => {} } = {}) {
  const maps = {};
  for (const scope of SCOPES) {
    maps[scope] = new BoundedMap({
      max, ttlMs: windowMs, now, sweepMs,
      onEvict: (key, entry, reason) => {
        if (reason !== 'delete' && entry.locked) onEnded({ scope, refused: entry.refused });
      },
    });
  }
  const keyFor = (scope, ip, username) => (scope === 'ip' ? String(ip || 'unknown') : userKey(username));

  // True when the IP or the username is locked. Each locked entry counts the refused attempt.
  function check(ip, username) {
    let locked = false;
    for (const scope of SCOPES) {
      const e = maps[scope].get(keyFor(scope, ip, username));
      if (e && e.locked) { e.refused++; locked = true; }
    }
    return locked;
  }

  // Counts one failed sign-in against the IP and the username. Returns the scopes whose lockout this one started.
  function recordFailure(ip, username) {
    const t = now();
    const started = [];
    for (const scope of SCOPES) {
      const key = keyFor(scope, ip, username);
      const e = maps[scope].get(key) || { failures: [], locked: false, refused: 0 };
      if (e.locked) continue;
      e.failures = e.failures.filter(ts => t - ts < windowMs);
      e.failures.push(t);
      if (e.failures.length >= maxFailures) {
        e.failures = e.failures.slice(-maxFailures);
        e.locked = true;
        started.push(scope);
      }
      maps[scope].set(key, e);   // a locked entry lives 15 min from now; an unlocked one 15 min from its last failure
    }
    return started;
  }

  return {
    check, recordFailure, userKey,
    sweep() { for (const scope of SCOPES) maps[scope].sweep(); },
    start() { for (const scope of SCOPES) maps[scope].start(); },
    stop() { for (const scope of SCOPES) maps[scope].stop(); },
    sizes: () => ({ ip: maps.ip.size, username: maps.username.size }),
  };
}

module.exports = { createLockout, userKey };
