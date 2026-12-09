'use strict';
// T048: opt-in performance check (SC-003, SC-004). Skipped unless AUDIT_PERF_ROWS is set (for example 1000000):
//   AUDIT_PERF_ROWS=1000000 bot/test/db/run.sh
// Seeds that many valid chained rows with multi-row inserts, then times one page per filter, the Activity list, the Overview
// figures and a full integrity check while a loop keeps appending single rows (a stand-in for staff commands).
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const chain = require('../../lib/auditChain');
const { createAudit, verifyAll } = require('../../lib/audit');
const { withTransaction } = require('../../lib/db');
const { newRef } = require('../../lib/requestRef');
const { auditQuery } = require('../../lib/monitor/auditQuery');

const N = Number.parseInt(process.env.AUDIT_PERF_ROWS || '', 10);
const skip = !Number.isSafeInteger(N) || N < 1000 ? 'set AUDIT_PERF_ROWS (for example 1000000) to run this' : false;
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const TIME_LIMIT_MS = 3000;       // SC-003
const CHECK_LIMIT_MS = 5 * MIN;   // SC-004

let pool, root;
test.before(async () => {
  if (skip) return;
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
  root = await h.connect('root');
  await root.query('DELETE FROM alphabot_audit.audit_log');   // the throwaway test database only
  await root.query('ALTER TABLE alphabot_audit.audit_log AUTO_INCREMENT = 1');
  const cols = ['id', 'ts', 'request_id', 'actor_type', 'actor_id', 'event', 'target', 'client_ip', 'command', 'params', 'upstream',
    'http_status', 'latency_ms', 'bytes', 'result', 'detail', 'prev_hash', 'hash'];
  const start = Date.now() - N * (MIN / 10);   // a record every 6 s, ending now
  let prev = chain.GENESIS;
  for (let from = 1; from <= N; from += 1000) {
    const marks = [];
    const params = [];
    for (let id = from; id < Math.min(N + 1, from + 1000); id++) {
      const row = { id, ts: new Date(start + id * (MIN / 10)), request_id: `Q-${String(id % 1_000_000).padStart(6, '0')}`, actor_type: 'user',
        actor_id: `U-${id % 200}`, event: id % 50 === 0 ? 'command_error' : 'command_ok', target: id % 997 === 0 ? 'U-9' : null,
        client_ip: null, command: `CMD ${id % 20}`, params: null, upstream: '1', http_status: 200, latency_ms: 40, bytes: 10,
        result: id % 50 === 0 ? 'error' : 'ok', detail: null, prev_hash: prev };
      row.hash = chain.hashRow(row);
      prev = row.hash;
      marks.push(`(${cols.map(() => '?').join(', ')})`);
      params.push(...cols.map(c => row[c]));
    }
    await root.execute(`INSERT INTO alphabot_audit.audit_log (${cols.join(', ')}) VALUES ${marks.join(', ')}`, params);
  }
  await root.query('ANALYZE TABLE alphabot_audit.audit_log');
});
test.after(async () => { if (root) await root.end(); if (pool) await pool.end(); });

async function timed(label, fn) {
  const started = Date.now();
  const out = await fn();
  const ms = Date.now() - started;
  console.log(`perf: ${label}: ${ms} ms`);
  return { ms, out };
}

test('SC-003: a page per filter, the Activity list and the Overview figures each take under 3 seconds', { skip }, async () => {
  const now = Date.now();
  const cases = [
    ['page, no filter', () => auditQuery.page(pool, {})],
    ['page, actor', () => auditQuery.page(pool, { actor: 'U-7' })],
    ['page, command', () => auditQuery.page(pool, { command: 'CMD 3' })],
    ['page, target', () => auditQuery.page(pool, { target: 'U-9' })],
    ['page, result error', () => auditQuery.page(pool, { result: 'error' })],
    ['page, ref', () => auditQuery.page(pool, { ref: 'Q-000042' })],
    ['page, one day', () => auditQuery.page(pool, { fromTs: new Date(now - DAY), toTs: new Date(now) })],
    ['activity', () => auditQuery.activity(pool, {})],
    ['activity, actor and result', () => auditQuery.activity(pool, { actor: 'U-7', result: 'ok' })],
    ['overview: today', () => auditQuery.todayFigures(pool, new Date(now - DAY))],
    ['overview: hourly', () => auditQuery.hourly(pool, new Date(now - DAY))],
    ['overview: ping', () => auditQuery.ping(pool)],
    ['record by id', () => auditQuery.record(pool, Math.floor(N / 2))],
  ];
  for (const [label, fn] of cases) {
    const { ms } = await timed(label, fn);
    assert.ok(ms < TIME_LIMIT_MS, `${label} took ${ms} ms`);
  }
});

test('SC-004: the integrity check finishes within 5 minutes while single appends keep being answered', { skip, timeout: CHECK_LIMIT_MS + 60_000 }, async () => {
  const audit = createAudit();
  let running = true;
  const gaps = [];
  const appender = (async () => {
    while (running) {
      const started = Date.now();
      await withTransaction(pool, tx => audit.append(tx, { request_id: newRef(), actor_type: 'system', actor_id: 'system',
        event: 'msg_summary', result: 'ok', detail: { kind: 'stranger', count: 1, since: '2026-12-09' } }));
      gaps.push(Date.now() - started);
      await new Promise(r => setTimeout(r, 50));
    }
  })();
  const { ms, out } = await timed('full integrity check', () => verifyAll(pool));
  running = false;
  await appender;
  assert.equal(out.status, 'intact');
  assert.ok(out.rows >= N);
  assert.ok(ms < CHECK_LIMIT_MS, `the check took ${ms} ms`);
  assert.ok(gaps.length > 0, 'appends went through during the check');
  console.log(`perf: ${gaps.length} appends during the check, slowest ${Math.max(...gaps)} ms`);
  assert.ok(Math.max(...gaps) < 5000, 'an append was never held up for 5 s or more');
});
