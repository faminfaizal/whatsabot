'use strict';
// T005 (constitution IV): every piece of memory state of feature 005 stays inside its cap, frees itself, and is gone after a
// restart, which fails closed: figures are recomputed, a check or export is simply run again, and every route needs a session.
const test = require('node:test');
const assert = require('node:assert/strict');
const { monitorSetup } = require('../helpers/monitorApp');
const { createMonitor } = require('../../lib/monitor');
const { MAX_UPSTREAMS } = require('../../lib/monitor/upstreamHealth');

test('bounds: the Overview figures are one cache entry for 30 s, built once for any number of viewers', async t => {
  const m = await monitorSetup(t);
  let built = 0;
  const real = m.reader.todayFigures;
  m.reader.todayFigures = async (...args) => { built += 1; return real(...args); };
  await Promise.all(Array.from({ length: 20 }, () => m.monitor.overview.get()));
  assert.equal(built, 1, 'single flight');
  await m.monitor.overview.get();
  assert.equal(built, 1, 'cached');
  m.h.clock.advance(29_000);
  await m.monitor.overview.get();
  assert.equal(built, 1, 'still inside 30 s');
  m.h.clock.advance(2000);
  await m.monitor.overview.get();
  assert.equal(built, 2, 'rebuilt after 30 s, not kept as a second entry');
});

test('bounds: the health map and the counts hold at most 50 upstreams, and shrink with the catalog', async t => {
  const m = await monitorSetup(t);
  m.h.fetch.on('/openapi.json', { json: { openapi: '3.1.0' } });
  const ids = [];
  for (let i = 0; i < MAX_UPSTREAMS + 10; i++) {
    ids.push(await m.h.catalog.insertUpstream(null, { name: `U${i}`, baseUrl: `http://10.49.39.144:${6000 + i}`, enabled: true }));
  }
  m.h.flows.view.invalidate();
  await m.monitor.overview.get();
  await m.h.drain(1000);
  await m.h.flows.health.idle();
  const sizes = m.h.flows.health.sizes();
  assert.ok(sizes.states <= MAX_UPSTREAMS, `${sizes.states} states`);
  assert.ok(sizes.counts <= MAX_UPSTREAMS, `${sizes.counts} counts`);
  for (const id of ids) await m.h.catalog.deleteUpstream(null, id);
  m.h.flows.view.invalidate();
  await m.monitor.overview.get();
  assert.ok(m.h.flows.health.sizes().states <= 1, 'only the seeded upstream is left');
});

test('bounds: one integrity check job at a time, and its result is one object that the next run replaces', async t => {
  const m = await monitorSetup(t);
  await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  m.reader.duringVerify(() => gate);
  assert.equal(m.monitor.audits.startVerify({ username: 'owner' }, 'A-AAAAAA').ok, true);
  assert.deepEqual(m.monitor.audits.startVerify({ username: 'siti' }, 'A-BBBBBB'), { ok: false, why: 'busy' });
  release();
  await m.monitor.audits.idle();
  const first = m.monitor.audits.verifyStatus();
  assert.equal(first.state, 'done');
  m.reader.duringVerify(null);
  m.monitor.audits.startVerify({ username: 'siti' }, 'A-CCCCCC');
  await m.monitor.audits.idle();
  assert.equal(m.monitor.audits.verifyStatus().startedBy, 'siti', 'replaced, not appended');
});

test('bounds: the export flag is one, is cleared after an error, and frees itself after 10 minutes', async t => {
  const m = await monitorSetup(t);
  await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  const admin = { username: 'owner' };
  const real = m.reader.count;
  m.reader.count = async () => { throw new Error('boom'); };
  assert.equal((await m.monitor.exporter.prepare(admin, {}, 'A-AAAAAA')).status, 503);
  assert.equal(m.monitor.exporter.running(), false, 'cleared after a thrown error');
  m.reader.count = real;
  const held = await m.monitor.exporter.prepare(admin, {}, 'A-BBBBBB');
  assert.equal(held.ok, true);
  assert.equal(m.monitor.exporter.running(), true);
  assert.equal((await m.monitor.exporter.prepare(admin, {}, 'A-CCCCCC')).status, 409);
  m.h.clock.advance(11 * 60_000);
  assert.equal(m.monitor.exporter.running(), false, 'a flag a crashed path left behind frees itself');
});

test('bounds: after a restart nothing is carried over and every route still needs a session', async t => {
  const m = await monitorSetup(t);
  await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  await m.monitor.overview.get();
  m.monitor.audits.startVerify({ username: 'owner' }, 'A-AAAAAA');
  await m.monitor.audits.idle();
  const restarted = createMonitor({ query: m.reader, reader: {}, view: m.h.flows.view, audit: m.h.env.audit, transaction: m.h.transaction,
    wa: m.h.wa, health: m.h.flows.health, scheduler: m.scheduler, store: m.h.env.store, now: m.h.clock.now, log: m.h.cap.log,
    setTimer: m.h.timers.setTimer, clearTimer: m.h.timers.clearTimer });
  assert.deepEqual(restarted.audits.verifyStatus(), { state: 'idle' });
  assert.equal(restarted.exporter.running(), false);
  let built = 0;
  const real = m.reader.todayFigures;
  m.reader.todayFigures = async (...args) => { built += 1; return real(...args); };
  await restarted.overview.get();
  assert.equal(built, 1, 'the figures are recomputed from the audit');

  for (const [method, path] of [['GET', '/api/activity'], ['GET', '/api/audit/events'], ['GET', '/api/audit'], ['GET', '/api/audit/1'],
    ['GET', '/api/audit/verify'], ['GET', '/api/audit/retention'], ['GET', '/api/overview'], ['POST', '/api/audit/export'],
    ['POST', '/api/audit/verify'], ['POST', '/api/settings/retention/preview'], ['POST', '/api/settings/retention']]) {
    const out = method === 'GET' ? await m.get(null, path) : await m.post(null, path, {});
    assert.equal(out.status, 401, `${method} ${path}`);
  }
});
