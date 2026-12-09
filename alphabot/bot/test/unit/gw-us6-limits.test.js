'use strict';
// T048, US6 functional test (FR-021, FR-022, FR-028): per-user limits, the day count surviving a restart, per-role and
// per-command overrides, and the answer cache. Device and concurrency limits are in gw-us3-safety and gw-executor.
const test = require('node:test');
const assert = require('node:assert/strict');
const { gatewaySetup } = require('../helpers/gatewayApp');
const { createRateLimiter } = require('../../lib/gateway/ratelimit');
const messages = require('../../lib/wa/messages');

// Messages 2.1 s apart (the outbox pace), so a whole minute window fits in one test.
async function quick(h, phone, text, times) {
  for (let i = 0; i < times; i++) await h.dm(phone, text, {}, 2100);
  await h.flows.gateway.idle();
  await h.drain(3000);
}

const replies = (h, phone, re) => h.to(phone).filter(x => re.test(x)).length;
const MINUTE = /^Too many requests\. Try again in \d+ seconds\.$/;

test('US6: 10 a minute by default; one rate_limited record per window, the rest only counted', async t => {
  const { h, addUser, records } = await gatewaySetup(t);
  const phone = await addUser();
  await quick(h, phone, 'MENU', 13);
  assert.equal(records('command_ok').length, 10);
  assert.equal(replies(h, phone, MINUTE), 1, 'told once');
  assert.deepEqual(records('rate_limited').map(r => [r.result, r.command, r.detail]), [['rate_limited', 'MENU', { scope: 'minute' }]]);
  await h.drain(60_000);
  await quick(h, phone, 'MENU', 1);
  assert.equal(records('command_ok').length, 11, 'a new minute');
  assert.deepEqual(h.env.dropped, []);
});

test('US6: the day limit is counted from the audit, so a restart changes nothing; it resets at 00:00 Malaysia time', async t => {
  const { h, addUser, records, lastTo } = await gatewaySetup(t);
  const phone = await addUser();
  await h.catalog.setSetting(null, 'ratePerDay', 3);
  h.flows.view.invalidate();
  await quick(h, phone, 'MENU', 6);
  assert.equal(records('command_ok').length, 3);
  assert.equal(lastTo(phone), messages.staff('cmdRateDay', 'en'));
  assert.equal(records('rate_limited').length, 1);
  await h.drain(10 * 60_000);
  await quick(h, phone, 'MENU', 1);
  assert.equal(records('rate_limited').length, 1, 'still the same day window, not recorded again after 2 minutes');

  // A restart: a new limiter has empty windows but reads the same day count.
  const user = await h.store.getUserByPhone(null, phone);
  const fresh = createRateLimiter({ store: h.catalog, reader: null, now: h.clock.now });
  const snapshot = await h.flows.view.snapshot();
  const after = await fresh.check({ user, command: null, snapshot });
  assert.deepEqual([after.ok, after.scope], [false, 'day']);

  // 00:00 Malaysia time is 16:00 UTC; the test clock starts at 08:00 UTC.
  h.clock.advance(9 * 60 * 60_000);
  assert.equal((await fresh.check({ user, command: null, snapshot })).ok, true);
});

test('US6: a role limit replaces the default; a command limit counts alone, and the lower applies when both are set', async t => {
  const { h, upstream, noc, addUser, grant, records, addCommand } = await gatewaySetup(t);
  await h.catalog.setSetting(null, 'ratePerMin', 2);
  const busy = await addCommand('FAST LIST', { upstreamId: upstream, pathTemplate: '/api/olt/huawei/list', ratePerMin: 5 });
  h.fetch.on('/api/olt/huawei/list', { json: ['OLT-KL-01'] });
  await grant('STAFF', busy);
  await grant('NOC', busy);

  const phone = await addUser();
  await quick(h, phone, 'FAST LIST', 6);
  assert.equal(records('command_ok').filter(r => r.command === 'FAST LIST').length, 5, 'higher than the default');
  assert.deepEqual(records('rate_limited').map(r => r.detail.scope), ['command_minute']);
  await quick(h, phone, 'MENU', 3);
  assert.equal(records('command_ok').filter(r => r.command === 'MENU').length, 2, 'the command didn\'t use up the user-wide count');
  assert.deepEqual(records('rate_limited').map(r => r.detail.scope), ['command_minute', 'minute']);

  await h.catalog.setRoleLimits(null, noc, { ratePerMin: 3, ratePerDay: null });
  h.flows.view.invalidate();
  const other = await addUser({ role: 'NOC' });
  await quick(h, other, 'FAST LIST', 4);
  assert.equal(records('command_ok').filter(r => r.actor_id !== records('command_ok')[0].actor_id && r.command === 'FAST LIST').length, 3, 'the lower of 3 and 5');
  await quick(h, other, 'MENU', 4);
  assert.equal(records('command_ok').filter(r => r.command === 'MENU').length, 2 + 3, 'the role limit replaces the default');
});

test('US6: the answer cache serves the same command and values without a call, only after the checks', async t => {
  const { h, ids, addUser, grant, send, records, lastTo } = await gatewaySetup(t);
  await h.catalog.updateCommand(null, ids.version, { cacheTtlS: 120 });
  h.flows.view.invalidate();
  const [a, b] = [await addUser(), await addUser({ role: 'NOC' })];
  await grant('STAFF', ids.version);
  await send(a, 'OLT VERSION OLT-KL-01');
  await send(a, 'olt version olt-kl-01');
  assert.equal(h.fetch.calls.length, 1, 'served from the cache');
  assert.deepEqual(records('command_ok').map(r => r.detail.cached), [false, true]);

  await send(b, 'OLT VERSION OLT-KL-01');
  assert.equal(lastTo(b), messages.staff('cmdNotAllowed', 'en'), 'a cached answer never reaches a role without the grant');
  await send(a, 'OLT VERSION OLT-PJ-02');
  assert.equal(h.fetch.calls.length, 2, 'other values');

  await h.catalog.updateCommand(null, ids.version, { descriptionEn: 'edited' });
  h.flows.view.invalidate();
  await send(a, 'OLT VERSION OLT-KL-01');
  assert.equal(h.fetch.calls.length, 3, 'an edit drops the cache');
  await h.drain(121_000);
  await send(a, 'OLT VERSION OLT-KL-01');
  assert.equal(h.fetch.calls.length, 4, 'expired');
});
