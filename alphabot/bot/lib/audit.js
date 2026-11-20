'use strict';
// Audit append (research R10; constitution V). Every record is added inside the caller's transaction, so an
// action and its audit record commit together or not at all (FR-025).
// Appends are serialised twice: an in-process mutex, and MySQL GET_LOCK('alphabot_audit') so other processes
// (the operator CLI, the purge procedure) wait too. Both are held until the caller's transaction ends:
// the next appender must see this row as the chain tail.

const { GENESIS, FIELDS, hashRow } = require('./auditChain');

const LOCK_NAME = 'alphabot_audit';
const ACTOR_TYPES = new Set(['user', 'approver', 'admin', 'system']);
const RESULTS = new Set(['ok', 'denied', 'error', 'rate_limited']);
const EVENT_RE = /^[a-z0-9_]{1,48}$/;
const COLUMNS = [...FIELDS, 'hash'];
const INSERT_SQL = `INSERT INTO alphabot_audit.audit_log (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`;

class AuditUnavailableError extends Error {}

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

function createAudit({ now = Date.now, lockTimeoutSec = 5 } = {}) {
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
    const base = buildRow(record);
    await lock(tx);
    const [tail] = await tx.execute('SELECT hash FROM alphabot_audit.audit_log ORDER BY id DESC LIMIT 1');
    const row = { ...base, ts: new Date(now()), prev_hash: tail.length ? tail[0].hash : GENESIS };
    row.hash = hashRow(row);
    const [res] = await tx.execute(INSERT_SQL, COLUMNS.map(c => row[c]));
    return { id: res.insertId, hash: row.hash };
  }

  return { append };
}

module.exports = { createAudit, AuditUnavailableError, LOCK_NAME, buildRow };
