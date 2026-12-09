'use strict';
// Activity, audit search and the integrity check (feature 005; research M1, M3, M4, M5, M7). Reads only: nothing here
// changes or removes an audit record. The one write is the audit_verified record that ends a check.
//
//   activity(filters)            → { items: [Activity entry ×≤100], more }
//   search(filters)              → { items: [Record ×≤50], next }      (filters.before is the keyset cursor)
//   record(id)                   → Record | null
//   events()                     → the event names
//   startVerify(admin, ref)      → { ok: true, startedAt } | { ok: false, why: 'busy' }
//   verifyStatus()               → data-model.md "Integrity check result"
//   idle()                       → resolves when no check is running (tests)

const { EVENTS } = require('../audit');
const { nameLookup, upstreamNames, parseJson, iso } = require('./names');

const VERIFY_PAGE = 2000;

function createAuditService({ query, reader, view, audit, transaction, now = Date.now, log, pageSize = VERIFY_PAGE }) {
  let job = { state: 'idle' };
  let running = null;

  // An Activity entry (data-model.md "Activity entry"): a staff request with the user's name where FR-003 allows it.
  function toActivity(row, nameOf, upstreams) {
    const detail = parseJson(row.detail);
    return {
      id: row.id,
      time: iso(row.ts),
      ref: row.request_id,
      user: row.actor_id,
      userName: nameOf(row.actor_id),
      event: row.event,
      command: row.command,
      values: parseJson(row.params),
      upstream: row.upstream,
      upstreamName: row.upstream === null ? null : upstreams.get(String(row.upstream)) || null,
      result: row.result,
      reason: detail ? detail.why || detail.scope || null : null,
      ms: row.latency_ms !== null && row.latency_ms !== undefined ? row.latency_ms : (detail && typeof detail.ms === 'number' ? detail.ms : null),
    };
  }

  // A Record (data-model.md "Audit record view"): every column, plus the names of U- refs and the upstream's name.
  function toRecord(row, nameOf, upstreams) {
    const detail = parseJson(row.detail);
    const params = parseJson(row.params);
    return {
      id: row.id, ts: iso(row.ts), request_id: row.request_id, actor_type: row.actor_type, actor_id: row.actor_id,
      event: row.event, target: row.target, client_ip: row.client_ip, command: row.command,
      params: params === null ? row.params : params, upstream: row.upstream, http_status: row.http_status,
      latency_ms: row.latency_ms, bytes: row.bytes, result: row.result, detail: detail === null ? row.detail : detail,
      prev_hash: row.prev_hash, hash: row.hash,
      actorName: nameOf(row.actor_id),
      targetName: nameOf(row.target),
      upstreamName: row.upstream === null ? null : upstreams.get(String(row.upstream)) || null,
    };
  }

  async function activity(filters) {
    const { rows, more } = await query.activity(reader, filters);
    const [nameOf, upstreams] = await Promise.all([nameLookup(query, reader, rows), upstreamNames(view, log)]);
    return { items: rows.map(r => toActivity(r, nameOf, upstreams)), more };
  }

  async function search(filters) {
    const { rows, more } = await query.page(reader, filters);
    const [nameOf, upstreams] = await Promise.all([nameLookup(query, reader, rows), upstreamNames(view, log)]);
    return { items: rows.map(r => toRecord(r, nameOf, upstreams)), next: more && rows.length ? rows[rows.length - 1].id : null };
  }

  async function record(id) {
    const row = await query.record(reader, id);
    if (!row) return null;
    const [nameOf, upstreams] = await Promise.all([nameLookup(query, reader, [row]), upstreamNames(view, log)]);
    return toRecord(row, nameOf, upstreams);
  }

  const events = () => Object.keys(EVENTS).sort();

  // ---- the integrity check (research M7) ----

  async function writeResult(admin, ref, status, extra) {
    const ok = status === 'intact';
    const detail = { status, ...extra };
    if (status === 'unavailable') detail.why = 'unavailable';
    try {
      await transaction(tx => audit.append(tx, { request_id: ref, actor_type: 'admin', actor_id: admin.username,
        event: 'audit_verified', target: null, result: ok ? 'ok' : 'error', detail }));
    } catch (err) {
      log.error(`audit check result not recorded (${(err && (err.code || err.name)) || 'unknown'})`, ref);
    }
  }

  async function walk(admin, ref) {
    let status;
    let extra = {};
    const result = { state: 'done', startedAt: job.startedAt, startedBy: job.startedBy };
    try {
      const anchorBefore = await query.anchorId(reader);
      const outcome = await query.verify(reader, { pageSize });
      const span = await query.span(reader);
      const anchorAfter = await query.anchorId(reader);
      if (outcome.status === 'broken' && anchorAfter !== anchorBefore) {
        // A purge ran during the walk: the log changed under it. Never reported as broken because of the purge (SC-005).
        status = 'changed';
      } else if (outcome.status === 'broken') {
        status = 'broken';
        extra = { first_bad_id: outcome.firstBadId, reason: outcome.reason };
        result.firstBadId = outcome.firstBadId;
        result.reason = outcome.reason;
      } else {
        status = 'intact';
        extra = { rows: outcome.rows };
        result.rows = outcome.rows;
        result.from = iso(span.from);
        result.to = iso(span.to);
      }
    } catch (err) {
      status = 'unavailable';
      log.error(`audit check failed (${(err && (err.code || err.name)) || 'unknown'})`, ref);
    }
    result.status = status;
    result.finishedAt = new Date(now()).toISOString();
    await writeResult(admin, ref, status, extra);
    job = result;
    log.info(`audit check finished: ${status}${status === 'intact' ? ` (${result.rows} records)` : ''}`, ref);
  }

  function startVerify(admin, ref) {
    if (running) return { ok: false, why: 'busy' };
    const startedAt = new Date(now()).toISOString();
    job = { state: 'running', startedAt, startedBy: admin.username };
    running = walk(admin, ref).catch(() => { job = { state: 'done', status: 'unavailable', startedAt, startedBy: admin.username }; })
      .finally(() => { running = null; });
    return { ok: true, startedAt };
  }

  const verifyStatus = () => ({ ...job });
  const idle = () => (running ? running.then(() => {}) : Promise.resolve());

  return { activity, search, record, events, startVerify, verifyStatus, idle, _shape: { toActivity, toRecord } };
}

module.exports = { createAuditService, VERIFY_PAGE };
