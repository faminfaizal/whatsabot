'use strict';
// T007: migration 007 (specs/004-command-gateway/data-model.md) against real MySQL as alphabot_app: unique keys, cascades,
// the RESTRICT on upstreams, the 500-item list limit under concurrent adds, the day-count query through the audit index,
// the settings rows and the roles columns.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { withTransaction } = require('../../lib/db');
const { createAudit } = require('../../lib/audit');
const { catalogStore } = require('../../lib/gateway/catalogStore');
const { newRef } = require('../../lib/requestRef');

let pool;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

let seq = 0;
const tag = () => `${process.pid % 100000}-${++seq}`;
const NOW = new Date('2026-12-09T08:00:00.000Z');
const tx = fn => withTransaction(pool, fn);

const newUpstream = (name = `U ${tag()}`) => tx(t => catalogStore.insertUpstream(t, { name, baseUrl: 'http://10.49.39.144:5505' }, NOW));
const commandFields = upstreamId => ({ upstreamId, pathTemplate: '/api/olt/huawei/{hostname}/version', descriptionEn: 'en', descriptionMs: 'ms',
  example: 'OLT VERSION X', params: [{ name: 'hostname', in: 'path', type: 'name', label_en: 'OLT', label_ms: 'OLT' }], output: { format: 'kv' } });
const newCommand = async upstreamId => tx(t => catalogStore.insertCommand(t, commandFields(upstreamId), NOW));
const staffId = async () => Number((await pool.execute("SELECT id FROM alphabot.roles WHERE name = 'STAFF'"))[0][0].id);

test('migration 007 applies on top of 006, and a second run skips it', async () => {
  const out = [];
  assert.equal(await h.runMigrateAgain(line => out.push(line)), 0);
  assert.ok(out.includes('skip 007_commands'), out.join('\n'));
  assert.equal(out.at(-1), 'ok');
});

test('the four settings rows exist with their defaults and the roles limit columns start NULL', async () => {
  assert.deepEqual(await catalogStore.getSettings(pool), { ratePerMin: 10, ratePerDay: 150, seedVersion: 0, allowIface: false });
  assert.deepEqual(await catalogStore.getRoleLimits(pool, await staffId()), { ratePerMin: null, ratePerDay: null });
});

test('upstreams.name is unique ignoring case; an upstream with commands cannot be deleted', async () => {
  const name = `AMCC ${tag()}`;
  const id = await newUpstream(name);
  await assert.rejects(newUpstream(name.toLowerCase()), e => e.code === 'ER_DUP_ENTRY');
  await newCommand(id);
  await assert.rejects(tx(t => catalogStore.deleteUpstream(t, id)), e => e.code === 'ER_ROW_IS_REFERENCED_2');
});

test('a command keeps its JSON and its version is bumped on each edit', async () => {
  const id = await newCommand(await newUpstream());
  const before = await catalogStore.getCommand(pool, id);
  assert.deepEqual(before.params, commandFields(0).params);
  assert.deepEqual(before.output, { format: 'kv' });
  assert.equal(before.version, 1);
  assert.equal(before.timeoutS, 15);
  await tx(t => catalogStore.updateCommand(t, id, { liveDevice: true, timeoutS: 60 }, NOW));
  const after = await catalogStore.getCommand(pool, id);
  assert.deepEqual([after.liveDevice, after.timeoutS, after.version], [true, 60, 2]);
});

test('keywords are unique across commands and aliases; deleting a command removes its keywords and grants', async () => {
  const upstream = await newUpstream();
  const [a, b] = [await newCommand(upstream), await newCommand(upstream)];
  const word = `K${process.pid % 100000}X`;
  await tx(t => catalogStore.setKeywords(t, a, [{ keyword: word, isPrimary: true }, { keyword: `${word} AL`, isPrimary: false }]));
  await assert.rejects(tx(t => catalogStore.setKeywords(t, b, [{ keyword: `${word} AL`, isPrimary: true }])), e => e.code === 'ER_DUP_ENTRY');
  await assert.rejects(tx(t => catalogStore.setKeywords(t, b, [{ keyword: word.toLowerCase(), isPrimary: true }])), e => e.code === 'ER_DUP_ENTRY');
  assert.equal(await catalogStore.findKeyword(pool, word), a);
  const role = await staffId();
  assert.equal(await tx(t => catalogStore.addGrants(t, role, [a])), 1);
  assert.equal(await tx(t => catalogStore.addGrants(t, role, [a])), 0, 'a grant is one row');
  await tx(t => catalogStore.deleteCommand(t, a));
  assert.equal(await catalogStore.findKeyword(pool, word), null);
  assert.equal((await catalogStore.listGrants(pool)).filter(g => g.commandId === a).length, 0);
});

test('value lists: unique name ignoring case, one row per value, cascade, and a locked 500-item limit', async () => {
  const name = `HOSTS ${tag()}`;
  const id = await tx(t => catalogStore.insertValueList(t, name, NOW));
  await assert.rejects(tx(t => catalogStore.insertValueList(t, name.toLowerCase(), NOW)), e => e.code === 'ER_DUP_ENTRY');
  await tx(t => catalogStore.addItems(t, id, ['sw-1']));
  assert.equal(await tx(t => catalogStore.addItems(t, id, ['SW-1', 'sw-2'])), 1, 'values differ only by case once');

  // 499 items already there; two admins adding 2 each at once: the row lock lets only one stay within 500.
  await tx(t => catalogStore.addItems(t, id, Array.from({ length: 497 }, (_, i) => `h-${i}`)));
  assert.equal(await catalogStore.countItems(pool, id), 499);
  const add = values => tx(async t => {
    await catalogStore.getValueList(t, id, { forUpdate: true });
    if (await catalogStore.countItems(t, id) + values.length > 500) return false;
    await catalogStore.addItems(t, id, values);
    return true;
  });
  const results = await Promise.all([add(['x-1']), add(['y-1'])]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal(await catalogStore.countItems(pool, id), 500);
  await tx(t => catalogStore.deleteValueList(t, id));
  assert.deepEqual(await catalogStore.listItems(pool, id), []);
});

test('the day count reads the command records of one user since a time, filtered by command, using ix_audit_event_ts', async () => {
  const audit = createAudit();
  const actor = `U-${900000 + (process.pid % 1000)}`;
  const append = (event, result, command, actorId = actor) => tx(t => audit.append(t, { request_id: newRef('Q'), actor_type: 'user', actor_id: actorId,
    event, target: null, result, command, detail: event === 'rate_limited' ? { scope: 'minute' } : null }));
  const since = new Date(Date.now() - 60_000);
  await append('command_ok', 'ok', 'OLT VERSION');
  await append('command_error', 'error', 'OLT VERSION');
  await append('command_denied', 'denied', 'ONT INFO');
  await append('command_ok', 'ok', 'MENU');
  await append('rate_limited', 'rate_limited', 'OLT VERSION');
  await append('command_ok', 'ok', 'OLT VERSION', `${actor}1`);
  assert.equal(await catalogStore.countCommandEvents(pool, { actorId: actor, since }), 4, 'rate_limited and other users do not count');
  assert.equal(await catalogStore.countCommandEvents(pool, { actorId: actor, since, command: 'OLT VERSION' }), 2);
  assert.equal(await catalogStore.countCommandEvents(pool, { actorId: actor, since, exclude: ['OLT VERSION', 'ONT INFO'] }), 1);
  assert.equal(await catalogStore.countCommandEvents(pool, { actorId: actor, since: new Date(Date.now() + 60_000) }), 0);
  const [plan] = await pool.execute(`EXPLAIN SELECT COUNT(*) FROM alphabot_audit.audit_log
    WHERE event IN ('command_ok','command_error','command_denied') AND ts >= ? AND actor_id = ?`, [since, actor]);
  assert.ok(plan.some(r => String(r.possible_keys || '').includes('ix_audit_event_ts')), JSON.stringify(plan));
});
