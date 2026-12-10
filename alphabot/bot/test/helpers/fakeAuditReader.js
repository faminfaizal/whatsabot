'use strict';
// An in-memory implementation of lib/monitor/auditQuery.js's interface (feature 005, T001), working over the fake audit's
// committed records (test/helpers/fakeEnv.js) and a name lookup. It applies the same filters, newest-first paging, the
// 101-row Activity read, the capped count, chunked reads under a fixed upper id, the newest audit_purged lookup and the
// "older than" count as the SQL does. Every row gets a real chain hash (lib/auditChain.js), and a test can edit a stored
// row after the fact with tamper(), so the check has something to find.
//
// Switches: slow(ms) and timeout() let a test reach the "too broad" path; down() makes the database unreachable;
// duringVerify(fn) runs after each page of a check is read and before it is checked, so a test can write a purge
// anchor mid-walk.

const { GENESIS, hashRow, boundaryFrom, ChainVerifier } = require('../../lib/auditChain');
const { TooBroadError, STAFF_EVENTS } = require('../../lib/monitor/auditQuery');

const MS_PAGE = 5000;
const MS_FIGURES = 10_000;
const HOUR = 3_600_000;

function createFakeAuditReader({ env, nameOf = () => null, sleep = async () => {} }) {
  const rows = [];                  // built chain rows, in id order
  const state = { delay: 0, timeout: false, down: false, duringVerify: null };

  // Extends the built rows to cover every committed record.
  function sync() {
    while (rows.length < env.records.length) {
      const rec = env.records[rows.length];
      const row = {
        id: rows.length + 1,
        ts: new Date(env.timeOf.get(rec) ?? 0),
        request_id: rec.request_id, actor_type: rec.actor_type, actor_id: rec.actor_id, event: rec.event,
        target: rec.target ?? null, client_ip: rec.client_ip ?? null, command: rec.command ?? null,
        params: rec.params ? JSON.stringify(rec.params) : null, upstream: rec.upstream ?? null,
        http_status: rec.http_status ?? null, latency_ms: rec.latency_ms ?? null, bytes: rec.bytes ?? null,
        result: rec.result, detail: rec.detail ? JSON.stringify(rec.detail) : null,
        prev_hash: rows.length ? rows[rows.length - 1].hash : GENESIS,
      };
      row.hash = hashRow(row);
      rows.push(row);
    }
    return rows;
  }

  // What a query costs: down, timed out, or slower than the statement's limit (as MAX_EXECUTION_TIME would end it).
  async function gate(limitMs) {
    if (state.down) throw Object.assign(new Error('database unreachable'), { code: 'ECONNREFUSED' });
    if (state.timeout || state.delay > limitMs) throw new TooBroadError();
    if (state.delay > 0) await sleep(state.delay);
  }

  const matches = (row, f, { staffOnly = false, before = null, after = null, upTo = null } = {}) => {
    if (staffOnly && !(STAFF_EVENTS.includes(row.event) && row.actor_type === 'user')) return false;
    if (f.actor && row.actor_id !== f.actor) return false;
    if (f.event && row.event !== f.event) return false;
    if (f.result && row.result !== f.result) return false;
    if (f.target && row.target !== f.target) return false;
    if (f.ref && row.request_id !== f.ref) return false;
    if (f.command && row.command !== f.command) return false;
    if (f.fromTs && row.ts < f.fromTs) return false;
    if (f.toTs && row.ts >= f.toTs) return false;
    const b = before !== null ? before : f.before;
    if (b && row.id >= Number(b)) return false;
    if (after !== null && row.id <= after) return false;
    if (upTo !== null && row.id > upTo) return false;
    return true;
  };

  const copy = r => ({ ...r });
  const staff = row => STAFF_EVENTS.includes(row.event) && row.actor_type === 'user';

  const reader = {
    PAGE_SIZE: 50, ACTIVITY_SIZE: 100, STAFF_EVENTS, TooBroadError,

    // ---- test switches ----
    slow(ms) { state.delay = ms; },
    timeout(on = true) { state.timeout = on; },
    down(on = true) { state.down = on; },
    duringVerify(fn) { state.duringVerify = fn; },
    // Edits a stored row after the fact, without touching its hash: the chain check must find it.
    tamper(id, fields) { sync(); Object.assign(rows[id - 1], fields); },
    rows: () => sync().map(copy),

    // ---- the interface of lib/monitor/auditQuery.js ----
    async page(_x, filters, { before = null, limit = 50 } = {}) {
      await gate(MS_PAGE);
      const hit = sync().filter(r => matches(r, filters, { before })).sort((a, b) => b.id - a.id);
      return { rows: hit.slice(0, limit).map(copy), more: hit.length > limit };
    },

    async activity(_x, filters) {
      await gate(MS_PAGE);
      const hit = sync().filter(r => matches(r, filters, { staffOnly: true })).sort((a, b) => b.id - a.id);
      return { rows: hit.slice(0, 100).map(copy), more: hit.length > 100 };
    },

    async record(_x, id) {
      await gate(MS_PAGE);
      const r = sync()[Number(id) - 1];
      return r ? copy(r) : null;
    },

    async count(_x, filters, cap) {
      await gate(MS_FIGURES);
      return Math.min(sync().filter(r => matches(r, filters)).length, cap);
    },

    async maxId(_x, filters) {
      await gate(MS_FIGURES);
      const hit = sync().filter(r => matches(r, filters));
      return hit.length ? hit[hit.length - 1].id : null;
    },

    async chunk(_x, filters, { after, upTo, limit = 1000 }) {
      await gate(MS_FIGURES);
      return sync().filter(r => matches(r, filters, { after, upTo })).slice(0, limit).map(copy);
    },

    async names(_x, userIds) {
      await gate(MS_PAGE);
      const out = new Map();
      for (const id of new Set(userIds.map(Number))) {
        const name = nameOf(id);
        if (name) out.set(id, name);
      }
      return out;
    },

    async latestPurge() {
      await gate(MS_PAGE);
      const hit = sync().filter(r => r.event === 'audit_purged');
      const r = hit[hit.length - 1];
      return r ? { id: r.id, ts: r.ts, detail: r.detail } : null;
    },

    async olderThanCount(_x, cutoff) {
      await gate(MS_FIGURES);
      return sync().filter(r => r.ts < cutoff).length;
    },

    async todayFigures(_x, start) {
      await gate(MS_FIGURES);
      const hit = sync().filter(r => r.ts >= start && staff(r));
      const key = new Map();
      for (const r of hit) {
        const k = `${r.event}|${r.upstream !== null}`;
        key.set(k, (key.get(k) || 0) + 1);
      }
      const counts = [...key].map(([k, n]) => { const [event, up] = k.split('|'); return { event, up: up === 'true', n }; });
      const per = new Map();
      for (const r of hit) if ((r.event === 'command_ok' || r.event === 'command_error') && r.command) per.set(r.command, (per.get(r.command) || 0) + 1);
      const top = [...per].map(([command, count]) => ({ command, count }))
        .sort((a, b) => b.count - a.count || (a.command < b.command ? -1 : 1)).slice(0, 5);
      return { counts, top };
    },

    async usersToday(_x, start, { limit = 50 } = {}) {
      await gate(MS_FIGURES);
      const per = new Map();
      for (const r of sync()) {
        if (r.ts < start || !staff(r) || !/^U-/.test(r.actor_id)) continue;
        const u = per.get(r.actor_id) || { ref: r.actor_id, total: 0, ok: 0, error: 0, refused: 0, rateLimited: 0, lastAt: r.ts };
        u.total += 1;
        if (r.event === 'command_ok') u.ok += 1;
        if (r.event === 'command_error') u.error += 1;
        if (r.event === 'command_denied' || r.event === 'auth_denied') u.refused += 1;
        if (r.event === 'rate_limited') u.rateLimited += 1;
        if (r.ts > u.lastAt) u.lastAt = r.ts;
        per.set(r.actor_id, u);
      }
      const all = [...per.values()].sort((a, b) => b.total - a.total || b.lastAt - a.lastAt);
      return { rows: all.slice(0, limit), more: all.length > limit };
    },

    async hourly(_x, start) {
      await gate(MS_FIGURES);
      const per = new Map();
      for (const r of sync()) {
        if (r.ts < start || !staff(r)) continue;
        const h = Math.floor((r.ts.getTime() - start.getTime()) / HOUR);
        per.set(h, (per.get(h) || 0) + 1);
      }
      return [...per].map(([h, n]) => ({ h, n }));
    },

    async ping() { await gate(MS_PAGE); return true; },

    async anchorId() {
      await gate(MS_PAGE);
      const hit = sync().filter(r => r.event === 'audit_purged');
      return hit.length ? hit[hit.length - 1].id : null;
    },

    async span() {
      await gate(MS_PAGE);
      const all = sync();
      return { from: all.length ? all[0].ts : null, to: all.length ? all[all.length - 1].ts : null };
    },

    // The page-wise walk of lib/audit.js verifyAll over the built rows.
    async verify(_x, { pageSize = 2000 } = {}) {
      await gate(MS_FIGURES);
      const all = sync();
      const v = new ChainVerifier({ boundaryPrevHash: boundaryFrom(all.filter(r => r.event === 'audit_purged')) });
      let last = 0;
      for (;;) {
        const page = sync().filter(r => r.id > last).slice(0, pageSize);
        if (state.duringVerify) await state.duringVerify();
        if (v.pushAll(page)) break;
        if (page.length < pageSize) break;
        last = page[page.length - 1].id;
      }
      return v.result();
    },
  };
  return reader;
}

module.exports = { createFakeAuditReader };
