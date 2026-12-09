'use strict';
// CSV export of the audit (feature 005; research M6; FR-014 to FR-016). One export at a time. The export is counted first
// (a capped count, over 50,000 is refused and never cut short), recorded in the audit BEFORE the first byte (if it can't
// be recorded, no file), then streamed in chunks of 1,000 under a fixed upper id, oldest first, so the file is one
// moment's view. A failure after the first byte makes the caller destroy the response: the browser's download fails and
// saves nothing.
//
//   prepare(admin, filters, ref) → { ok: true, rows, stream(write), abort() }   (abort: the caller won't stream after all)
//                                | { ok: false, status: 409 | 422 | 503, error }
//   stream(write): `write(text)` returns a promise (backpressure); resolves when the whole file was written.

const { filtersForAudit } = require('./filters');
const { nameLookup, upstreamNames, iso } = require('./names');
const csv = require('./csv');

const MAX_ROWS = 50_000;
const CHUNK = 1000;
const FLAG_TTL_MS = 10 * 60_000;   // a flag a crashed path left behind frees itself (constitution IV)

const MESSAGES = Object.freeze({
  busy: 'An export is already running.',
  too_many: 'Too many records to export. Narrow the filters.',
  too_broad: 'This search is too broad. Add a filter or a shorter period.',
  unavailable: 'Couldn\'t export. Try again.',
});

function createExportService({ query, reader, view, audit, transaction, now = Date.now, log }) {
  let activeSince = 0;   // 0: none running

  const active = () => activeSince !== 0 && now() - activeSince < FLAG_TTL_MS;
  const release = () => { activeSince = 0; };

  async function record(admin, ref, result, detail) {
    await transaction(tx => audit.append(tx, { request_id: ref, actor_type: 'admin', actor_id: admin.username,
      event: 'audit_exported', target: null, result, detail }));
  }

  // The outcome of a refusal is recorded too (every action is audited); a failure to record it only gets logged.
  async function refuse(admin, ref, status, why, result, detail, error) {
    try { await record(admin, ref, result, { ...detail, why }); } catch (err) {
      log.error(`export refusal not recorded (${(err && (err.code || err.name)) || 'unknown'})`, ref);
    }
    return { ok: false, status, error };
  }

  async function prepare(admin, filters, ref) {
    const shown = filtersForAudit(filters);
    if (active()) return refuse(admin, ref, 409, 'busy', 'denied', shown, MESSAGES.busy);
    activeSince = now();
    let handedOver = false;
    try {
      let count;
      let upTo;
      try {
        count = await query.count(reader, filters, MAX_ROWS + 1);
        if (count > MAX_ROWS) return await refuse(admin, ref, 422, 'too_many', 'denied', { ...shown, rows: count }, MESSAGES.too_many);
        upTo = await query.maxId(reader, filters);
      } catch (err) {
        log.error(`export could not read (${(err && (err.code || err.name)) || 'unknown'})`, ref);
        return await refuse(admin, ref, err && err.code === 'too_broad' ? 422 : 503, 'unavailable', 'error', shown,
          err && err.code === 'too_broad' ? MESSAGES.too_broad : MESSAGES.unavailable);
      }
      try {
        await record(admin, ref, 'ok', { ...shown, rows: count });   // before the first byte (FR-015)
      } catch (err) {
        log.error(`export not recorded (${(err && (err.code || err.name)) || 'unknown'})`, ref);
        return { ok: false, status: 503, error: MESSAGES.unavailable };   // nothing could be recorded, so nothing is sent
      }
      handedOver = true;
      return { ok: true, rows: count, stream: write => stream(filters, upTo, write, ref), abort: release };
    } finally {
      if (!handedOver) release();
    }
  }

  async function stream(filters, upTo, write, ref) {
    try {
      await write(csv.BOM + csv.header());
      const upstreams = await upstreamNames(view, log);
      let after = 0;
      while (upTo !== null) {
        const rows = await query.chunk(reader, filters, { after, upTo, limit: CHUNK });
        if (!rows.length) break;
        const nameOf = await nameLookup(query, reader, rows);
        await write(rows.map(r => csv.row([r.id, iso(r.ts), r.request_id, r.actor_type, r.actor_id, nameOf(r.actor_id), r.event,
          r.target, nameOf(r.target), r.command, r.params, r.upstream, r.upstream === null ? null : upstreams.get(String(r.upstream)) || null,
          r.http_status, r.latency_ms, r.bytes, r.result, r.detail, r.client_ip, r.prev_hash, r.hash])).join(''));
        after = rows[rows.length - 1].id;
        if (rows.length < CHUNK) break;
      }
    } catch (err) {
      log.error(`export stopped (${(err && (err.code || err.name)) || 'unknown'})`, ref);
      throw err;
    } finally {
      release();
    }
  }

  return { prepare, running: active, MAX_ROWS };
}

module.exports = { createExportService, MAX_ROWS, CHUNK, MESSAGES };
