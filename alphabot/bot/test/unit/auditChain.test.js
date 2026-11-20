'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const chain = require('../../lib/auditChain');

const T0 = Date.UTC(2026, 10, 20, 8, 0, 0, 123);

function record(i, over = {}) {
  return {
    ts: new Date(T0 + i * 1000), request_id: `A-00000${i % 10}`, actor_type: 'admin', actor_id: 'owner',
    event: 'admin_login', target: null, client_ip: '10.0.0.5', command: null, params: null, upstream: null,
    http_status: null, latency_ms: null, bytes: null, result: 'ok', detail: null, ...over,
  };
}

// Build rows the way the app appends them: each row chained to the previous hash.
function build(records, firstPrev = chain.GENESIS) {
  let prev = firstPrev;
  return records.map((r, i) => {
    const row = { id: i + 1, ...r, prev_hash: prev };
    row.hash = chain.hashRow(row);
    prev = row.hash;
    return row;
  });
}

test('field order is fixed (data-model.md audit_log, research R10)', () => {
  assert.deepEqual(chain.FIELDS, ['ts', 'request_id', 'actor_type', 'actor_id', 'event', 'target', 'client_ip',
    'command', 'params', 'upstream', 'http_status', 'latency_ms', 'bytes', 'result', 'detail', 'prev_hash']);
  assert.equal(chain.GENESIS, '0'.repeat(64));
});

test('canonical v1 is byte-exact: length prefixes, NULL as -1:, ms timestamps, plain integers', () => {
  const row = { ...record(0, { http_status: 200, latency_ms: 0, bytes: 1024 }), prev_hash: chain.GENESIS };
  assert.equal(chain.canonical(row),
    '24:2026-11-20T08:00:00.123Z' + '8:A-000000' + '5:admin' + '5:owner' + '11:admin_login' + '-1:' + '8:10.0.0.5' +
    '-1:' + '-1:' + '-1:' + '3:200' + '1:0' + '4:1024' + '2:ok' + '-1:' + '64:' + chain.GENESIS);
});

test('length prefixes count UTF-8 bytes, not characters', () => {
  const row = { ...record(0, { detail: '{"note":"été ✓"}' }), prev_hash: chain.GENESIS };
  const c = chain.canonical(row);
  assert.ok(c.includes(`${Buffer.byteLength('{"note":"été ✓"}', 'utf8')}:{"note":"été ✓"}`));
  assert.ok(c.includes('20:{"note":"été ✓"}'));
});

test('an empty string and NULL encode differently', () => {
  const a = chain.canonical({ ...record(0, { target: '' }), prev_hash: chain.GENESIS });
  const b = chain.canonical({ ...record(0, { target: null }), prev_hash: chain.GENESIS });
  assert.notEqual(a, b);
});

test('hashRow is SHA-256 of the canonical string, in hex', () => {
  const row = { ...record(1), prev_hash: chain.GENESIS };
  assert.equal(chain.hashRow(row), crypto.createHash('sha256').update(chain.canonical(row), 'utf8').digest('hex'));
});

test('non-integer or negative numbers are refused (they have no canonical form)', () => {
  assert.throws(() => chain.canonical({ ...record(0, { latency_ms: 1.5 }), prev_hash: chain.GENESIS }));
  assert.throws(() => chain.canonical({ ...record(0, { bytes: -1 }), prev_hash: chain.GENESIS }));
});

test('an untouched chain verifies as intact; an empty log too', () => {
  const rows = build(Array.from({ length: 10 }, (_, i) => record(i)));
  assert.deepEqual(chain.verify(rows), { status: 'intact', rows: 10 });
  assert.deepEqual(chain.verify([]), { status: 'intact', rows: 0 });
});

for (const [label, idx] of [['first', 0], ['middle', 4], ['last', 9]]) {
  test(`SC-004: a content edit at the ${label} row is reported at that row as "hash"`, () => {
    const rows = build(Array.from({ length: 10 }, (_, i) => record(i)));
    rows[idx] = { ...rows[idx], actor_id: 'mallory' };
    assert.deepEqual(chain.verify(rows), { status: 'broken', firstBadId: rows[idx].id, reason: 'hash' });
  });
}

test('an edit that also recomputes that row\'s hash is reported at the next row as "link"', () => {
  const rows = build(Array.from({ length: 10 }, (_, i) => record(i)));
  const edited = { ...rows[4], result: 'denied' };
  edited.hash = chain.hashRow(edited);
  rows[4] = edited;
  assert.deepEqual(chain.verify(rows), { status: 'broken', firstBadId: rows[5].id, reason: 'link' });
});

test('a deleted row in the middle is reported at the row after the gap', () => {
  const rows = build(Array.from({ length: 6 }, (_, i) => record(i)));
  rows.splice(2, 1);
  assert.deepEqual(chain.verify(rows), { status: 'broken', firstBadId: 4, reason: 'link' });
});

test('a first row with an unknown prev_hash and no matching anchor is broken', () => {
  const rows = build([record(0), record(1)], 'f'.repeat(64));
  assert.deepEqual(chain.verify(rows), { status: 'broken', firstBadId: 1, reason: 'link' });
});

test('after a partial purge, the first kept row is accepted through the anchor\'s boundary_prev_hash', () => {
  const full = build(Array.from({ length: 8 }, (_, i) => record(i)));
  const kept = full.slice(5);                          // rows 1-5 purged
  const anchor = record(8, {
    actor_type: 'system', actor_id: 'system', event: 'audit_purged', client_ip: null,
    detail: JSON.stringify({ deleted: 5, cutoff: '2026-08-22T08:00:00.000Z', boundary_prev_hash: kept[0].prev_hash }),
  });
  const anchorRow = { id: 9, ...anchor, prev_hash: kept[kept.length - 1].hash };
  anchorRow.hash = chain.hashRow(anchorRow);
  assert.deepEqual(chain.verify([...kept, anchorRow]), { status: 'intact', rows: 4 });
});

test('after a purge that removed every row, the anchor alone verifies (boundary = its own prev_hash)', () => {
  const full = build([record(0), record(1)]);
  const tail = full[1].hash;
  const anchorRow = {
    id: 3, ...record(2, { actor_type: 'system', actor_id: 'system', event: 'audit_purged', client_ip: null,
      detail: JSON.stringify({ deleted: 2, cutoff: '2026-08-22T08:00:00.000Z', boundary_prev_hash: tail }) }),
    prev_hash: tail,
  };
  anchorRow.hash = chain.hashRow(anchorRow);
  assert.deepEqual(chain.verify([anchorRow]), { status: 'intact', rows: 1 });
});

test('an edit after a purge is still reported at its row (SC-004)', () => {
  const full = build(Array.from({ length: 6 }, (_, i) => record(i)));
  const kept = full.slice(3);
  const anchorRow = { id: 7, ...record(6, { actor_type: 'system', actor_id: 'system', event: 'audit_purged', client_ip: null,
    detail: JSON.stringify({ deleted: 3, cutoff: 'x', boundary_prev_hash: kept[0].prev_hash }) }), prev_hash: kept[2].hash };
  anchorRow.hash = chain.hashRow(anchorRow);
  const rows = [...kept, anchorRow];
  rows[1] = { ...rows[1], event: 'admin_logout' };
  assert.deepEqual(chain.verify(rows), { status: 'broken', firstBadId: rows[1].id, reason: 'hash' });
});

test('the streaming verifier gives the same answer page by page', () => {
  const rows = build(Array.from({ length: 25 }, (_, i) => record(i)));
  rows[17] = { ...rows[17], client_ip: '10.0.0.66' };
  const v = new chain.ChainVerifier({ boundaryPrevHash: null });
  let result = null;
  for (let i = 0; i < rows.length && !result; i += 10) result = v.pushAll(rows.slice(i, i + 10));
  assert.deepEqual(result || v.result(), { status: 'broken', firstBadId: 18, reason: 'hash' });
});
