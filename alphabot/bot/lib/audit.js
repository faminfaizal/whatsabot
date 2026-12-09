'use strict';
// Audit append (research R10; constitution V). Every record is added inside the caller's transaction, so an
// action and its audit record commit together or not at all (FR-025).
// Appends are serialised twice: an in-process mutex, and MySQL GET_LOCK('alphabot_audit') so other processes
// (the operator CLI, the purge procedure) wait too. Both are held until the caller's transaction ends:
// the next appender must see this row as the chain tail.

const { GENESIS, FIELDS, hashRow, boundaryFrom, ChainVerifier } = require('./auditChain');

const LOCK_NAME = 'alphabot_audit';
const ACTOR_TYPES = new Set(['user', 'approver', 'admin', 'system']);
const RESULTS = new Set(['ok', 'denied', 'error', 'rate_limited']);
const EVENT_RE = /^[a-z0-9_]{1,48}$/;
const COLUMNS = [...FIELDS, 'hash'];
const INSERT_SQL = `INSERT INTO alphabot_audit.audit_log (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`;

class AuditUnavailableError extends Error {}

// The events features write (feature 001 data-model.md "Events written by this feature"; FR-024; feature 002 below). For each: the allowed
// actor types and results, whether it may name a target, and the only detail keys it may carry. Later features add
// their events here. An unknown event, actor type, result or target is a programming error and is refused.
// `why` (feature 002, research W9 and W11): the values `detail.why` may take; it is kept only on a `denied` record,
// or on the results `whyOn` lists (feature 003: a team delivery that failed carries its reason too).
const rule = (actors, results, target, detail = [], why = null, whyOn = ['denied']) =>
  Object.freeze({ actors: Object.freeze(actors), results: Object.freeze(results), target, detail: Object.freeze(detail),
    why: why && Object.freeze(why), whyOn: Object.freeze(whyOn) });
const OWNER_ACTION = rule(['admin'], ['ok', 'denied'], true);
// Feature 002: a dashboard write refused to an auditor records the route's event as denied, why not_allowed (T021).
const NOT_ALLOWED = ['not_allowed'];
const USER_ACTION = rule(['admin'], ['ok', 'denied'], true, [], NOT_ALLOWED);
const SYSTEM_COUNT = rule(['system'], ['ok'], false, ['count']);
const EVENTS = Object.freeze({
  owner_bootstrapped: rule(['system'], ['ok'], true),
  admin_login: rule(['admin'], ['ok'], false, ['replaced_session']),
  admin_login_failed: rule(['admin'], ['denied', 'error'], false, ['reason']),
  admin_lockout: rule(['admin'], ['rate_limited'], false, ['scope']),
  admin_lockout_ended: rule(['system'], ['rate_limited'], false, ['scope', 'refused']),
  password_changed: rule(['admin'], ['ok'], true, ['first_sign_in']),
  password_reset: rule(['admin', 'system'], ['ok', 'denied'], true, ['via']),
  '2fa_enrolled': rule(['admin'], ['ok'], true),
  '2fa_reset': rule(['admin', 'system'], ['ok', 'denied'], true, ['via']),
  admin_added: rule(['admin'], ['ok', 'denied'], true, ['role']),
  admin_role_changed: rule(['admin'], ['ok', 'denied'], true, ['from', 'to']),
  admin_disabled: OWNER_ACTION,
  admin_enabled: OWNER_ACTION,
  admin_session_revoked: OWNER_ACTION,
  admin_logout: rule(['admin'], ['ok'], false),
  audit_purged: rule(['system'], ['ok'], false, ['deleted', 'cutoff', 'boundary_prev_hash']),

  // Feature 002 (specs/002-whatsapp-registration/data-model.md "Audit events added by this feature").
  join_requested: rule(['user'], ['ok'], true, ['lang']),
  user_approved: rule(['approver', 'admin'], ['ok', 'denied', 'error'], true, ['via', 'role', 'user'],
    ['not_found', 'role_refused', 'already_decided', 'not_allowed']),
  user_rejected: rule(['approver', 'admin'], ['ok', 'denied', 'error'], true, ['via'],
    ['not_found', 'already_decided', 'not_allowed']),
  registration_expired: rule(['system'], ['ok'], true),
  user_suspended: USER_ACTION,
  user_reactivated: USER_ACTION,
  user_revoked: USER_ACTION,
  user_expiry_changed: rule(['admin'], ['ok', 'denied'], true, ['from', 'to'], NOT_ALLOWED),
  role_changed: rule(['admin'], ['ok', 'denied'], true, ['change', 'from', 'to', 'commands', 'upstream'], NOT_ALLOWED),
  user_lang_changed: rule(['user'], ['ok'], true, ['from', 'to']),
  wa_link_started: rule(['admin'], ['ok', 'denied'], true, [], NOT_ALLOWED),
  wa_linked: rule(['admin', 'system'], ['ok'], true),
  wa_unlinked: rule(['admin', 'system'], ['ok', 'denied'], true, ['reason'], NOT_ALLOWED),
  setting_changed: rule(['admin', 'system'], ['ok', 'denied'], true, ['from', 'to', 'approvers_cleared'], NOT_ALLOWED),
  auth_denied: rule(['user', 'approver'], ['denied'], true, [], ['unresolved', 'not_approver']),
  msg_summary: rule(['system'], ['ok'], false, ['kind', 'count', 'since']),
  registrations_purged: SYSTEM_COUNT,
  users_purged: SYSTEM_COUNT,
  outcomes_dropped: SYSTEM_COUNT,

  // Feature 003 (specs/003-teams-messaging/data-model.md "Audit events added by this feature"). Targets are T-, U- and
  // TS- ids; no team name, message text or personal detail goes in any of them.
  team_changed: rule(['admin'], ['ok', 'denied'], true, ['change', 'members'], NOT_ALLOWED),
  user_teams_changed: rule(['admin'], ['ok', 'denied'], true, ['added', 'removed'], NOT_ALLOWED),
  team_message_sent: rule(['admin'], ['ok', 'denied'], true, ['teams', 'recipients', 'skipped'],
    ['not_allowed', 'too_long', 'too_many', 'daily_limit', 'no_recipients']),
  team_message_cancelled: rule(['admin'], ['ok', 'denied'], true, ['sent', 'waiting'], ['not_allowed', 'not_running']),
  team_message_ended: rule(['system'], ['ok'], true, ['status', 'sent', 'failed', 'skipped']),
  team_message_delivered: rule(['system'], ['ok', 'error', 'denied'], true, ['send'],
    ['send_failed', 'interrupted', 'expired', 'no_access', 'opted_out'], ['denied', 'error']),
  team_opt_changed: rule(['user'], ['ok'], true, ['change']),
  team_sends_purged: SYSTEM_COUNT,

  // Feature 004 (specs/004-command-gateway/data-model.md "Audit events added by this feature"). A staff command is one
  // record (command_ok, command_error or command_denied) with the request ref Q-; no reply text, upstream body or personal
  // detail is ever placed in one. `why` on command_error and command_test_run's failures says what went wrong.
  command_ok: rule(['user'], ['ok'], true, ['bytes', 'ms', 'status', 'sha256', 'cached']),
  command_error: rule(['user'], ['error'], true, ['ms', 'status'],
    ['timeout', 'upstream', 'too_large', 'bad_data', 'attachment', 'audit'], ['error']),
  command_denied: rule(['user'], ['denied'], true, [],
    ['not_allowed', 'disabled', 'upstream_off', 'usage', 'bad_value', 'unknown_value', 'blocked_path', 'device_busy', 'busy']),
  rate_limited: rule(['user'], ['rate_limited'], false, ['scope']),
  command_changed: rule(['admin', 'system'], ['ok', 'denied'], true, ['change', 'from', 'to', 'added', 'removed', 'count'],
    ['not_allowed', 'blocked_path', 'taken', 'invalid', 'iface_off']),
  upstream_changed: rule(['admin'], ['ok', 'denied'], true, ['change', 'from', 'to'], ['not_allowed', 'invalid', 'forbidden_port']),
  upstream_spec_read: rule(['admin'], ['ok', 'error', 'denied'], true, ['endpoints', 'hidden'], NOT_ALLOWED),
  command_test_run: rule(['admin'], ['ok', 'error', 'denied'], true, ['bytes', 'ms', 'status', 'sha256'],
    ['not_allowed', 'usage', 'bad_value', 'unknown_value', 'blocked_path', 'device_busy', 'busy', 'timeout', 'upstream', 'too_large', 'bad_data'], ['denied', 'error']),

  // Feature 005 (specs/005-monitoring-retention/data-model.md "Audit events added by this feature"). No name, phone, staff ID,
  // file content or free-text filter goes in any of them: audit_exported keeps only filters in their safe forms (research M6).
  audit_exported: rule(['admin'], ['ok', 'denied', 'error'], false,
    ['rows', 'from', 'to', 'actor', 'event', 'result', 'target', 'ref'], ['too_many', 'busy', 'unavailable'], ['denied', 'error']),
  audit_verified: rule(['admin'], ['ok', 'error'], false, ['rows', 'status', 'first_bad_id', 'reason'], ['unavailable'], ['error']),
  upstream_health_changed: rule(['system'], ['ok'], true, ['from', 'to']),
  health_checks: rule(['system'], ['ok'], true, ['count', 'failed', 'since']),   // constitution v1.3.0: one per upstream per day
});

const isPrimitive = v => v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

// Applies the event's rules. A detail key that isn't allowed (or whose value isn't a plain string, number, boolean
// or null) is dropped and reported through onDrop(event, key); the value is never passed on. Tests assert that
// nothing was dropped, so production and tests keep the same records.
function applyPolicy(rec, onDrop = () => {}) {
  const r = Object.prototype.hasOwnProperty.call(EVENTS, rec.event) ? EVENTS[rec.event] : null;
  if (!r) throw new TypeError('audit: unknown event');
  if (!r.actors.includes(rec.actor_type)) throw new TypeError(`audit: actor_type not allowed for ${rec.event}`);
  if (!r.results.includes(rec.result)) throw new TypeError(`audit: result not allowed for ${rec.event}`);
  if (!r.target && rec.target !== null && rec.target !== undefined) throw new TypeError(`audit: ${rec.event} has no target`);
  if (rec.detail === null || rec.detail === undefined) return rec;
  if (typeof rec.detail !== 'object' || Array.isArray(rec.detail)) throw new TypeError('audit: detail must be an object');
  const detail = {};
  for (const [key, value] of Object.entries(rec.detail)) {
    const allowed = key === 'why'
      ? Boolean(r.why) && r.whyOn.includes(rec.result) && r.why.includes(value)
      : r.detail.includes(key) && isPrimitive(value);
    if (allowed) detail[key] = value;
    else onDrop(rec.event, key);
  }
  return { ...rec, detail: Object.keys(detail).length ? detail : null };
}

const safeKey = key => (/^[a-z0-9_]{1,40}$/.test(key) ? key : '(unprintable key)');

function createMutex() {
  let tail = Promise.resolve();
  return {
    acquire() {
      let release;
      const held = new Promise(resolve => { release = resolve; });
      const ready = tail.then(() => release);
      tail = tail.then(() => held);
      return ready;
    },
  };
}

function str(value, name, max, { nullable = false } = {}) {
  if (value === null || value === undefined) {
    if (nullable) return null;
    throw new TypeError(`audit: ${name} is required`);
  }
  if (typeof value !== 'string' || value.length === 0 || value.length > max) throw new TypeError(`audit: ${name} must be 1 to ${max} characters`);
  return value;
}

function uint(value, name, max) {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new TypeError(`audit: ${name} must be an integer from 0 to ${max}`);
  return value;
}

function json(value, name, max) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`audit: ${name} must be an object`);
  const s = JSON.stringify(value);
  if (s.length > max) throw new TypeError(`audit: ${name} is too long`);
  return s;
}

// Validates a record and returns the row without ts, prev_hash and hash.
function buildRow(rec) {
  if (!ACTOR_TYPES.has(rec.actor_type)) throw new TypeError('audit: unknown actor_type');
  if (!RESULTS.has(rec.result)) throw new TypeError('audit: unknown result');
  if (typeof rec.event !== 'string' || !EVENT_RE.test(rec.event)) throw new TypeError('audit: invalid event name');
  return {
    request_id: str(rec.request_id, 'request_id', 16),
    actor_type: rec.actor_type,
    actor_id: str(rec.actor_id, 'actor_id', 64),
    event: rec.event,
    target: str(rec.target, 'target', 64, { nullable: true }),
    client_ip: str(rec.client_ip, 'client_ip', 45, { nullable: true }),
    command: str(rec.command, 'command', 64, { nullable: true }),
    params: json(rec.params, 'params', 65_535),
    upstream: str(rec.upstream, 'upstream', 32, { nullable: true }),
    http_status: uint(rec.http_status, 'http_status', 65_535),
    latency_ms: uint(rec.latency_ms, 'latency_ms', 4_294_967_295),
    bytes: uint(rec.bytes, 'bytes', 4_294_967_295),
    result: rec.result,
    detail: json(rec.detail, 'detail', 1024),
  };
}

function createAudit({ now = Date.now, lockTimeoutSec = 5, log = null } = {}) {
  const onDrop = (event, key) => { if (log) log.warn(`audit: dropped detail key ${safeKey(key)} on ${event}`); };

  const mutex = createMutex();

  async function lock(tx) {
    if (tx.state.auditLocked) return;
    const release = await mutex.acquire();
    let gotLock = false;
    tx.afterEnd(async () => {
      try {
        if (gotLock) await tx.execute('SELECT RELEASE_LOCK(?) AS released', [LOCK_NAME]);
      } finally {
        release();
      }
    });
    const [[row]] = await tx.execute('SELECT GET_LOCK(?, ?) AS got', [LOCK_NAME, lockTimeoutSec]);
    if (!row || Number(row.got) !== 1) throw new AuditUnavailableError('audit lock not acquired');
    gotLock = true;
    tx.state.auditLocked = true;
  }

  async function append(tx, record) {
    const base = buildRow(applyPolicy(record, onDrop));
    await lock(tx);
    const [tail] = await tx.execute('SELECT hash FROM alphabot_audit.audit_log ORDER BY id DESC LIMIT 1');
    const row = { ...base, ts: new Date(now()), prev_hash: tail.length ? tail[0].hash : GENESIS };
    row.hash = hashRow(row);
    const [res] = await tx.execute(INSERT_SQL, COLUMNS.map(c => row[c]));
    return { id: res.insertId, hash: row.hash };
  }

  return { append };
}

// Walks the whole chain in id order, a page at a time, so a long log never has to fit in memory (FR-036).
// conn is anything with execute(): a pool or a connection. Returns auditChain's result.
const PAGE_SIZE = 5000;
const SELECT_PAGE = `SELECT id, ${COLUMNS.join(', ')} FROM alphabot_audit.audit_log WHERE id > ? ORDER BY id LIMIT `;
async function verifyAll(conn, { pageSize = PAGE_SIZE } = {}) {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new TypeError('verifyAll: pageSize must be a positive integer');
  const [anchor] = await conn.execute(
    'SELECT event, detail FROM alphabot_audit.audit_log WHERE event = ? ORDER BY id DESC LIMIT 1', ['audit_purged']);
  const v = new ChainVerifier({ boundaryPrevHash: boundaryFrom(anchor) });
  let last = 0;
  for (;;) {
    const [rows] = await conn.execute(SELECT_PAGE + pageSize, [last]);   // pageSize is a checked integer, not input
    if (v.pushAll(rows)) break;
    if (rows.length < pageSize) break;
    last = rows[rows.length - 1].id;
  }
  return v.result();
}

// Calls the retention procedure (migration 003; FR-031). The procedure refuses fewer than 90 days, deletes only
// rows older than that, and always writes one audit_purged anchor. Returns the number of rows deleted.
async function purge(conn, days) {
  if (!Number.isInteger(days) || days < 90) throw new TypeError('purge: days must be an integer of at least 90');
  const [result] = await conn.execute('CALL alphabot_audit.purge_older_than(?)', [days]);
  const rows = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;   // [[{ deleted }], header] or [{ deleted }]
  const deleted = Array.isArray(rows) && rows[0] ? Number(rows[0].deleted) : NaN;
  if (!Number.isSafeInteger(deleted)) throw new Error('purge: the procedure returned no count');
  return deleted;
}

module.exports = { createAudit, AuditUnavailableError, LOCK_NAME, buildRow, applyPolicy, verifyAll, purge, EVENTS };
