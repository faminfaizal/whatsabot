'use strict';
// T014, US1 functional test (FR-001 to FR-005, FR-031; research M1, M4): the Activity feed through GET /api/activity.
const test = require('node:test');
const assert = require('node:assert/strict');
const { monitorSetup } = require('../helpers/monitorApp');

const TOO_BROAD = 'This search is too broad. Add a filter or a shorter period.';

async function planted(t) {
  const m = await monitorSetup(t);
  const phone = await m.addUser({ name: 'Ali Bakar' });
  const u = await m.refOf(phone);
  const refs = {};
  refs.ok = await m.plant({ actor_id: u, event: 'command_ok', result: 'ok', command: 'OLT VERSION', params: { hostname: '<img src=x>' },
    upstream: String(m.upstream), http_status: 200, latency_ms: 120, detail: { ms: 120, status: 200, secret: 'sk-live-123' } });
  refs.denied = await m.plant({ actor_id: u, event: 'command_denied', result: 'denied', command: 'ONT INFO', detail: { why: 'not_allowed' } });
  refs.error = await m.plant({ actor_id: u, event: 'command_error', result: 'error', command: 'OLT LIST', upstream: String(m.upstream),
    latency_ms: 15000, detail: { why: 'timeout', ms: 15000 } });
  refs.limited = await m.plant({ actor_id: u, event: 'rate_limited', result: 'rate_limited', detail: { scope: 'minute' } });
  refs.unresolved = await m.plant({ actor_id: '-', event: 'auth_denied', result: 'denied', detail: { why: 'unresolved' } });
  refs.approver = await m.plant({ actor_type: 'approver', actor_id: 'AP-1', event: 'auth_denied', result: 'denied', detail: { why: 'not_approver' } });
  refs.test = await m.plant({ actor_type: 'admin', actor_id: 'owner', event: 'command_test_run', result: 'ok', command: 'OLT LIST' });
  refs.summary = await m.plant({ actor_type: 'system', actor_id: 'system', event: 'msg_summary', result: 'ok', detail: { kind: 'stranger', count: 4, since: '2026-12-09' } });
  return { ...m, phone, u, refs };
}

test('US1: the feed lists staff requests newest first, with every field, and leaves out approvers, test runs and summaries', async t => {
  const { get, refs, u } = await planted(t);
  const out = await get('owner', '/api/activity');
  assert.equal(out.status, 200);
  assert.deepEqual(out.json.items.map(i => i.ref), [refs.unresolved, refs.limited, refs.error, refs.denied, refs.ok]);
  assert.equal(out.json.more, false);

  const ok = out.json.items[4];
  assert.deepEqual(Object.keys(ok).sort(), ['command', 'event', 'id', 'ms', 'reason', 'ref', 'result', 'time', 'upstream', 'upstreamName', 'user', 'userName', 'values'].sort());
  assert.equal(ok.user, u);
  assert.equal(ok.userName, 'Ali Bakar');
  assert.equal(ok.command, 'OLT VERSION');
  assert.equal(ok.upstreamName, 'AMCC');
  assert.equal(ok.ms, 120);
  assert.equal(ok.result, 'ok');
  assert.match(ok.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(out.json.items[3].reason, 'not_allowed');
  assert.equal(out.json.items[2].reason, 'timeout');
  assert.equal(out.json.items[1].reason, 'minute');
  assert.equal(out.json.items[0].user, '-');
  assert.equal(out.json.items[0].userName, null, 'no name for an unresolved sender');
  assert.equal(out.json.items[0].event, 'auth_denied');
});

test('US1: no name for a purged user, text stays text, and nothing private reaches the page', async t => {
  const { get, plant, phone } = await planted(t);
  await plant({ actor_id: 'U-999', event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  const out = await get('owner', '/api/activity');
  assert.equal(out.json.items[0].user, 'U-999');
  assert.equal(out.json.items[0].userName, null);
  const text = JSON.stringify(out.json);
  assert.ok(text.includes('<img src=x>'), 'a value like markup comes back as plain data');
  assert.equal(out.json.items.find(i => i.values).values.hostname, '<img src=x>');
  for (const secret of [phone, 'S-1', 'NOC', 'sk-live-123']) assert.ok(!text.includes(secret), `${secret} must not be in the feed`);
});

test('US1: each filter alone and together returns only matches', async t => {
  const { get, refs, u } = await planted(t);
  const refsOf = async q => (await get('owner', `/api/activity?${q}`)).json.items.map(i => i.ref).sort();
  assert.deepEqual(await refsOf(`user=${u}`), [refs.ok, refs.denied, refs.error, refs.limited].sort());
  assert.deepEqual(await refsOf('user=-'), [refs.unresolved]);
  assert.deepEqual(await refsOf('command=olt%20version'), [refs.ok]);
  assert.deepEqual(await refsOf('result=denied'), [refs.denied, refs.unresolved].sort());
  assert.deepEqual(await refsOf('result=rate_limited'), [refs.limited]);
  assert.deepEqual(await refsOf(`ref=${refs.error}`), [refs.error]);
  assert.deepEqual(await refsOf(`user=${u}&result=error`), [refs.error]);
  assert.deepEqual(await refsOf(`user=${u}&command=OLT%20VERSION&result=error`), []);
});

test('US1: a bad filter is 400', async t => {
  const { get } = await planted(t);
  for (const q of ['result=bogus', 'ref=nope', 'user=%3Cscript%3E', 'command=drop%3Btable', 'result=ok&result=denied']) {
    const out = await get('owner', `/api/activity?${q}`);
    assert.equal(out.status, 400, q);
  }
});

test('US1: 150 records give 100 items and "more"', async t => {
  const m = await monitorSetup(t);
  for (let i = 0; i < 150; i++) await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  const out = await m.get('owner', '/api/activity');
  assert.equal(out.json.items.length, 100);
  assert.equal(out.json.more, true);
  assert.ok(out.json.items[0].id > out.json.items[99].id, 'newest first');
});

test('US1: a query that is too broad is 422 with its message; a down database is 503', async t => {
  const m = await planted(t);
  m.reader.timeout();
  const broad = await m.get('owner', '/api/activity');
  assert.equal(broad.status, 422);
  assert.equal(broad.json.error, TOO_BROAD);
  m.reader.down();
  const down = await m.get('owner', '/api/activity');
  assert.equal(down.status, 503);
  assert.match(down.json.error, /Try again/);
});

test('US1: owner, admin and auditor see the same items, and a stranger is refused', async t => {
  const { get } = await planted(t);
  const bodies = [];
  for (const who of ['owner', 'siti', 'carol']) {
    const out = await get(who, '/api/activity');
    assert.equal(out.status, 200, who);
    bodies.push(JSON.stringify(out.json));
  }
  assert.equal(new Set(bodies).size, 1);
  assert.equal((await get(null, '/api/activity')).status, 401);
  assert.equal((await get('nobody', '/api/activity')).status, 401);
});

test('US1: a timer-driven refresh does not renew the session, an ordinary one does', async t => {
  const { get, touches } = await planted(t);
  await get('owner', '/api/activity', { background: true });
  assert.equal(touches.at(-1).touch, false);
  await get('owner', '/api/activity');
  assert.equal(touches.at(-1).touch, true);
});

test('US1: reading the feed writes no audit record', async t => {
  const { h, get } = await planted(t);
  const before = h.env.records.length;
  await get('owner', '/api/activity');
  await get('carol', '/api/activity?result=ok');
  assert.equal(h.env.records.length, before);
});
