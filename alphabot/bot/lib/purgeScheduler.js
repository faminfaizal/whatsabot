'use strict';
// The daily audit purge (FR-030 to FR-032; research R10). The first run comes 5 min after start, then every 24 h.
// Each run reads the stored retention (audit_retention_days, default 365) and calls the purge procedure, which
// writes one audit_purged anchor even when nothing was old enough. A stored value outside 90 to 3650 days, or one
// that isn't a whole number, is refused: that run does nothing and says so. A failed run is logged (code only) and
// the next one is tried at the usual time. Timers are unref'd so they never keep the process alive.
// Feature 002 adds `jobs`: [{ name, run }] run after the audit purge in every run (registration and revoked-user
// retention, lib/retention.js). Each is independent: a failure is logged by code and the others still run.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const MIN_DAYS = 90;
const MAX_DAYS = 3650;
const DEFAULT_DAYS = 365;

function createPurgeScheduler({ store, reader, purge, log, firstMs = 5 * MIN, everyMs = DAY,
  timers = { setTimeout, clearTimeout }, jobs = [], now = Date.now } = {}) {
  // Feature 005 (research M11): status() is memory only; the durable part, the last purge, is read from the audit.
  const status = { nextRunAt: null, lastRunAt: null, lastFailedAt: null };
  let handle = null;
  let running = false;
  let stopped = true;

  // Returns the validated number of days, or null when the stored value is refused.
  async function retentionDays() {
    const raw = await store.getSetting(reader, 'audit_retention_days');
    if (raw === null || raw === undefined) return DEFAULT_DAYS;
    const days = /^\d{1,5}$/.test(String(raw)) ? Number(raw) : NaN;
    return Number.isInteger(days) && days >= MIN_DAYS && days <= MAX_DAYS ? days : null;
  }

  async function runJobs() {
    for (const job of jobs) {
      try {
        const n = await job.run();
        if (n) log.info(`${job.name}: ${n} removed`);
      } catch (err) {
        log.error(`${job.name} failed (${(err && (err.code || err.name)) || 'unknown'})`);
      }
    }
  }

  // One run. Never throws; returns { ran, deleted? }.
  async function runOnce() {
    if (running) return { ran: false };   // a slow run must not overlap the next trigger
    running = true;
    try {
      return await auditPurge();
    } finally {
      await runJobs();
      running = false;
    }
  }

  async function auditPurge() {
    try {
      const days = await retentionDays();
      if (days === null) {
        log.error(`audit purge skipped: audit_retention_days must be a whole number from ${MIN_DAYS} to ${MAX_DAYS}`);
        status.lastFailedAt = now();
        return { ran: false };
      }
      const deleted = await purge(reader, days);
      log.info(`audit purge done: ${deleted} records removed (retention ${days} days)`);
      status.lastRunAt = now();
      status.lastFailedAt = null;
      return { ran: true, deleted };
    } catch (err) {
      log.error(`audit purge failed (${(err && (err.code || err.name)) || 'unknown'})`);
      status.lastFailedAt = now();
      return { ran: false };
    }
  }

  function schedule(ms) {
    status.nextRunAt = now() + ms;
    handle = timers.setTimeout(async () => {
      handle = null;
      await runOnce();
      if (!stopped) schedule(everyMs);
    }, ms);
    if (handle && typeof handle.unref === 'function') handle.unref();
  }

  return {
    runOnce,
    start() { if (!stopped) return; stopped = false; schedule(firstMs); },
    stop() { stopped = true; if (handle) timers.clearTimeout(handle); handle = null; status.nextRunAt = null; },
    status: () => ({ ...status }),
  };
}

module.exports = { createPurgeScheduler, MIN_DAYS, MAX_DAYS, DEFAULT_DAYS };
