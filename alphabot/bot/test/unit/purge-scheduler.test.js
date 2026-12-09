'use strict';
// T065: the purge scheduler with fake timers (FR-030, FR-032).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPurgeScheduler } = require('../../lib/purgeScheduler');
const { createFakeStore } = require('../helpers/fakeStore');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');

const MIN = 60_000;

function setup(settings) {
  const timers = { pending: [], setTimeout(fn, ms) { const t = { fn, ms, unref() {}, cleared: false }; timers.pending.push(t); return t; },
    clearTimeout(t) { t.cleared = true; } };
  const calls = [];
  const cap = captureLog();
  const store = createFakeStore({ settings });
  let result = 0;
  const purge = async (_conn, days) => { calls.push(days); if (result instanceof Error) throw result; return result; };
  const scheduler = createPurgeScheduler({ store, reader: null, purge, log: cap.log, timers });
  return { timers, calls, cap, scheduler, setResult: r => { result = r; } };
}
const fire = async t => { t.fn(); await new Promise(r => setImmediate(r)); };

test('the first run is 5 min after start, then every 24 h; stop cancels the next one', async () => {
  const c = setup({ audit_retention_days: '120' });
  c.scheduler.start();
  c.scheduler.start();   // a second start does nothing
  assert.deepEqual(c.timers.pending.map(t => t.ms), [5 * MIN]);
  await fire(c.timers.pending[0]);
  assert.deepEqual(c.calls, [120]);
  assert.deepEqual(c.timers.pending.map(t => t.ms), [5 * MIN, 24 * 60 * MIN]);
  await fire(c.timers.pending[1]);
  assert.deepEqual(c.calls, [120, 120]);
  c.scheduler.stop();
  assert.ok(c.timers.pending.at(-1).cleared);
});

test('FR-030: the setting defaults to 365; values outside 90 to 3650 or not whole numbers are refused', async () => {
  const c = setup({});
  assert.deepEqual(await c.scheduler.runOnce(), { ran: true, deleted: 0 });
  assert.deepEqual(c.calls, [365]);
  for (const bad of ['30', '89', '3651', 'abc', '1e3', '-5', '', '90.5']) {
    const d = setup({ audit_retention_days: bad });
    assert.deepEqual(await d.scheduler.runOnce(), { ran: false }, bad);
    assert.deepEqual(d.calls, [], `${bad} reaches no purge`);
    assert.match(d.cap.lines[0], /ERROR audit purge skipped: audit_retention_days must be a whole number from 90 to 3650$/);
  }
  for (const ok of ['90', '3650']) assert.equal((await setup({ audit_retention_days: ok }).scheduler.runOnce()).ran, true, ok);
});

test('a zero-deletion run still calls the purge (which writes the anchor); a failure is logged by code only and the next run is still scheduled', async () => {
  const c = setup({ audit_retention_days: '365' });
  c.scheduler.start();
  c.setResult(0);
  await fire(c.timers.pending[0]);
  assert.deepEqual(c.calls, [365]);
  assert.match(c.cap.lines[0], /INFO audit purge done: 0 records removed \(retention 365 days\)$/);
  c.setResult(Object.assign(new Error(`${PLANTED.password} /data/x`), { code: 'ER_LOCK_WAIT_TIMEOUT' }));
  await fire(c.timers.pending[1]);
  assert.match(c.cap.lines[1], /ERROR audit purge failed \(ER_LOCK_WAIT_TIMEOUT\)$/);
  assert.equal(c.timers.pending.length, 3, 'a failed run does not stop the schedule');
  assert.deepEqual(findLeaks(c.cap.text()), []);
});

test('feature 002: the retention jobs run after the audit purge; a failing job is logged by code and the next still runs', async () => {
  const c = setup({ audit_retention_days: '365' });
  const ran = [];
  const jobs = [
    { name: 'registration retention', run: async () => { ran.push('a'); throw Object.assign(new Error(PLANTED.password), { code: 'ER_X' }); } },
    { name: 'revoked-user retention', run: async () => { ran.push('b'); return 2; } },
  ];
  const s = createPurgeScheduler({ store: createFakeStore({ settings: { audit_retention_days: '365' } }), reader: null,
    purge: async () => 0, log: c.cap.log, timers: c.timers, jobs });
  assert.deepEqual(await s.runOnce(), { ran: true, deleted: 0 });
  assert.deepEqual(ran, ['a', 'b']);
  assert.deepEqual(c.cap.lines.map(l => l.replace(/^.*?(INFO|ERROR) /, '$1 ')), [
    'INFO audit purge done: 0 records removed (retention 365 days)',
    'ERROR registration retention failed (ER_X)',
    'INFO revoked-user retention: 2 removed',
  ]);
  assert.deepEqual(findLeaks(c.cap.text()), []);
});

// ---- Feature 005 (T038): status() ----

function withClock(settings) {
  let clock = 1_000_000;
  const timers = { pending: [], setTimeout(fn, ms) { const t = { fn, ms, unref() {}, cleared: false }; timers.pending.push(t); return t; },
    clearTimeout(t) { t.cleared = true; } };
  const store = createFakeStore({ settings });
  let fail = false;
  const purge = async () => { if (fail) throw new Error('db down'); return 0; };
  const scheduler = createPurgeScheduler({ store, reader: null, purge, log: captureLog().log, timers, now: () => clock });
  return { timers, scheduler, advance: ms => { clock += ms; }, now: () => clock, setFail: v => { fail = v; } };
}

test('feature 005: status() gives the next run (5 min after start, then every 24 h) and the last run', async () => {
  const c = withClock({});
  assert.deepEqual(c.scheduler.status(), { nextRunAt: null, lastRunAt: null, lastFailedAt: null });
  const start = c.now();
  c.scheduler.start();
  assert.equal(c.scheduler.status().nextRunAt, start + 5 * MIN);
  c.advance(5 * MIN);
  await fire(c.timers.pending[0]);
  const after = c.scheduler.status();
  assert.equal(after.lastRunAt, start + 5 * MIN);
  assert.equal(after.lastFailedAt, null);
  assert.equal(after.nextRunAt, start + 5 * MIN + 24 * 60 * MIN);
  c.scheduler.stop();
  assert.equal(c.scheduler.status().nextRunAt, null);
});

test('feature 005: a failed run sets lastFailedAt, and the next good run clears it', async () => {
  const c = withClock({});
  c.setFail(true);
  c.advance(10);
  assert.deepEqual(await c.scheduler.runOnce(), { ran: false });
  assert.equal(c.scheduler.status().lastFailedAt, c.now());
  assert.equal(c.scheduler.status().lastRunAt, null);
  c.setFail(false);
  c.advance(1000);
  assert.equal((await c.scheduler.runOnce()).ran, true);
  assert.equal(c.scheduler.status().lastFailedAt, null);
  assert.equal(c.scheduler.status().lastRunAt, c.now());
});

test('feature 005: a refused setting counts as a failed run, and the returned status is a copy', async () => {
  const c = withClock({ audit_retention_days: '30' });
  await c.scheduler.runOnce();
  assert.notEqual(c.scheduler.status().lastFailedAt, null);
  const copy = c.scheduler.status();
  copy.lastFailedAt = null;
  assert.notEqual(c.scheduler.status().lastFailedAt, null);
});
