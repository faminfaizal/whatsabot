'use strict';
// T026 (FR-021; research T4): the daily send limit under a race, against real MySQL as alphabot_app. Two confirmations of
// the 10th send at the same moment: exactly one succeeds, because confirming locks the settings.team_send_guard row. The
// day starts at 00:00 Malaysia time (UTC+8). The service's clock is set to 2030, so no other test's rows count.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { withTransaction } = require('../../lib/db');
const { createAudit } = require('../../lib/audit');
const { teamStore } = require('../../lib/teamStore');
const { createTeamSendService } = require('../../lib/teamSendService');
const { newRef } = require('../../lib/requestRef');

let pool;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

const NOON_MYT = Date.UTC(2030, 0, 15, 4, 0, 0);           // 12:00 on 2030-01-15, Malaysia time
const MIDNIGHT_MYT = Date.UTC(2030, 0, 15, 16, 0, 0);      // 00:00 on 2030-01-16, Malaysia time
const quiet = { info() {}, warn() {}, error() {} };
const service = now => createTeamSendService({ store: teamStore, audit: createAudit(), transaction: fn => withTransaction(pool, fn),
  reader: pool, now: () => now, log: quiet });
const actor = name => ({ username: name, ref: newRef('A') });

test('two confirmations of the 10th send at the same moment: exactly one succeeds; the day resets at 00:00 Malaysia time', async () => {
  const tag = `${process.pid % 100000}`;
  const [r] = await pool.execute('INSERT INTO alphabot.teams (name, created_at, updated_at) VALUES (?, ?, ?)', [`Limit ${tag}`, new Date(NOON_MYT), new Date(NOON_MYT)]);
  const team = Number(r.insertId);
  const [[staff]] = await pool.execute("SELECT id FROM alphabot.roles WHERE name = 'STAFF'");
  const [u] = await pool.execute(`INSERT INTO alphabot.users (phone, name, staff_id, department, lang, role_id, state, created_at, updated_at)
    VALUES (?, 'Limit Test', 'S-1', 'NOC', 'en', ?, 'active', ?, ?)`, [`6017${tag.padStart(7, '0')}`, staff.id, new Date(NOON_MYT), new Date(NOON_MYT)]);
  await pool.execute('INSERT INTO alphabot.user_teams (user_id, team_id, created_at) VALUES (?, ?, ?)', [u.insertId, team, new Date(NOON_MYT)]);

  // Nine sends already confirmed earlier that Malaysia day (03:00 UTC is 11:00 MYT).
  for (let i = 0; i < 9; i++) {
    await withTransaction(pool, tx => teamStore.insertSend(tx, { sentBy: 'seed', text: 'earlier', teams: [], deliveries: [],
      recipients: 1, skippedAtStart: 0, createdAt: new Date(NOON_MYT - 3_600_000), expiresAt: new Date(NOON_MYT + 86_400_000) }));
  }

  const svc = service(NOON_MYT);
  const results = await Promise.all([svc.confirm(actor('siti'), [team], 'first'), svc.confirm(actor('omar'), [team], 'second')]);
  const ok = results.filter(x => x.ok);
  const refused = results.filter(x => !x.ok);
  assert.equal(ok.length, 1, 'exactly one of the two got the 10th send');
  assert.equal(refused.length, 1);
  assert.deepEqual([refused[0].code, refused[0].nextAt.toISOString()], ['daily_limit', '2030-01-15T16:00:00.000Z']);
  const [[count]] = await pool.execute('SELECT COUNT(*) AS n FROM alphabot.team_sends WHERE created_at >= ? AND created_at < ?',
    [new Date(Date.UTC(2030, 0, 14, 16, 0, 0)), new Date(MIDNIGHT_MYT)]);
  assert.equal(Number(count.n), 10);

  // One second before 00:00 MYT it is still the same day; at 00:00 the count starts again.
  assert.equal((await service(MIDNIGHT_MYT - 1000).confirm(actor('siti'), [team], 'late')).code, 'daily_limit');
  const next = await service(MIDNIGHT_MYT).confirm(actor('siti'), [team], 'new day');
  assert.equal(next.ok, true);
  assert.equal(await withTransaction(pool, tx => teamStore.countSendsSince(tx, new Date(MIDNIGHT_MYT))), 1);
});
