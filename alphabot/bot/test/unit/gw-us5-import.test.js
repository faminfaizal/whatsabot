'use strict';
// T044, US5 functional test (FR-029 to FR-031): reading an upstream's API description and test runs, through HTTP. The
// fake fetch serves a committed API description; nothing else is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gatewaySetup, BASE } = require('../helpers/gatewayApp');
const { gate } = require('../helpers/fakeFetch');
const { registerCommandRoutes } = require('../../lib/http');

const AMCC = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'openapi', '5505.json'), 'utf8');

async function setup(t) {
  const g = await gatewaySetup(t);
  const call = await g.admin((app, mw) => registerCommandRoutes(app, { catalog: g.h.flows.catalog, gateway: g.h.flows.gateway, mw, log: g.h.cap.log }));
  return { ...g, call };
}

test('US5: reading the description lists only safe GETs, with names and types only, from one GET', async t => {
  const { h, call, upstream } = await setup(t);
  h.fetch.on('/openapi.json', { text: AMCC, contentType: 'application/json' });
  const res = await call('siti', 'POST', `/api/upstreams/${upstream}/spec`, {});
  assert.equal(res.status, 200);
  assert.deepEqual(h.fetch.urls(), [`${BASE}/openapi.json`]);
  const { endpoints, hidden } = res.json;
  assert.ok(endpoints.some(e => e.path === '/api/olt/huawei/{hostname}/version'));
  for (const e of endpoints) {
    assert.equal(e.method, 'GET');
    for (const term of ['delete', 'refresh', 'password', 'flush-sn', 'mac-delete', 'release-sn']) assert.ok(!e.path.includes(term), e.path);
    assert.deepEqual(Object.keys(e).sort(), ['method', 'params', 'path', 'soft', 'summary']);
    for (const p of e.params) assert.deepEqual(Object.keys(p).sort(), ['in', 'name', 'type']);
  }
  assert.ok(endpoints.some(e => e.soft && e.path.includes('/raw/')), 'raw paths are marked as needing the opt-in');
  assert.ok(hidden > 0);
  assert.deepEqual(h.events('upstream_spec_read').map(r => [r.result, r.target, r.detail]),
    [['ok', `UP-${upstream}`, { endpoints: endpoints.length, hidden }]]);
});

test('US5: an unreadable description gives a friendly message and is recorded; nothing of it is shown', async t => {
  const { h, call, upstream } = await setup(t);
  for (const answer of [{ status: 500, json: { detail: 'planted-upstream-error' } }, { text: 'not json', contentType: 'application/json' }, { json: { no: 'paths' } }]) {
    h.fetch.on('/openapi.json', answer);
    const res = await call('siti', 'POST', `/api/upstreams/${upstream}/spec`, {});
    assert.equal(res.status, 502);
    assert.equal(res.json.error, 'Could not read the API description.');
    assert.ok(!JSON.stringify(res.json).includes('planted'));
  }
  assert.deepEqual(h.events('upstream_spec_read').map(r => r.result), ['error', 'error', 'error']);
  assert.equal((await call('siti', 'POST', '/api/upstreams/999/spec', {})).status, 404);
});

test('US5: a test run uses the same checks and redaction as WhatsApp, skips the cache and is audited', async t => {
  const { h, call, ids, addUser, grant, send, lastTo } = await setup(t);
  await h.catalog.updateCommand(null, ids.version, { cacheTtlS: 60 });
  h.flows.view.invalidate();
  h.fetch.on(/\/version$/, { json: { version: 'R018', password: 'planted-test-secret' } });
  const first = await call('siti', 'POST', `/api/commands/${ids.version}/test`, { values: ['olt-kl-01'] });
  assert.equal(first.status, 200);
  assert.equal(first.json.ok, true);
  assert.equal(first.json.attachment, null);
  assert.ok(!first.json.text.includes('planted-test-secret'));
  assert.match(first.json.ref, /^Q-/);
  await call('siti', 'POST', `/api/commands/${ids.version}/test`, { values: ['OLT-KL-01'] });
  assert.equal(h.fetch.calls.length, 2, 'the answer cache is not used');

  const phone = await addUser();
  await grant('STAFF', ids.version);
  await send(phone, 'OLT VERSION OLT-KL-01');
  assert.equal(lastTo(phone), first.json.text, 'the same text staff would get');

  const bad = await call('siti', 'POST', `/api/commands/${ids.version}/test`, { values: ['../x'] });
  assert.deepEqual([bad.json.ok, bad.json.why], [false, 'bad_value']);
  assert.equal((await call('siti', 'POST', `/api/commands/${ids.version}/test`, { values: 'x' })).json.why, 'usage');
  h.fetch.on(/\/version$/, { status: 500, json: { detail: 'planted-upstream-error' } });
  const down = await call('siti', 'POST', `/api/commands/${ids.version}/test`, { values: ['OLT-PJ-02'] });
  assert.deepEqual([down.json.ok, down.json.why], [false, 'upstream']);
  assert.ok(!JSON.stringify(down.json).includes('planted'));

  const runs = h.events('command_test_run');
  assert.deepEqual(runs.map(r => [r.actor_id, r.result]), [['siti', 'ok'], ['siti', 'ok'], ['siti', 'denied'], ['siti', 'denied'], ['siti', 'error']]);
  assert.ok(!JSON.stringify(runs).includes('planted'));
  assert.deepEqual(h.env.dropped, []);
});

test('US5: a test run waits its turn for a busy device', async t => {
  const { h, call, ids, addUser, grant } = await setup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version);
  const g = gate();
  h.fetch.on(/\/version$/, { gate: g.promise, json: { version: 'x' } });
  await h.dm(phone, 'OLT VERSION OLT-KL-01', {}, 100);
  const res = await call('siti', 'POST', `/api/commands/${ids.version}/test`, { values: ['OLT-KL-01'] });
  assert.deepEqual([res.json.ok, res.json.why], [false, 'device_busy']);
  assert.equal(h.fetch.calls.length, 1);
  g.open();
  await h.finishCommands();
});
