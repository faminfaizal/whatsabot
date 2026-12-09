'use strict';
// T018, US2 functional test (FR-010 to FR-013; research M5, M7): audit search, one record, and the integrity check.
const test = require('node:test');
const assert = require('node:assert/strict');
const { monitorSetup } = require('../helpers/monitorApp');
const { EVENTS } = require('../../lib/audit');

const HOUR = 3_600_000;
const myDate = ms => new Date(ms + 8 * HOUR).toISOString().slice(0, 10);

async function mixed(t) {
  const m = await monitorSetup(t);
  const phone = await m.addUser({ name: 'Ali Bakar' });
  const u = await m.refOf(phone);
  const day1 = m.h.clock.now();
  const refs = {};
  refs.ok = await m.plant({ actor_id: u, event: 'command_ok', result: 'ok', command: 'OLT VERSION', target: u, upstream: String(m.upstream),
    http_status: 200, latency_ms: 80, bytes: 120, detail: { sha256: 'a'.repeat(64), ms: 80, status: 200 } });
  refs.setting = await m.plant({ actor_type: 'admin', actor_id: 'siti', event: 'setting_changed', result: 'ok', target: 'audit_retention_days', detail: { from: 365, to: 400 } });
  refs.denied = await m.plant({ actor_id: u, event: 'command_denied', result: 'denied', command: 'ONT INFO', detail: { why: 'not_allowed' } });
  refs.purge = await m.plant({ request_id: 'PURGE', actor_type: 'system', actor_id: 'system', event: 'audit_purged', result: 'ok',
    detail: { deleted: 0, cutoff: new Date(day1 - 365 * 24 * HOUR).toISOString(), boundary_prev_hash: '0'.repeat(64) } });
  m.h.clock.advance(2 * 24 * HOUR);
  refs.late = await m.plant({ actor_id: u, event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  return { ...m, phone, u, refs, day1, day3: m.h.clock.now() };
}
const refsOf = async (m, q, who = 'owner') => (await m.get(who, `/api/audit?${q}`)).json.items.map(i => i.request_id).sort();

test('US2: the event list has every audited event', async t => {
  const m = await monitorSetup(t);
  const out = await m.get('owner', '/api/audit/events');
  assert.equal(out.status, 200);
  assert.deepEqual(out.json.items, Object.keys(EVENTS).sort());
});

test('US2: each filter narrows the search, alone and together', async t => {
  const m = await mixed(t);
  const { refs, u } = m;
  assert.equal((await m.get('owner', '/api/audit')).json.items.length, 5);
  assert.deepEqual(await refsOf(m, 'event=setting_changed'), [refs.setting]);
  assert.deepEqual(await refsOf(m, 'actor=siti'), [refs.setting]);
  assert.deepEqual(await refsOf(m, 'actor=SITI'), [refs.setting], 'a username is not case sensitive');
  assert.deepEqual(await refsOf(m, `actor=${u}`), [refs.ok, refs.denied, refs.late].sort());
  assert.deepEqual(await refsOf(m, 'actor=system'), [refs.purge]);
  assert.deepEqual(await refsOf(m, 'result=denied'), [refs.denied]);
  assert.deepEqual(await refsOf(m, 'target=audit_retention_days'), [refs.setting]);
  assert.deepEqual(await refsOf(m, `target=${u}`), [refs.ok]);
  assert.deepEqual(await refsOf(m, `ref=${refs.denied}`), [refs.denied]);
  assert.deepEqual(await refsOf(m, 'ref=PURGE'), [refs.purge]);
  assert.deepEqual(await refsOf(m, `actor=${u}&result=ok`), [refs.ok, refs.late].sort());
  assert.deepEqual(await refsOf(m, `actor=${u}&result=ok&event=command_denied`), []);
});

test('US2: the period is in Malaysia dates, both ends included', async t => {
  const m = await mixed(t);
  const { refs, day1, day3 } = m;
  assert.deepEqual(await refsOf(m, `from=${myDate(day1)}&to=${myDate(day1)}`), [refs.ok, refs.setting, refs.denied, refs.purge].sort());
  assert.deepEqual(await refsOf(m, `from=${myDate(day3)}`), [refs.late]);
  assert.deepEqual(await refsOf(m, `to=${myDate(day1)}`), [refs.ok, refs.setting, refs.denied, refs.purge].sort());
  assert.equal((await m.get('owner', `/api/audit?from=${myDate(day3)}&to=${myDate(day1)}`)).status, 400, 'from after to');
  for (const bad of ['from=2026-13-40', 'from=yesterday', 'to=2026-02-30']) assert.equal((await m.get('owner', `/api/audit?${bad}`)).status, 400, bad);
});

test('US2: bad filters are 400', async t => {
  const m = await mixed(t);
  for (const q of ['result=bogus', 'event=drop_table', 'ref=nope', 'target=%3Cx%3E', 'before=abc', 'actor=a%20b', 'event=command_ok&event=command_error']) {
    assert.equal((await m.get('owner', `/api/audit?${q}`)).status, 400, q);
  }
});

test('US2: 120 matches come back as pages of 50, 50 and 20 through "next"', async t => {
  const m = await monitorSetup(t);
  for (let i = 0; i < 120; i++) await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  const seen = [];
  let before = '';
  const sizes = [];
  for (let page = 0; page < 5; page++) {
    const out = await m.get('owner', `/api/audit?event=command_ok${before}`);
    assert.equal(out.status, 200);
    sizes.push(out.json.items.length);
    seen.push(...out.json.items.map(i => i.id));
    if (out.json.next === null) break;
    before = `&before=${out.json.next}`;
  }
  assert.deepEqual(sizes, [50, 50, 20]);
  assert.equal(new Set(seen).size, 120, 'no record twice');
  assert.deepEqual(seen, [...seen].sort((a, b) => b - a), 'newest first');
});

test('US2: a record shows every column, the hashes, and the names next to U- refs', async t => {
  const m = await mixed(t);
  const found = (await m.get('owner', '/api/audit?event=command_ok')).json.items.find(i => i.request_id === m.refs.ok);
  const out = await m.get('carol', `/api/audit/${found.id}`);
  assert.equal(out.status, 200);
  const r = out.json;
  for (const key of ['id', 'ts', 'request_id', 'actor_type', 'actor_id', 'event', 'target', 'client_ip', 'command', 'params', 'upstream',
    'http_status', 'latency_ms', 'bytes', 'result', 'detail', 'prev_hash', 'hash', 'actorName', 'targetName', 'upstreamName']) {
    assert.ok(key in r, `${key} is shown`);
  }
  assert.equal(r.actorName, 'Ali Bakar');
  assert.equal(r.targetName, 'Ali Bakar');
  assert.equal(r.upstreamName, 'AMCC');
  assert.match(r.hash, /^[0-9a-f]{64}$/);
  assert.match(r.prev_hash, /^[0-9a-f]{64}$/);
  assert.equal(r.detail.sha256, 'a'.repeat(64));
  assert.equal(r.http_status, 200);
  for (const id of ['99999', '0', 'abc', '1.5', '-1']) assert.equal((await m.get('owner', `/api/audit/${id}`)).status, 404, id);
});

test('US2: searching and opening records write no audit record, and a stranger is refused', async t => {
  const m = await mixed(t);
  const before = m.h.env.records.length;
  await m.get('owner', '/api/audit?event=command_ok');
  await m.get('carol', '/api/audit/1');
  await m.get('siti', '/api/audit/events');
  assert.equal(m.h.env.records.length, before);
  assert.equal((await m.get(null, '/api/audit')).status, 401);
  assert.equal((await m.get(null, '/api/audit/1')).status, 401);
});

test('US2: a search that is too broad is 422', async t => {
  const m = await mixed(t);
  m.reader.timeout();
  const out = await m.get('owner', '/api/audit');
  assert.equal(out.status, 422);
  assert.match(out.json.error, /too broad/);
});

// ---- the integrity check ----

test('check: a started check runs once at a time and ends intact, with one audit_verified record naming who ran it', async t => {
  const m = await mixed(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  m.reader.duringVerify(() => gate);
  const first = await m.post('owner', '/api/audit/verify');
  assert.equal(first.status, 202);
  assert.equal(first.json.state, 'running');
  assert.equal((await m.post('siti', '/api/audit/verify')).status, 409, 'a second start while one runs');
  const running = await m.get('owner', '/api/audit/verify');
  assert.equal(running.json.state, 'running');

  release();
  await m.monitor.audits.idle();
  const done = await m.get('owner', '/api/audit/verify');
  assert.equal(done.json.state, 'done');
  assert.equal(done.json.status, 'intact');
  assert.equal(done.json.rows, 5);
  assert.match(done.json.from, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(done.json.to, /^\d{4}-\d{2}-\d{2}T/);
  const records = m.h.events('audit_verified');
  assert.equal(records.length, 1);
  assert.equal(records[0].result, 'ok');
  assert.equal(records[0].actor_id, 'owner');
  assert.equal(records[0].detail.status, 'intact');
  assert.equal(records[0].detail.rows, 5);
});

test('check: one stored row edited afterwards is found, by id, and recorded as an error', async t => {
  const m = await mixed(t);
  m.reader.tamper(3, { result: 'ok' });
  assert.equal((await m.post('carol', '/api/audit/verify')).status, 202, 'an auditor may run the check');
  await m.monitor.audits.idle();
  const out = await m.get('carol', '/api/audit/verify');
  assert.equal(out.json.status, 'broken');
  assert.equal(out.json.firstBadId, 3);
  assert.ok(['link', 'content'].includes(out.json.reason));
  const [rec] = m.h.events('audit_verified');
  assert.equal(rec.result, 'error');
  assert.equal(rec.detail.status, 'broken');
  assert.equal(rec.detail.first_bad_id, 3);
});

test('check: a purge anchor written during the walk is never reported as broken', async t => {
  const m = await mixed(t);
  m.reader.tamper(3, { result: 'ok' });
  let once = false;
  m.reader.duringVerify(async () => {
    if (once) return;
    once = true;
    await m.plant({ request_id: 'PURGE', actor_type: 'system', actor_id: 'system', event: 'audit_purged', result: 'ok',
      detail: { deleted: 1, cutoff: new Date(m.h.clock.now()).toISOString(), boundary_prev_hash: '0'.repeat(64) } });
  });
  await m.post('owner', '/api/audit/verify');
  await m.monitor.audits.idle();
  const out = await m.get('owner', '/api/audit/verify');
  assert.equal(out.json.status, 'changed');
  assert.equal(out.json.firstBadId, undefined);
  const [rec] = m.h.events('audit_verified');
  assert.equal(rec.result, 'error');
  assert.equal(rec.detail.status, 'changed');
  assert.equal(rec.detail.first_bad_id, undefined);
});

test('check: when the log can\'t be read the result is "unavailable", and it is recorded', async t => {
  const m = await mixed(t);
  m.reader.down();
  await m.post('owner', '/api/audit/verify');
  await m.monitor.audits.idle();
  const out = await m.get('owner', '/api/audit/verify');
  assert.equal(out.json.status, 'unavailable');
  const [rec] = m.h.events('audit_verified');
  assert.equal(rec.result, 'error');
  assert.equal(rec.detail.status, 'unavailable');
});

test('check: after a check ended another can start, and before any check the status is idle', async t => {
  const m = await mixed(t);
  assert.equal((await m.get('owner', '/api/audit/verify')).json.state, 'idle');
  assert.equal((await m.post('owner', '/api/audit/verify')).status, 202);
  await m.monitor.audits.idle();
  assert.equal((await m.post('owner', '/api/audit/verify')).status, 202);
  await m.monitor.audits.idle();
  assert.equal(m.h.events('audit_verified').length, 2);
});
