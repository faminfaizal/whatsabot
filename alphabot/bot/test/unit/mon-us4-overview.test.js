'use strict';
// T028, US4 functional test (FR-017 to FR-023; research M8): GET /api/overview.
const test = require('node:test');
const assert = require('node:assert/strict');
const { monitorSetup } = require('../helpers/monitorApp');
const { createOverviewService } = require('../../lib/monitor/overviewService');

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 20, 8, 0, 0);            // 16:00 on 20 Nov in Malaysia
const MIDNIGHT_MYT = Date.UTC(2026, 10, 19, 16, 0, 0);  // 00:00 on 20 Nov in Malaysia

// Plants the records of one day and returns the time of every staff record (for the hourly buckets).
async function plantDay(m) {
  const times = [];
  const staff = async rec => { await m.plant(rec); times.push(m.h.clock.now()); };
  const up = String(m.upstream);

  m.h.clock.set(MIDNIGHT_MYT - 3000);                                   // just before 00:00 Malaysia: yesterday
  await staff({ event: 'command_ok', result: 'ok', command: 'OLT LIST', upstream: up });
  await staff({ event: 'command_ok', result: 'ok', command: 'OLT LIST', upstream: up });
  const yesterday = times.length;
  m.h.clock.set(MIDNIGHT_MYT - 1000);                                   // this one lands on 00:00:00 Malaysia: today
  await staff({ event: 'command_ok', result: 'ok', command: 'OLT VERSION', upstream: up });

  m.h.clock.set(Date.UTC(2026, 10, 20, 5, 30, 0));
  await staff({ event: 'command_ok', result: 'ok', command: 'OLT VERSION', upstream: up });
  await staff({ event: 'command_ok', result: 'ok', command: 'OLT LIST', upstream: up });
  await staff({ event: 'command_ok', result: 'ok', command: 'MENU' });                      // no upstream: not in the error rate
  await staff({ event: 'command_error', result: 'error', command: 'ONT INFO', upstream: up, detail: { why: 'timeout' } });
  await staff({ event: 'command_denied', result: 'denied', command: 'ONT INFO', detail: { why: 'not_allowed' } });
  await staff({ actor_id: '-', event: 'auth_denied', result: 'denied', detail: { why: 'unresolved' } });
  await staff({ event: 'rate_limited', result: 'rate_limited', detail: { scope: 'minute' } });
  await m.plant({ actor_type: 'approver', actor_id: 'AP-1', event: 'auth_denied', result: 'denied', detail: { why: 'not_approver' } });
  await m.plant({ actor_type: 'admin', actor_id: 'owner', event: 'command_test_run', result: 'ok', command: 'OLT LIST' });
  m.h.clock.set(NOW);
  return { times, yesterday };
}

test('US4: today\'s figures equal the counts over the same records', async t => {
  const m = await monitorSetup(t);
  const { times, yesterday } = await plantDay(m);
  const out = await m.get('owner', '/api/overview');
  assert.equal(out.status, 200);
  const o = out.json;
  assert.deepEqual(Object.keys(o).sort(), ['db', 'generatedAt', 'hourly', 'limits', 'today', 'upstreams', 'wa']);
  assert.equal(o.today.total, 8, 'ok 4, error 1, denied 2, rate limited 1; the approver and the test run are not staff requests');
  assert.deepEqual(o.today.byResult, { ok: 4, error: 1, denied: 2, rate_limited: 1 });
  assert.equal(o.today.refused, 2, 'a refused command plus an unresolved sender; not the approver');
  assert.equal(o.today.rateLimited, 1);
  assert.equal(o.today.errorRate, 1 / 4, 'MENU has no upstream, so it is not in the denominator');
  assert.ok(o.today.top.length <= 5);
  assert.deepEqual(o.today.top[0], { command: 'OLT VERSION', count: 2 });
  assert.equal(o.generatedAt, new Date(NOW).toISOString());

  assert.equal(o.hourly.length, 24);
  const first = Math.floor(NOW / HOUR) * HOUR - 23 * HOUR;
  assert.equal(o.hourly[0].hourStart, new Date(first).toISOString());
  assert.equal(o.hourly[23].hourStart, new Date(first + 23 * HOUR).toISOString());
  const expected = Array(24).fill(0);
  for (const ts of times) { const i = Math.floor((ts - first) / HOUR); if (i >= 0 && i < 24) expected[i] += 1; }
  assert.deepEqual(o.hourly.map(b => b.count), expected);
  assert.equal(o.hourly.reduce((n, b) => n + b.count, 0), times.length, 'yesterday evening is still inside the 24 hours');
  assert.equal(yesterday, 2);
});

test('US4: records either side of 00:00 Malaysia time fall on the right day', async t => {
  const m = await monitorSetup(t);
  await plantDay(m);
  const o = (await m.get('owner', '/api/overview')).json;
  assert.equal(o.today.byResult.ok + o.today.byResult.error + o.today.byResult.denied + o.today.byResult.rate_limited, o.today.total);
  assert.equal(o.today.top.find(c => c.command === 'OLT LIST').count, 1, 'the two before midnight are not counted today');
});

test('US4: an empty day gives zeros and no error rate', async t => {
  const m = await monitorSetup(t);
  const o = (await m.get('owner', '/api/overview')).json;
  assert.equal(o.today.total, 0);
  assert.deepEqual(o.today.byResult, { ok: 0, error: 0, denied: 0, rate_limited: 0 });
  assert.equal(o.today.errorRate, null);
  assert.deepEqual(o.today.top, []);
  assert.equal(o.hourly.length, 24);
  assert.ok(o.hourly.every(b => b.count === 0));
});

test('US4: the figures are reused for 30 seconds and recomputed after', async t => {
  const m = await monitorSetup(t);
  m.h.clock.set(NOW);
  await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST', upstream: String(m.upstream) });
  const first = (await m.get('owner', '/api/overview')).json;
  assert.equal(first.today.total, 1);
  await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST', upstream: String(m.upstream) });
  assert.equal((await m.get('siti', '/api/overview')).json.today.total, 1, 'reused');
  m.h.clock.advance(31_000);
  const later = (await m.get('carol', '/api/overview')).json;
  assert.equal(later.today.total, 2, 'recomputed');
  assert.notEqual(later.generatedAt, first.generatedAt);
});

test('US4: a restart changes nothing: new services over the same records give the same figures', async t => {
  const m = await monitorSetup(t);
  await plantDay(m);
  const before = (await m.get('owner', '/api/overview')).json;
  const fresh = createOverviewService({ query: m.reader, reader: {}, wa: m.h.wa, health: m.h.flows.health, now: m.h.clock.now, log: m.h.cap.log,
    setTimer: m.h.timers.setTimer, clearTimer: m.h.timers.clearTimer });
  const after = await fresh.get();
  assert.deepEqual(after.today, before.today);
  assert.deepEqual(after.hourly, before.hourly);
});

test('US4: the Overview shows the current command limits and today\'s team sends against their cap', async t => {
  const m = await monitorSetup(t);
  const h = m.h;
  // Defaults first: 10 a minute, 150 a day, 10 team sends a day, none sent.
  let o = (await m.get('carol', '/api/overview')).json;
  assert.deepEqual(o.limits, { commandsPerMin: 10, commandsPerDay: 150, teamSendsPerDay: 10, teamSendsToday: 0 });

  // Changed on the Settings tab, and two team sends today (one yesterday, which doesn't count).
  await h.catalog.setSetting(null, 'ratePerMin', 7);
  await h.catalog.setSetting(null, 'ratePerDay', 90);
  await h.store.setRegSetting(null, 'teamSendsPerDay', 4, h.date());
  h.clock.set(NOW);
  const send = createdAt => h.teams.insertSend(null, { sentBy: 'siti', text: 'x', recipients: 0, skippedAtStart: 0, createdAt: new Date(createdAt),
    expiresAt: new Date(createdAt + 24 * HOUR), teams: [], deliveries: [] });
  await send(MIDNIGHT_MYT - HOUR);
  await send(MIDNIGHT_MYT + HOUR);
  await send(NOW - HOUR);
  h.clock.advance(31_000);   // past the 30 s cache
  o = (await m.get('siti', '/api/overview')).json;
  assert.deepEqual(o.limits, { commandsPerMin: 7, commandsPerDay: 90, teamSendsPerDay: 4, teamSendsToday: 2 });
  assert.ok(!JSON.stringify(o.limits).includes('siti'), 'numbers only');
});

test('US4: WhatsApp mirrors the link status with the number masked', async t => {
  const m = await monitorSetup(t);
  const o = (await m.get('owner', '/api/overview')).json;
  assert.deepEqual(o.wa, JSON.parse(JSON.stringify(m.h.wa.status())));
  assert.equal(o.wa.status, 'connected');
  assert.match(String(o.wa.number), /•/);
  assert.ok(!JSON.stringify(o).includes('6011'), 'no full phone number');
});

test('US4: the database turns unhealthy when it can\'t answer, and the rest still loads', async t => {
  const m = await monitorSetup(t);
  assert.equal((await m.get('owner', '/api/overview')).json.db.healthy, true);
  m.reader.down();
  const out = await m.get('owner', '/api/overview');
  assert.equal(out.status, 200);
  assert.equal(out.json.db.healthy, false);
  assert.equal(out.json.today, null);
  assert.equal(out.json.hourly, null);
  assert.equal(out.json.wa.status, 'connected');
});

test('US4: owner, admin and auditor get the same body; a stranger gets nothing', async t => {
  const m = await monitorSetup(t);
  await plantDay(m);
  await m.get('owner', '/api/overview');
  await m.h.flows.health.idle();
  const bodies = [];
  for (const who of ['owner', 'siti', 'carol']) bodies.push(JSON.stringify((await m.get(who, '/api/overview')).json));
  assert.equal(new Set(bodies).size, 1);
  assert.equal((await m.get(null, '/api/overview')).status, 401);
});

test('US4: opening the Overview writes no audit record about the viewer', async t => {
  const m = await monitorSetup(t);
  await m.get('owner', '/api/overview');
  await m.h.flows.health.idle();
  assert.deepEqual(m.h.env.records.filter(r => r.actor_type === 'admin'), []);
});

test('US4: People today lists each known user\'s requests today, busiest first, with names and no phone numbers', async t => {
  const m = await monitorSetup(t);
  const ali = await m.refOf(await m.addUser({ name: 'Ali Bakar' }));
  const mei = await m.refOf(await m.addUser({ name: 'Mei Ling' }));
  const up = String(m.upstream);

  m.h.clock.set(MIDNIGHT_MYT - 5000);                                  // yesterday: not counted
  await m.plant({ actor_id: mei, event: 'command_ok', result: 'ok', command: 'OLT LIST', upstream: up });
  m.h.clock.set(Date.UTC(2026, 10, 20, 2, 0, 0));
  await m.plant({ actor_id: ali, event: 'command_ok', result: 'ok', command: 'OLT LIST', upstream: up });
  await m.plant({ actor_id: ali, event: 'command_error', result: 'error', command: 'ONT INFO', upstream: up, detail: { why: 'timeout' } });
  await m.plant({ actor_id: ali, event: 'command_denied', result: 'denied', command: 'ONT INFO', detail: { why: 'not_allowed' } });
  await m.plant({ actor_id: ali, event: 'rate_limited', result: 'rate_limited', detail: { scope: 'minute' } });
  const aliLast = m.h.clock.now();
  await m.plant({ actor_id: mei, event: 'command_ok', result: 'ok', command: 'MENU' });
  const meiLast = m.h.clock.now();
  await m.plant({ actor_id: '-', event: 'auth_denied', result: 'denied', detail: { why: 'unresolved' } });   // unknown sender
  await m.plant({ actor_type: 'admin', actor_id: 'owner', event: 'command_test_run', result: 'ok', command: 'OLT LIST' });
  m.h.clock.set(NOW);

  const o = (await m.get('carol', '/api/overview')).json;
  assert.deepEqual(o.today.users, [
    { user: ali, userName: 'Ali Bakar', total: 4, ok: 1, error: 1, refused: 1, rateLimited: 1, lastAt: new Date(aliLast).toISOString() },
    { user: mei, userName: 'Mei Ling', total: 1, ok: 1, error: 0, refused: 0, rateLimited: 0, lastAt: new Date(meiLast).toISOString() },
  ]);
  assert.equal(o.today.usersMore, false);
  assert.equal(o.today.users.reduce((n, u) => n + u.total, 0), o.today.total - 1, 'everything but the unknown sender');
  assert.ok(!JSON.stringify(o).includes('6011'), 'no phone numbers');
});

test('US4: People today shows at most 50 people and says when there are more', async t => {
  const m = await monitorSetup(t);
  m.h.clock.set(Date.UTC(2026, 10, 20, 1, 0, 0));
  for (let i = 1; i <= 51; i++) {
    for (let k = 0; k < (i === 51 ? 3 : 1); k++) await m.plant({ actor_id: `U-${900 + i}`, event: 'command_ok', result: 'ok', command: 'MENU' });
  }
  m.h.clock.set(NOW);
  const o = (await m.get('owner', '/api/overview')).json;
  assert.equal(o.today.users.length, 50);
  assert.equal(o.today.usersMore, true);
  assert.deepEqual(o.today.users[0], { user: 'U-951', userName: null, total: 3, ok: 3, error: 0, refused: 0, rateLimited: 0,
    lastAt: o.today.users[0].lastAt }, 'the busiest first; a user with no name keeps the ref only');
  assert.equal(o.today.users[1].user, 'U-950', 'ties: the most recent first');
});
