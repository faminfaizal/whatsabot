'use strict';
// The audit retention period on the dashboard (feature 005; research M11; FR-024 to FR-025c). Reads the last purge from the
// audit and the scheduler's memory status; lets owners and admins change the period.
//
//   view()                       → data-model.md "Retention view"
//   preview(days)                → { ok: true, days, wouldRemove, nextPurgeAt } | { ok: false, why: 'invalid' }
//   set(actor, days, confirm)    → { ok: true } | { ok: false, why: 'invalid' }
//                                | { ok: false, why: 'confirm', wouldRemove, nextPurgeAt }   (shorter, not yet confirmed)
//
// Nothing is deleted on save: the daily purge reads the setting when it runs, so a shorter period takes effect at the next
// purge (FR-025b). The procedure's own 90-day floor stays (FR-025c).

const { MIN_DAYS, MAX_DAYS, DEFAULT_DAYS } = require('../purgeScheduler');
const { parseJson, iso } = require('./names');

const SETTING = 'audit_retention_days';
const DAY_MS = 24 * 60 * 60_000;
const STALE_MS = 48 * 60 * 60_000;

const validDays = v => typeof v === 'number' && Number.isInteger(v) && v >= MIN_DAYS && v <= MAX_DAYS;

function createRetentionService({ query, reader, store, scheduler, audit, transaction, now = Date.now, log }) {
  async function currentDays() {
    const raw = await store.getSetting(reader, SETTING);
    if (raw === null || raw === undefined) return DEFAULT_DAYS;
    const n = /^\d{1,5}$/.test(String(raw)) ? Number(raw) : NaN;
    return validDays(n) ? n : DEFAULT_DAYS;
  }

  const nextPurgeAt = () => {
    const at = scheduler.status().nextRunAt;
    return at ? new Date(at).toISOString() : null;
  };

  const wouldRemoveFor = days => query.olderThanCount(reader, new Date(now() - days * DAY_MS));

  async function view() {
    const [days, purge] = await Promise.all([currentDays(), query.latestPurge(reader)]);
    const status = scheduler.status();
    let lastPurge = null;
    if (purge) {
      const detail = parseJson(purge.detail) || {};
      const cutoff = typeof detail.cutoff === 'string' ? Date.parse(detail.cutoff) : NaN;
      lastPurge = { at: iso(purge.ts), deleted: Number(detail.deleted) || 0,
        daysUsed: Number.isNaN(cutoff) ? null : Math.round((new Date(purge.ts).getTime() - cutoff) / DAY_MS) };
    }
    let pending = null;
    if (lastPurge && lastPurge.daysUsed !== null) {
      if (days < lastPurge.daysUsed) pending = { days, at: nextPurgeAt() };
    } else if (!lastPurge) {
      if (await wouldRemoveFor(days) > 0) pending = { days, at: nextPurgeAt() };   // no purge yet: the first one would remove records
    }
    const old = lastPurge && now() - new Date(lastPurge.at).getTime() > STALE_MS;
    return {
      days, lastPurge,
      lastFailedAt: status.lastFailedAt ? new Date(status.lastFailedAt).toISOString() : null,
      nextPurgeAt: nextPurgeAt(), pending,
      stale: Boolean(old || status.lastFailedAt),
    };
  }

  async function preview(days) {
    if (!validDays(days)) return { ok: false, why: 'invalid' };
    return { ok: true, days, wouldRemove: await wouldRemoveFor(days), nextPurgeAt: nextPurgeAt() };
  }

  async function set(actor, days, confirm) {
    if (!validDays(days)) return { ok: false, why: 'invalid' };
    const from = await currentDays();
    if (days < from && confirm !== true) {
      // The double confirmation is enforced here, on the server, not only on the page (FR-025a).
      return { ok: false, why: 'confirm', wouldRemove: await wouldRemoveFor(days), nextPurgeAt: nextPurgeAt() };
    }
    await transaction(async tx => {
      await store.setSetting(tx, SETTING, String(days), new Date(now()));
      await audit.append(tx, { request_id: actor.ref, actor_type: 'admin', actor_id: actor.username, event: 'setting_changed',
        target: SETTING, result: 'ok', detail: { from, to: days } });
    });
    log.info(`audit retention changed: ${from} to ${days} days`, actor.ref);
    return { ok: true };
  }

  return { view, preview, set };
}

module.exports = { createRetentionService, SETTING };
