'use strict';
// T037, US5 functional test (FR-024 to FR-026; research M11): the retention view, preview and save.
const test = require('node:test');
const assert = require('node:assert/strict');
const { monitorSetup } = require('../helpers/monitorApp');

const DAY = 24 * 3_600_000;
const GENESIS = '0'.repeat(64);

const view = async (m, who = 'owner') => (await m.get(who, '/api/audit/retention')).json;
const save = (m, body, who = 'owner') => m.post(who, '/api/settings/retention', body);
const purged = (m, { deleted = 0, ago = 365 } = {}) => m.plant({ request_id: 'PURGE', actor_type: 'system', actor_id: 'system', event: 'audit_purged', result: 'ok',
  detail: { deleted, cutoff: new Date(m.h.clock.now() + 1000 - ago * DAY).toISOString(), boundary_prev_hash: GENESIS } });
// One record that is 201 days old and one that is new.
async function withOldRecord(t) {
  const m = await monitorSetup(t);
  await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  m.h.clock.advance(201 * DAY);
  await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  return m;
}

test('US5: with no stored value the period is 365 days', async t => {
  const m = await monitorSetup(t);
  const v = await view(m);
  assert.equal(v.days, 365);
  assert.equal(v.lastPurge, null);
  assert.equal(v.pending, null);
  assert.equal(v.stale, false);
  assert.match(v.nextPurgeAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('US5: the last purge comes from the newest audit_purged', async t => {
  const m = await monitorSetup(t);
  await purged(m, { deleted: 4, ago: 400 });
  m.h.clock.advance(DAY);
  await purged(m, { deleted: 7, ago: 365 });
  const v = await view(m);
  assert.equal(v.lastPurge.deleted, 7);
  assert.equal(v.lastPurge.daysUsed, 365);
  assert.match(v.lastPurge.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(v.stale, false);
});

test('US5: the view is stale when the last purge is over 48 hours old or the scheduler reports a failed run', async t => {
  const m = await monitorSetup(t);
  await purged(m);
  assert.equal((await view(m)).stale, false);
  m.h.clock.advance(49 * 3_600_000);
  assert.equal((await view(m)).stale, true, 'no purge in 48 hours');
  const n = await monitorSetup(t);
  await purged(n);
  n.scheduler.set({ lastFailedAt: n.h.clock.now() });
  const v = await view(n);
  assert.equal(v.stale, true);
  assert.match(v.lastFailedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('US5: a preview counts the records older than the period and writes nothing', async t => {
  const m = await withOldRecord(t);
  const before = m.h.env.records.length;
  const out = await m.post('siti', '/api/settings/retention/preview', { days: 200 });
  assert.equal(out.status, 200);
  assert.equal(out.json.days, 200);
  assert.equal(out.json.wouldRemove, 1);
  assert.match(out.json.nextPurgeAt, /^\d{4}-/);
  assert.equal((await m.post('owner', '/api/settings/retention/preview', { days: 400 })).json.wouldRemove, 0);
  assert.equal(m.h.env.records.length, before);
  assert.equal((await view(m)).days, 365, 'nothing saved');
});

test('US5: an auditor can read the view but not preview or save; the refused save is recorded', async t => {
  const m = await withOldRecord(t);
  assert.equal((await m.get('carol', '/api/audit/retention')).status, 200);
  const before = m.h.env.records.length;
  const preview = await m.post('carol', '/api/settings/retention/preview', { days: 200 });
  assert.equal(preview.status, 403);
  assert.equal(m.h.env.records.length, before, 'a refused preview is not recorded');
  const out = await save(m, { days: 200, confirm: true }, 'carol');
  assert.equal(out.status, 403);
  const [rec] = m.h.events('setting_changed');
  assert.equal(rec.result, 'denied');
  assert.equal(rec.detail.why, 'not_allowed');
  assert.equal(rec.target, 'audit_retention_days');
  assert.equal(rec.actor_id, 'carol');
  assert.equal((await view(m)).days, 365);
});

test('US5: a value that is not a whole number from 90 to 3650 is 400, and nothing changes', async t => {
  const m = await monitorSetup(t);
  for (const days of [60, 89, 3651, 4000, 'abc', '365', 365.5, null, -1, true, [365]]) {
    assert.equal((await save(m, { days })).status, 400, JSON.stringify(days));
    assert.equal((await m.post('owner', '/api/settings/retention/preview', { days })).status, 400, `preview ${JSON.stringify(days)}`);
  }
  assert.equal((await save(m, {})).status, 400);
  assert.equal((await view(m)).days, 365);
  assert.equal(m.h.events('setting_changed').length, 0);
});

test('US5: a shorter period needs a confirmation the server enforces', async t => {
  const m = await withOldRecord(t);
  const out = await save(m, { days: 200 });
  assert.equal(out.status, 409);
  assert.equal(out.json.wouldRemove, 1);
  assert.match(out.json.nextPurgeAt, /^\d{4}-/);
  assert.equal((await view(m)).days, 365, 'nothing saved');
  assert.equal(m.h.events('setting_changed').length, 0, 'no record');
  assert.equal((await save(m, { days: 200, confirm: 'yes' })).status, 409, 'only true confirms');
});

test('US5: with the confirmation it is saved and recorded once; nothing is removed, and "pending" shows', async t => {
  const m = await withOldRecord(t);
  const count = m.h.env.records.length;
  const out = await save(m, { days: 200, confirm: true }, 'siti');
  assert.equal(out.status, 200);
  const records = m.h.events('setting_changed');
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].detail, { from: 365, to: 200 });
  assert.equal(records[0].actor_id, 'siti', 'the admin\'s username, no name');
  assert.equal(records[0].target, 'audit_retention_days');
  assert.equal(m.h.env.records.length, count + 1, 'no record was removed');
  const v = await view(m);
  assert.equal(v.days, 200);
  assert.deepEqual(Object.keys(v.pending).sort(), ['at', 'days']);
  assert.equal(v.pending.days, 200, 'no purge has run yet and one would remove a record');
  assert.equal(v.pending.at, v.nextPurgeAt);
});

test('US5: after a purge used 365 days, a shorter saved period is pending and an equal or longer one is not', async t => {
  const m = await monitorSetup(t);
  await purged(m, { ago: 365 });
  await save(m, { days: 200, confirm: true });
  assert.equal((await view(m)).pending.days, 200);
  await save(m, { days: 365 });
  assert.equal((await view(m)).pending, null);
});

test('US5: with no purge yet and nothing old enough to remove, a shorter period is not pending', async t => {
  const m = await monitorSetup(t);
  await m.plant({ event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  assert.equal((await save(m, { days: 200 })).status, 409, 'it is still a shortening: it needs the confirmation');
  assert.equal((await save(m, { days: 200, confirm: true })).status, 200);
  assert.equal((await view(m)).pending, null);
});

test('US5: a longer period saves without a confirmation', async t => {
  const m = await monitorSetup(t);
  const out = await save(m, { days: 730 });
  assert.equal(out.status, 200);
  assert.equal((await view(m)).days, 730);
  assert.deepEqual(m.h.events('setting_changed').at(-1).detail, { from: 365, to: 730 });
});

test('US5: two saves in a row: the last wins and both are recorded', async t => {
  const m = await monitorSetup(t);
  await save(m, { days: 500 });
  await save(m, { days: 400, confirm: true });
  assert.equal((await view(m)).days, 400);
  assert.deepEqual(m.h.events('setting_changed').map(r => r.detail), [{ from: 365, to: 500 }, { from: 500, to: 400 }]);
});

test('US5: the save touches only the audit retention setting (the other purge periods keep their own)', async t => {
  const m = await monitorSetup(t);
  await m.h.env.store.setSetting(null, 'audit_retention_days', '400', new Date(m.h.clock.now()));
  await assert.rejects(() => m.h.env.store.setSetting(null, 'registration_expiry_hours', '1', new Date(m.h.clock.now())));
  await save(m, { days: 500 });
  assert.equal(await m.h.env.store.getSetting(null, 'audit_retention_days'), '500');
  assert.equal(await m.h.env.store.getSetting(null, 'registration_expiry_hours'), null);
});

test('US5: a stranger can do nothing', async t => {
  const m = await monitorSetup(t);
  assert.equal((await m.get(null, '/api/audit/retention')).status, 401);
  assert.equal((await save(m, { days: 500 }, null)).status, 401);
  assert.equal((await m.post(null, '/api/settings/retention/preview', { days: 500 })).status, 401);
});
