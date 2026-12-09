'use strict';
// T049 (constitution IV and VIII; SC-007): every in-memory structure the gateway adds is bounded, and a restart (new
// instances over the same durable data) empties them without widening anyone's access.
const test = require('node:test');
const assert = require('node:assert/strict');
const { gatewaySetup } = require('../helpers/gatewayApp');
const { createRateLimiter, CAPS } = require('../../lib/gateway/ratelimit');
const { createExecutor, DEVICE_CAP, MAX_WAITING } = require('../../lib/gateway/executor');
const { createCatalogView } = require('../../lib/gateway/catalogView');
const { createCommandService } = require('../../lib/gateway/commandService');
const { fakeClock } = require('../helpers/clock');

const snapshotOf = () => ({ roleLimits: new Map(), settings: { ratePerMin: 10, ratePerDay: 150 }, limitedKeywords: [] });
const store = { countCommandEvents: async () => 0 };

test('the limiter maps have the documented caps and evict the oldest', async () => {
  assert.deepEqual(CAPS, { user: 5000, command: 10_000, notice: 5000 });
  const clock = fakeClock();
  const limiter = createRateLimiter({ store, reader: null, now: clock.now, caps: { user: 3, command: 3, notice: 3 } });
  for (let id = 1; id <= 10; id++) {
    await limiter.check({ user: { id, roleId: 1 }, command: null, snapshot: snapshotOf() });
    await limiter.check({ user: { id, roleId: 1 }, command: { id: 1, primary: 'X', ratePerMin: 1, ratePerDay: null }, snapshot: snapshotOf() });
    await limiter.check({ user: { id, roleId: 1 }, command: { id: 1, primary: 'X', ratePerMin: 1, ratePerDay: null }, snapshot: snapshotOf() });
  }
  assert.deepEqual(limiter.sizes(), { user: 3, command: 3, notice: 3 });
  clock.advance(24 * 60 * 60_000 + 1);
  limiter.sweep();
  assert.deepEqual(limiter.sizes(), { user: 0, command: 0, notice: 0 }, 'expired entries go');
});

test('the executor guard and waiting line are capped, and a new executor starts empty', () => {
  assert.equal(DEVICE_CAP, 5000);
  assert.equal(MAX_WAITING, 50);
  const executor = createExecutor({ deviceCap: 10 });
  for (let i = 0; i < 100; i++) executor.acquireDevice(`1:d${i}`);
  assert.equal(executor.sizes().devices, 10);
  assert.deepEqual(createExecutor().sizes(), { devices: 0, waiting: 0, running: 0 });
});

test('the answer and list caches are capped, and the catalog view holds one snapshot', async t => {
  const { h, upstream, addUser, grant, addCommand } = await gatewaySetup(t);
  await h.catalog.setSetting(null, 'ratePerMin', 10_000);
  await h.catalog.setSetting(null, 'ratePerDay', 100_000);
  const page = await addCommand('PAGE', { upstreamId: upstream, pathTemplate: '/api/olt/huawei/page/{n}', cacheTtlS: 3600,
    params: [{ name: 'n', in: 'path', type: 'int', label_en: 'n', label_ms: 'n' }] });
  const lists = [];
  for (let i = 0; i < 105; i++) {
    lists.push(await addCommand(`LST${i}`, { upstreamId: upstream, pathTemplate: '/api/olt/huawei/item/{host}', params: [
      { name: 'host', in: 'path', type: 'list', source: { kind: 'endpoint', path: `/api/olt/list${i}` }, label_en: 'h', label_ms: 'h' }] }));
  }
  await grant('STAFF', page, ...lists);
  h.fetch.on(/\/page\//, { json: { v: 1 } });
  h.fetch.on(/\/api\/olt\/list\d+$/, { json: ['X-1'] });
  h.fetch.on(/\/item\//, { json: { v: 2 } });
  const user = await h.store.getUserByPhone(null, await addUser());
  for (let i = 0; i < 220; i++) await h.flows.gateway.handle(user, `PAGE ${i}`);
  for (let i = 0; i < 105; i++) await h.flows.gateway.handle(user, `LST${i} X-1`);
  const sizes = h.flows.gateway.sizes();
  assert.equal(sizes.answers, 200);
  assert.equal(sizes.lists, 100);
  assert.equal(h.flows.view.size(), 1);
  h.flows.view.invalidate();
  assert.deepEqual(h.flows.gateway.sizes(), { answers: 0, lists: 0 });
  assert.equal(h.flows.view.size(), 0);
});

test('after a restart: windows empty, locks free, caches empty, and nobody gains access', async t => {
  const { h, ids, addUser } = await gatewaySetup(t);
  const user = await h.store.getUserByPhone(null, await addUser({ role: 'NOC' }));
  const view = createCatalogView({ store: h.catalog, reader: null, now: h.clock.now });
  const executor = createExecutor({ fetchImpl: h.fetch, now: h.clock.now });
  const limiter = createRateLimiter({ store: h.catalog, reader: null, now: h.clock.now });
  const gateway = createCommandService({ view, executor, limiter, audit: h.env.audit, transaction: h.transaction, now: h.clock.now, log: h.cap.log });
  assert.deepEqual(gateway.sizes(), { answers: 0, lists: 0 });
  assert.deepEqual(executor.sizes(), { devices: 0, waiting: 0, running: 0 });
  const out = await gateway.handle(user, 'OLT VERSION OLT-KL-01');
  assert.equal(out.reply.text, 'You are not allowed to use this command.');
  assert.equal(h.fetch.calls.length, 0);
  assert.ok(ids.version);
});
