'use strict';
// The Overview (feature 005; research M8; FR-017 to FR-023). WhatsApp state, database health, upstream health and today's
// figures, all from the durable audit, so a restart changes nothing. The figures are computed at most once every 30 s and
// shared by every viewer (one cache entry). "Today" is the Malaysia day (UTC+8, no daylight saving).
//
//   get() → data-model.md "Overview", plus `limits`: the command limits and today's team sends against their cap (null when
//   not given or unreadable). `limits.read(reader, dayStart)` is supplied by monitor/index.js.

const { dayStart } = require('../gateway/ratelimit');

const TTL_MS = 30_000;
const PING_LIMIT_MS = 2000;
const HOUR_MS = 3_600_000;

function createOverviewService({ query, reader, wa, health, limits = null, now = Date.now, log, ttlMs = TTL_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let cache = null;      // { at, value }
  let building = null;

  // The figures of data-model.md "Overview": today and hourly.
  async function compute() {
    const nowMs = now();
    const hourStart = Math.floor(nowMs / HOUR_MS) * HOUR_MS - 23 * HOUR_MS;
    const [figures, perHour, limitInfo] = await Promise.all([query.todayFigures(reader, new Date(dayStart(nowMs))), query.hourly(reader, new Date(hourStart)),
      limits ? Promise.resolve().then(() => limits.read(reader, new Date(dayStart(nowMs)))).catch(() => null) : null]);

    const total = figures.counts.reduce((n, c) => n + c.n, 0);
    const of = (event, up = null) => figures.counts.filter(c => c.event === event && (up === null || c.up === up)).reduce((n, c) => n + c.n, 0);
    const ran = of('command_ok', true) + of('command_error');
    const refused = of('command_denied') + of('auth_denied');
    const today = {
      total,
      byResult: { ok: of('command_ok'), error: of('command_error'), denied: refused, rate_limited: of('rate_limited') },
      refused,
      rateLimited: of('rate_limited'),
      errorRate: ran ? of('command_error') / ran : null,
      top: figures.top,
    };
    const buckets = new Map(perHour.map(r => [r.h, r.n]));
    const hourly = Array.from({ length: 24 }, (_, i) => ({ hourStart: new Date(hourStart + i * HOUR_MS).toISOString(), count: buckets.get(i) || 0 }));
    return { today, hourly, limits: limitInfo || null, generatedAt: new Date(nowMs).toISOString() };
  }

  function figures() {
    if (cache && now() - cache.at < ttlMs) return Promise.resolve(cache.value);
    if (!building) {
      building = compute().then(value => { cache = { at: now(), value }; return value; }).finally(() => { building = null; });
    }
    return building;
  }

  // A SELECT 1 timed by the app: healthy when it answers within 2 s.
  async function database() {
    const started = now();
    let timer;
    try {
      await Promise.race([query.ping(reader), new Promise((_, reject) => { timer = setTimer(() => reject(new Error('slow')), PING_LIMIT_MS); })]);
      const ms = now() - started;
      return { healthy: ms < PING_LIMIT_MS, ms };
    } catch {
      return { healthy: false, ms: null };
    } finally {
      if (timer) clearTimer(timer);
    }
  }

  async function get() {
    const db = await database();
    let upstreams = [];
    try { upstreams = await health.refresh(); } catch { log.warn('upstream list unavailable'); }
    let data = { today: null, hourly: null, limits: null, generatedAt: null };
    if (db.healthy) {
      try { data = await figures(); } catch (err) { log.error(`overview figures failed (${(err && (err.code || err.name)) || 'unknown'})`); }
    }
    return { wa: wa.status(), db, upstreams, today: data.today, hourly: data.hourly, limits: data.limits, generatedAt: data.generatedAt };
  }

  return { get };
}

module.exports = { createOverviewService, TTL_MS };
