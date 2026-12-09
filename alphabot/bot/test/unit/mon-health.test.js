'use strict';
// T029, US4 functional test (research M10, FR-021 to FR-021c; constitution v1.3.0): upstream health checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const { monitorSetup } = require('../helpers/monitorApp');
const { BASE } = require('../helpers/gatewayApp');

const OPENAPI = { json: { openapi: '3.1.0', info: { title: 'AMCC' } } };
const probes = m => m.h.fetch.calls.filter(c => c.url.endsWith('/openapi.json'));
const states = async (m, who = 'owner') => (await m.get(who, '/api/overview')).json.upstreams;
const settle = async m => { await m.h.drain(100); await m.h.flows.health.idle(); await m.h.drain(100); };

test('health: with nobody on the Overview, nothing is checked', async t => {
  const m = await monitorSetup(t);
  await m.h.drain(10 * 60_000);
  assert.equal(probes(m).length, 0);
});

test('health: the first call starts one GET of <base>/openapi.json and returns without waiting', async t => {
  const m = await monitorSetup(t);
  let open;
  const held = new Promise(resolve => { open = resolve; });
  m.h.fetch.on('/openapi.json', { gate: held, ...OPENAPI });
  const [first] = await states(m);
  assert.equal(first.state, 'unknown');
  assert.equal(first.checking, true);
  assert.equal(first.name, 'AMCC');
  assert.equal(probes(m).length, 1);
  assert.equal(probes(m)[0].url, `${BASE}/openapi.json`);
  assert.equal(probes(m)[0].method, 'GET');
  assert.equal(probes(m)[0].redirect, 'error');
  open();
  await settle(m);
  const [after] = await states(m);
  assert.equal(after.state, 'healthy');
  assert.equal(after.checking, false);
  assert.equal(typeof after.ms, 'number');
  assert.match(after.checkedAt, /^\d{4}-/);
  assert.equal(probes(m).length, 1, 'the second call did not start another check');
});

test('health: only a 200 with an openapi field is healthy; everything else is unreachable', async t => {
  const cases = [
    ['200 with openapi', OPENAPI, 'healthy'],
    ['200 without openapi', { json: { hello: 1 } }, 'unreachable'],
    ['200 that is not JSON', { text: 'nope', contentType: 'application/json' }, 'unreachable'],
    ['500', { status: 500, json: { detail: 'boom' } }, 'unreachable'],
    ['404', { status: 404, json: {} }, 'unreachable'],
    ['a refused connection', { fail: true }, 'unreachable'],
    ['a redirect', { redirect: true }, 'unreachable'],
    ['a body over 1 MB', { oversize: 2_000_000 }, 'unreachable'],
    ['no answer within 5 s', { hang: true }, 'unreachable'],
  ];
  for (const [name, answer, expected] of cases) {
    const m = await monitorSetup(t);
    m.h.fetch.on('/openapi.json', answer);
    await states(m);
    await m.h.drain(6000);
    await m.h.flows.health.idle();
    assert.equal((await states(m))[0].state, expected, name);
  }
});

test('health: a viewer polling every 30 s sees a failure within 2 minutes, and no upstream is checked twice within 60 s', async t => {
  const m = await monitorSetup(t);
  m.h.fetch.on('/openapi.json', OPENAPI);
  await states(m);
  await settle(m);
  assert.equal((await states(m))[0].state, 'healthy');
  m.h.fetch.on('/openapi.json', { status: 500, json: {} });      // it starts failing just after a healthy check
  let seen = null;
  let elapsed = 0;
  while (elapsed < 120_000 && seen !== 'unreachable') {
    await m.h.drain(30_000);
    elapsed += 30_000;
    await states(m);
    await settle(m);
    seen = (await states(m))[0].state;
  }
  assert.equal(seen, 'unreachable');
  assert.ok(elapsed <= 120_000, `took ${elapsed} ms`);
  assert.ok(probes(m).length <= 3, `${probes(m).length} checks in ${elapsed / 1000} s`);
});

test('health: three admins polling every 10 s cause one check per upstream per minute', async t => {
  const m = await monitorSetup(t);
  m.h.fetch.on('/openapi.json', OPENAPI);
  for (let i = 0; i < 11; i++) {
    for (const who of ['owner', 'siti', 'carol']) await states(m, who);
    await m.h.drain(10_000);
  }
  assert.equal(probes(m).length, 2, 'at 0 s and at 60 s');
});

test('health: a disabled upstream shows "off" and is never fetched', async t => {
  const m = await monitorSetup(t);
  const id = await m.h.catalog.insertUpstream(null, { name: 'OLD', baseUrl: 'http://10.49.39.144:5599', enabled: false });
  m.h.flows.view.invalidate();
  m.h.fetch.on('/openapi.json', OPENAPI);
  const list = await states(m);
  const off = list.find(u => u.id === id);
  assert.equal(off.state, 'off');
  assert.equal(off.checking, false);
  await settle(m);
  assert.ok(!probes(m).some(c => c.url.includes(':5599')));
  assert.equal(probes(m).length, 1);
});

test('health: with every call slot busy the round is skipped, the old state stays, and no staff call waits', async t => {
  const m = await monitorSetup(t);
  m.h.fetch.on('/openapi.json', OPENAPI);
  await states(m);
  await settle(m);
  assert.equal((await states(m))[0].state, 'healthy');
  m.h.fetch.on('/openapi.json', { status: 500, json: {} });
  const hold = [];
  const releases = [];
  for (let i = 0; i < 4; i++) {
    hold.push(m.h.flows.executor.withSlot(() => new Promise(resolve => releases.push(resolve))));
  }
  await m.h.drain(61_000);
  await states(m);
  await settle(m);
  assert.equal((await states(m))[0].state, 'healthy', 'the round was skipped; nothing was fetched');
  assert.equal(probes(m).length, 1);
  releases.forEach(r => r());
  await Promise.all(hold);
});

test('health: each change of state is recorded once, an unchanged check writes nothing', async t => {
  const m = await monitorSetup(t);
  m.h.fetch.on('/openapi.json', OPENAPI);
  await states(m);
  await settle(m);
  await m.h.drain(61_000);
  await states(m);
  await settle(m);
  assert.equal(probes(m).length, 2);
  const changes = () => m.h.events('upstream_health_changed').map(r => r.detail);
  assert.deepEqual(changes(), [{ from: 'unknown', to: 'healthy' }], 'the first result, and no second record for the same state');
  m.h.fetch.on('/openapi.json', { status: 500, json: {} });
  await m.h.drain(61_000);
  await states(m);
  await settle(m);
  assert.deepEqual(changes(), [{ from: 'unknown', to: 'healthy' }, { from: 'healthy', to: 'unreachable' }]);
  assert.equal(m.h.events('upstream_health_changed')[0].actor_type, 'system');
  assert.equal(m.h.events('upstream_health_changed')[0].target, `UP-${m.upstream}`);
});

test('health: if a change can\'t be recorded the shown state stays, and the next check records it', async t => {
  const m = await monitorSetup(t);
  m.h.fetch.on('/openapi.json', OPENAPI);
  m.h.env.failAuditOnce('upstream_health_changed');
  await states(m);
  await settle(m);
  assert.equal((await states(m))[0].state, 'unknown');
  await m.h.drain(61_000);
  await states(m);
  await settle(m);
  assert.equal((await states(m))[0].state, 'healthy');
  assert.equal(m.h.events('upstream_health_changed').length, 1);
});

test('health: the daily summary is one health_checks record per checked upstream, then the counts reset', async t => {
  const m = await monitorSetup(t);
  m.h.fetch.on('/openapi.json', OPENAPI);
  await states(m);
  await settle(m);
  m.h.fetch.on('/openapi.json', { status: 500, json: {} });
  await m.h.drain(61_000);
  await states(m);
  await settle(m);
  await m.h.flows.health.flush(m.h.flows.health.writeSummary);
  const [rec, ...rest] = m.h.events('health_checks');
  assert.equal(rest.length, 0);
  assert.equal(rec.target, `UP-${m.upstream}`);
  assert.equal(rec.detail.count, 2);
  assert.equal(rec.detail.failed, 1);
  assert.match(rec.detail.since, /^\d{4}-\d{2}-\d{2}T/);
  await m.h.flows.health.flush(m.h.flows.health.writeSummary);
  assert.equal(m.h.events('health_checks').length, 1, 'counts were reset: nothing more to write');
});

test('health: a deleted upstream\'s entry and counts are dropped', async t => {
  const m = await monitorSetup(t);
  const extra = await m.h.catalog.insertUpstream(null, { name: 'TWO', baseUrl: 'http://10.49.39.144:5598', enabled: true });
  m.h.flows.view.invalidate();
  m.h.fetch.on('/openapi.json', OPENAPI);
  await states(m);
  await settle(m);
  assert.equal(m.h.flows.health.sizes().states, 2);
  await m.h.catalog.deleteUpstream(null, extra);
  m.h.flows.view.invalidate();
  await states(m);
  assert.equal(m.h.flows.health.sizes().states, 1);
  assert.equal(m.h.flows.health.sizes().counts, 1);
});

test('health: no log line holds an upstream address', async t => {
  const m = await monitorSetup(t);
  m.h.fetch.on('/openapi.json', { fail: true });
  await states(m);
  await settle(m);
  await m.h.drain(61_000);
  await states(m);
  await settle(m);
  const text = m.h.cap.text();
  assert.ok(!text.includes('10.49.39.144'), 'no address in the log');
  assert.ok(!text.includes(':5505'));
});
