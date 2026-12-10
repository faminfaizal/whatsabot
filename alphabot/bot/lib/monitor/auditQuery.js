'use strict';
// The only SQL of feature 005 (specs/005-monitoring-retention/research.md M2, M3, M5 to M8, M11). Reads of
// `alphabot_audit.audit_log` and one read of `alphabot.users` (id and name only). Prepared statements only (`execute`),
// fully qualified table names. Every function takes `x`, anything with execute(sql, params): the pool. The read-only
// pool connection holds no lock (a plain SELECT under InnoDB's consistent read). test/helpers/fakeAuditReader.js
// implements the same interface in memory.
//
// Every SELECT carries a MAX_EXECUTION_TIME hint. A query that runs out of time (MySQL error 3024) is thrown as an
// error with code 'too_broad', which the routes answer with "This search is too broad" (FR-029).
// LIMIT values and `IN (?, ?, …)` lists are built from checked integers, never from user text.

const { verifyAll } = require('../audit');

const STAFF_EVENTS = Object.freeze(['command_ok', 'command_error', 'command_denied', 'rate_limited', 'auth_denied']);
const COLUMNS = 'id, ts, request_id, actor_type, actor_id, event, target, client_ip, command, params, upstream, '
  + 'http_status, latency_ms, bytes, result, detail, prev_hash, hash';
const TABLE = 'alphabot_audit.audit_log';
const PAGE_SIZE = 50;
const ACTIVITY_SIZE = 100;
const USERS_SIZE = 50;     // the Overview's "People today" table
const NAME_CHUNK = 500;
const ER_QUERY_TIMEOUT = 3024;

const MS_PAGE = 5000;      // a page, an id lookup
const MS_FIGURES = 10_000; // Overview figures, counts, export chunks, the retention preview

class TooBroadError extends Error {
  constructor() { super('query ran out of time'); this.code = 'too_broad'; }
}

const hint = ms => `/*+ MAX_EXECUTION_TIME(${ms}) */`;
const holes = n => Array.from({ length: n }, () => '?').join(', ');
const toId = v => (v === null || v === undefined ? null : Number(v));

async function run(x, sql, params = []) {
  try {
    const [rows] = await x.execute(sql, params);
    return rows;
  } catch (err) {
    if (err && (err.errno === ER_QUERY_TIMEOUT || err.code === 'ER_QUERY_TIMEOUT')) throw new TooBroadError();
    throw err;
  }
}

// The two ends of a period as record ids (research M2): ts and id rise together because appends are serialised, so
// "the first record at or after the start" and "the first record at or after the end" bound the period exactly.
// Returns { empty: true } when nothing is at or after the start.
async function idRange(x, fromTs, toTs) {
  let lo = null;
  let hi = null;
  if (fromTs) {
    const rows = await run(x, `SELECT ${hint(MS_PAGE)} MIN(id) AS id FROM ${TABLE} WHERE ts >= ?`, [fromTs]);
    lo = toId(rows[0] && rows[0].id);
    if (lo === null) return { empty: true, lo: null, hi: null };
  }
  if (toTs) {
    const rows = await run(x, `SELECT ${hint(MS_PAGE)} MIN(id) AS id FROM ${TABLE} WHERE ts >= ?`, [toTs]);
    hi = toId(rows[0] && rows[0].id);   // null: nothing at or after the end, so the period is open-ended
  }
  return { empty: false, lo, hi };
}

// WHERE conditions for a filters object (lib/monitor/filters.js). staffOnly adds the staff events of research M1.
async function where(x, filters, { staffOnly = false, before = null, after = null, upTo = null } = {}) {
  const conds = [];
  const params = [];
  if (staffOnly) {
    conds.push(`event IN (${holes(STAFF_EVENTS.length)})`, "actor_type = 'user'");
    params.push(...STAFF_EVENTS);
  }
  if (filters.actor) { conds.push('actor_id = ?'); params.push(filters.actor); }
  if (filters.event) { conds.push('event = ?'); params.push(filters.event); }
  if (filters.result) { conds.push('result = ?'); params.push(filters.result); }
  if (filters.target) { conds.push('target = ?'); params.push(filters.target); }
  if (filters.ref) { conds.push('request_id = ?'); params.push(filters.ref); }
  if (filters.command) { conds.push('command = ?'); params.push(filters.command); }
  if (filters.fromTs || filters.toTs) {
    const range = await idRange(x, filters.fromTs, filters.toTs);
    if (range.empty) return { empty: true, sql: '', params: [] };
    if (range.lo !== null) { conds.push('id >= ?'); params.push(range.lo); }
    if (range.hi !== null) { conds.push('id < ?'); params.push(range.hi); }
  }
  const beforeId = before !== null ? before : filters.before;
  if (beforeId) { conds.push('id < ?'); params.push(beforeId); }
  if (after !== null) { conds.push('id > ?'); params.push(after); }
  if (upTo !== null) { conds.push('id <= ?'); params.push(upTo); }
  return { empty: false, sql: conds.length ? ` WHERE ${conds.join(' AND ')}` : '', params };
}

const checkedLimit = n => {
  if (!Number.isSafeInteger(n) || n < 1 || n > 100_001) throw new TypeError('auditQuery: bad limit');
  return n;
};

const toRow = r => (r ? { ...r, id: Number(r.id) } : null);

const auditQuery = {
  PAGE_SIZE, ACTIVITY_SIZE, USERS_SIZE, STAFF_EVENTS, TooBroadError,

  idRange,

  // One page of any audit records, newest first. Reads one extra row to tell whether another page follows.
  async page(x, filters, { before = null, limit = PAGE_SIZE } = {}) {
    const size = checkedLimit(limit);
    const w = await where(x, filters, { before });
    if (w.empty) return { rows: [], more: false };
    const rows = await run(x, `SELECT ${hint(MS_PAGE)} ${COLUMNS} FROM ${TABLE}${w.sql} ORDER BY id DESC LIMIT ${size + 1}`, w.params);
    return { rows: rows.slice(0, size).map(toRow), more: rows.length > size };
  },

  // The newest staff requests, 100 and a flag for "more exist" (101 are read).
  async activity(x, filters) {
    const w = await where(x, filters, { staffOnly: true });
    if (w.empty) return { rows: [], more: false };
    const rows = await run(x, `SELECT ${hint(MS_PAGE)} ${COLUMNS} FROM ${TABLE}${w.sql} ORDER BY id DESC LIMIT ${ACTIVITY_SIZE + 1}`, w.params);
    return { rows: rows.slice(0, ACTIVITY_SIZE).map(toRow), more: rows.length > ACTIVITY_SIZE };
  },

  async record(x, id) {
    const rows = await run(x, `SELECT ${hint(MS_PAGE)} ${COLUMNS} FROM ${TABLE} WHERE id = ?`, [id]);
    return toRow(rows[0]);
  },

  // How many records match, stopping at `cap` (a capped subquery, so a huge match never counts them all).
  async count(x, filters, cap) {
    const size = checkedLimit(cap);
    const w = await where(x, filters);
    if (w.empty) return 0;
    const rows = await run(x, `SELECT ${hint(MS_FIGURES)} COUNT(*) AS n FROM (SELECT id FROM ${TABLE}${w.sql} LIMIT ${size}) AS capped`, w.params);
    return Number(rows[0].n);
  },

  // The newest matching id, which an export fixes as its upper bound so the file is one moment's view.
  async maxId(x, filters) {
    const w = await where(x, filters);
    if (w.empty) return null;
    const rows = await run(x, `SELECT ${hint(MS_FIGURES)} MAX(id) AS id FROM ${TABLE}${w.sql}`, w.params);
    return toId(rows[0] && rows[0].id);
  },

  // The next export chunk, oldest first: ids after `after` up to and including `upTo`.
  async chunk(x, filters, { after, upTo, limit = 1000 }) {
    const size = checkedLimit(limit);
    const w = await where(x, filters, { after, upTo });
    if (w.empty) return [];
    const rows = await run(x, `SELECT ${hint(MS_FIGURES)} ${COLUMNS} FROM ${TABLE}${w.sql} ORDER BY id ASC LIMIT ${size}`, w.params);
    return rows.map(toRow);
  },

  // id -> name for active (not purged) users. Only `id` and `name` are read: never phone, staff ID or department.
  async names(x, userIds) {
    const ids = [...new Set(userIds.map(Number).filter(n => Number.isSafeInteger(n) && n > 0))];
    const out = new Map();
    for (let i = 0; i < ids.length; i += NAME_CHUNK) {
      const part = ids.slice(i, i + NAME_CHUNK);
      const rows = await run(x, `SELECT ${hint(MS_PAGE)} id, name FROM alphabot.users WHERE id IN (${holes(part.length)}) AND purged_at IS NULL AND name IS NOT NULL`, part);
      for (const r of rows) out.set(Number(r.id), r.name);
    }
    return out;
  },

  // The newest audit_purged anchor (time, detail, id), or null.
  async latestPurge(x) {
    const rows = await run(x, `SELECT ${hint(MS_PAGE)} id, ts, detail FROM ${TABLE} WHERE event = 'audit_purged' ORDER BY ts DESC, id DESC LIMIT 1`);
    return rows[0] ? { id: Number(rows[0].id), ts: rows[0].ts, detail: rows[0].detail } : null;
  },

  async olderThanCount(x, cutoff) {
    const rows = await run(x, `SELECT ${hint(MS_FIGURES)} COUNT(*) AS n FROM ${TABLE} WHERE ts < ?`, [cutoff]);
    return Number(rows[0].n);
  },

  // Today's staff requests by event, split by whether an upstream was called (MENU has none), and the five most used
  // commands (research M1, M8). `start` is the UTC start of today in Malaysia time.
  async todayFigures(x, start) {
    const marks = holes(STAFF_EVENTS.length);
    const counts = await run(x, `SELECT ${hint(MS_FIGURES)} event, (upstream IS NOT NULL) AS up, COUNT(*) AS n FROM ${TABLE}
      WHERE ts >= ? AND event IN (${marks}) AND actor_type = 'user' GROUP BY event, up`, [start, ...STAFF_EVENTS]);
    const top = await run(x, `SELECT ${hint(MS_FIGURES)} command, COUNT(*) AS n FROM ${TABLE}
      WHERE ts >= ? AND event IN ('command_ok', 'command_error') AND actor_type = 'user' AND command IS NOT NULL
      GROUP BY command ORDER BY n DESC, command LIMIT 5`, [start]);
    return {
      counts: counts.map(r => ({ event: r.event, up: Number(r.up) === 1, n: Number(r.n) })),
      top: top.map(r => ({ command: r.command, count: Number(r.n) })),
    };
  },

  // Today's staff requests per known user (actor `U-<id>`; an unresolved sender `-` is left out), busiest first, at most
  // `limit` users plus one more read to tell whether others exist. `start` as for todayFigures.
  async usersToday(x, start, { limit = USERS_SIZE } = {}) {
    const size = checkedLimit(limit);
    const rows = await run(x, `SELECT ${hint(MS_FIGURES)} actor_id, COUNT(*) AS n,
      SUM(event = 'command_ok') AS ok, SUM(event = 'command_error') AS err,
      SUM(event IN ('command_denied', 'auth_denied')) AS refused, SUM(event = 'rate_limited') AS limited, MAX(ts) AS last_ts
      FROM ${TABLE} WHERE ts >= ? AND event IN (${holes(STAFF_EVENTS.length)}) AND actor_type = 'user' AND actor_id LIKE 'U-%'
      GROUP BY actor_id ORDER BY n DESC, last_ts DESC LIMIT ${size + 1}`, [start, ...STAFF_EVENTS]);
    return {
      rows: rows.slice(0, size).map(r => ({ ref: r.actor_id, total: Number(r.n), ok: Number(r.ok), error: Number(r.err),
        refused: Number(r.refused), rateLimited: Number(r.limited), lastAt: r.last_ts })),
      more: rows.length > size,
    };
  },

  // Staff requests per hour from `start` (the top of an hour, UTC), bucketed by TIMESTAMPDIFF so the session time zone
  // can't shift the buckets (research M8). Returns [{ h, n }].
  async hourly(x, start) {
    const rows = await run(x, `SELECT ${hint(MS_FIGURES)} TIMESTAMPDIFF(HOUR, ?, ts) AS h, COUNT(*) AS n FROM ${TABLE}
      WHERE ts >= ? AND event IN (${holes(STAFF_EVENTS.length)}) AND actor_type = 'user' GROUP BY h`, [start, start, ...STAFF_EVENTS]);
    return rows.map(r => ({ h: Number(r.h), n: Number(r.n) }));
  },

  // Database health: how long a trivial query takes (throws when the database can't be reached).
  async ping(x) {
    await run(x, `SELECT ${hint(MS_PAGE)} 1 AS ok`);
    return true;
  },

  // The integrity check (research M7): the existing page-wise walk, and the two reads around it.
  verify(x, { pageSize = 2000 } = {}) { return verifyAll(x, { pageSize }); },

  async anchorId(x) {
    const rows = await run(x, `SELECT ${hint(MS_PAGE)} id FROM ${TABLE} WHERE event = 'audit_purged' ORDER BY id DESC LIMIT 1`);
    return rows[0] ? Number(rows[0].id) : null;
  },

  async span(x) {
    const rows = await run(x, `SELECT ${hint(MS_PAGE)} MIN(ts) AS first_ts, MAX(ts) AS last_ts FROM ${TABLE}`);
    return { from: (rows[0] && rows[0].first_ts) || null, to: (rows[0] && rows[0].last_ts) || null };
  },
};

module.exports = { auditQuery, TooBroadError, STAFF_EVENTS };
