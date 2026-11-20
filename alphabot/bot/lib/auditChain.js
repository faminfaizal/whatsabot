'use strict';
// Audit hash chain, canonical form v1 (research R10; data-model.md audit_log).
// canonical = for each field in FIELDS order: "<UTF-8 byte length>:<value>", or "-1:" for NULL, concatenated.
// ts is written as YYYY-MM-DDTHH:MM:SS.mmmZ; integers as plain decimal digits.
// hash = hex SHA-256 of the canonical string. The same encoding is built in SQL by the purge procedure
// (migrations/003_purge.sql), so the two must stay identical.

const crypto = require('node:crypto');

const FIELDS = Object.freeze(['ts', 'request_id', 'actor_type', 'actor_id', 'event', 'target', 'client_ip',
  'command', 'params', 'upstream', 'http_status', 'latency_ms', 'bytes', 'result', 'detail', 'prev_hash']);
const GENESIS = '0'.repeat(64);

function fieldString(name, v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) throw new Error(`auditChain: invalid date in ${name}`);
    return v.toISOString();
  }
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`auditChain: ${name} must be a non-negative integer`);
    return String(v);
  }
  if (typeof v === 'string') return v;
  throw new Error(`auditChain: unsupported value type in ${name}`);
}

function canonical(row) {
  let out = '';
  for (const name of FIELDS) {
    const s = fieldString(name, row[name]);
    out += s === null ? '-1:' : `${Buffer.byteLength(s, 'utf8')}:${s}`;
  }
  return out;
}

function hashRow(row) {
  return crypto.createHash('sha256').update(canonical(row), 'utf8').digest('hex');
}

// The boundary that a purged log's first row may point to: from the most recent audit_purged anchor.
function boundaryFrom(rows) {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].event !== 'audit_purged') continue;
    try {
      const b = JSON.parse(rows[i].detail).boundary_prev_hash;
      return typeof b === 'string' ? b : null;
    } catch { return null; }
  }
  return null;
}

// Incremental verifier, so a long log can be checked in pages (audit.verifyAll).
class ChainVerifier {
  constructor({ boundaryPrevHash = null } = {}) {
    this.boundary = boundaryPrevHash;
    this.prev = undefined;   // hash of the previous row; undefined before the first row
    this.count = 0;
    this.failure = null;
  }

  push(row) {
    if (this.failure) return this.failure;
    let ok;
    try { ok = hashRow(row) === row.hash; } catch { ok = false; }
    if (!ok) return (this.failure = { status: 'broken', firstBadId: row.id, reason: 'hash' });
    const linked = this.prev === undefined
      ? row.prev_hash === GENESIS || (this.boundary !== null && row.prev_hash === this.boundary)
      : row.prev_hash === this.prev;
    if (!linked) return (this.failure = { status: 'broken', firstBadId: row.id, reason: 'link' });
    this.prev = row.hash;
    this.count++;
    return null;
  }

  pushAll(rows) {
    for (const row of rows) { const f = this.push(row); if (f) return f; }
    return null;
  }

  result() { return this.failure || { status: 'intact', rows: this.count }; }
}

function verify(rows) {
  const v = new ChainVerifier({ boundaryPrevHash: boundaryFrom(rows) });
  v.pushAll(rows);
  return v.result();
}

module.exports = { FIELDS, GENESIS, canonical, hashRow, verify, boundaryFrom, ChainVerifier };
