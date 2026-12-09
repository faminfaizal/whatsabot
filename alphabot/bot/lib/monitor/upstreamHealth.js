'use strict';
// Upstream health checks (feature 005; research M10; FR-021 to FR-021c; constitution v1.3.0). Driven only by Overview
// requests: refresh() starts a check, without waiting, for each enabled upstream whose last check began 60 s ago or more.
// With nobody on the Overview nothing calls it, so there are no checks.
//
// A check is one GET of `<stored base URL>/openapi.json` through the executor (GET only, no redirect, 1 MB cap, 5 s), and
// only when a call slot is free at once (executor.trySlot): a staff command is never delayed. Healthy = status 200 and a
// JSON body with an `openapi` field; anything else is not reachable.
//
// Audit: each change of state (including the first result after a start) writes one `upstream_health_changed` record. Checks
// that change nothing are counted in memory per upstream and written once a day as one `health_checks` record per upstream
// (flush). If a state change can't be recorded, the shown state stays as it was, so the next check records it.
//
// State is in memory and bounded (constitution IV): at most 50 upstreams, dropped when the upstream is removed.

const MAX_UPSTREAMS = 50;
const DAY_MS = 24 * 60 * 60_000;
const DUE_MS = 60_000;
const TIMEOUT_MS = 5000;
const MAX_BYTES = 1_048_576;

function createUpstreamHealth({ view, executor, audit, transaction, newRef, now = Date.now, log, setTimer = setTimeout,
  clearTimer = clearTimeout, dueMs = DUE_MS, timeoutMs = TIMEOUT_MS }) {
  const states = new Map();   // upstream id -> { state, checkedAt, ms, checking, startedAt }
  const counts = new Map();   // upstream id -> { count, failed, since }
  const inflight = new Set();
  let timer = null;

  const entry = id => {
    let s = states.get(id);
    if (!s) {
      if (states.size >= MAX_UPSTREAMS) return null;
      s = { state: 'unknown', checkedAt: null, ms: null, checking: false, startedAt: 0 };
      states.set(id, s);
    }
    return s;
  };

  const tally = id => {
    let c = counts.get(id);
    if (!c) {
      if (counts.size >= MAX_UPSTREAMS) return null;
      c = { count: 0, failed: 0, since: new Date(now()).toISOString() };
      counts.set(id, c);
    }
    return c;
  };

  async function recordChange(id, from, to) {
    await transaction(tx => audit.append(tx, { request_id: newRef('W'), actor_type: 'system', actor_id: 'system',
      event: 'upstream_health_changed', target: `UP-${id}`, result: 'ok', detail: { from, to } }));
  }

  function judge(out) {
    if (!out.ok) return 'unreachable';
    const r = out.value;
    if (!r || !r.ok || r.status !== 200) return 'unreachable';
    try {
      const doc = JSON.parse(r.text);
      return doc && typeof doc === 'object' && typeof doc.openapi === 'string' ? 'healthy' : 'unreachable';
    } catch { return 'unreachable'; }
  }

  async function check(upstream, s) {
    try {
      const started = now();
      const out = await executor.trySlot(() => executor.get(`${upstream.baseUrl}/openapi.json`, { timeoutMs, maxBytes: MAX_BYTES }));
      if (!out.ok) { s.startedAt = 0; return; }   // no free slot: this round is skipped, the old state stays, and it isn't counted
      const next = judge(out);
      const c = tally(upstream.id);
      if (c) { c.count += 1; if (next !== 'healthy') c.failed += 1; }
      s.checkedAt = now();
      s.ms = out.value && typeof out.value.ms === 'number' ? out.value.ms : now() - started;
      if (next !== s.state) {
        try {
          await recordChange(upstream.id, s.state, next);
          log.info(`upstream health changed: UP-${upstream.id} ${s.state} to ${next}`);
          s.state = next;
        } catch (err) {
          log.error(`upstream health change not recorded (${(err && (err.code || err.name)) || 'unknown'})`);
        }
      }
    } catch (err) {
      s.startedAt = 0;
      log.error(`upstream check failed (${(err && (err.code || err.name)) || 'unknown'})`);
    } finally {
      s.checking = false;
      inflight.delete(upstream.id);
    }
  }

  // Starts the checks that are due and returns the current states of every upstream. Never waits for a check.
  async function refresh() {
    const snap = await view.snapshot();
    const upstreams = [...snap.upstreams.values()];
    const known = new Set(upstreams.map(u => u.id));
    for (const id of [...states.keys()]) if (!known.has(id)) states.delete(id);
    for (const id of [...counts.keys()]) if (!known.has(id)) counts.delete(id);
    for (const u of upstreams) {
      if (!u.enabled) continue;
      const s = entry(u.id);
      if (!s || s.checking || inflight.has(u.id)) continue;
      if (s.startedAt && now() - s.startedAt < dueMs) continue;
      s.checking = true;
      s.startedAt = now();
      inflight.add(u.id);
      check(u, s);   // not awaited
    }
    return upstreams.map(u => {
      const s = states.get(u.id);
      return { id: u.id, name: u.name, state: u.enabled ? (s ? s.state : 'unknown') : 'off', checking: Boolean(u.enabled && s && s.checking),
        checkedAt: s && s.checkedAt ? new Date(s.checkedAt).toISOString() : null, ms: s ? s.ms : null };
    });
  }

  // Hands one { upstreamId, count, failed, since } per upstream with checks to `write`, then resets. A failed write keeps
  // the counts for the next flush.
  async function flush(write) {
    const taken = [...counts];
    counts.clear();
    for (const [id, c] of taken) {
      if (!c.count) continue;
      try {
        await write({ upstreamId: id, count: c.count, failed: c.failed, since: c.since });
      } catch {
        const again = tally(id);
        if (again) { again.count += c.count; again.failed += c.failed; again.since = c.since; }
        log.warn('health check summary not written; kept for the next flush');
      }
    }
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

  // The daily record for one upstream (written by flush's caller).
  const writeSummary = ({ upstreamId, count, failed, since }) => transaction(tx => audit.append(tx, { request_id: newRef('W'),
    actor_type: 'system', actor_id: 'system', event: 'health_checks', target: `UP-${upstreamId}`, result: 'ok',
    detail: { count, failed, since } }));

  return { refresh, flush, start, stop, writeSummary, sizes: () => ({ states: states.size, counts: counts.size, inflight: inflight.size }),
    idle: async () => { while (inflight.size) await new Promise(r => setImmediate(r)); } };
}

module.exports = { createUpstreamHealth, MAX_UPSTREAMS, DUE_MS };
