'use strict';
// T029 (FR-009, FR-030; research T10): the team retention jobs on back-dated rows in real MySQL, as alphabot_app.
// Deliveries go 90 days after their send ended, sends 365 days after; a purged revoked user's memberships go with them.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { withTransaction } = require('../../lib/db');
const { createAudit } = require('../../lib/audit');
const { registrationStore } = require('../../lib/registrationStore');
const { teamStore } = require('../../lib/teamStore');
const { createRetention } = require('../../lib/retention');
const { newRef } = require('../../lib/requestRef');

const DAY = 24 * 60 * 60_000;
let pool;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

let seq = 0;
const ago = days => new Date(Date.now() - days * DAY);
const retention = () => createRetention({ store: registrationStore, teamStore, audit: createAudit(), transaction: fn => withTransaction(pool, fn), newRef });

async function newUser(state = 'active', revokedDaysAgo = null) {
  const [[staff]] = await pool.execute("SELECT id FROM alphabot.roles WHERE name = 'STAFF'");
  const [r] = await pool.execute(`INSERT INTO alphabot.users (phone, name, staff_id, department, lang, role_id, state, revoked_at, created_at, updated_at)
    VALUES (?, 'Old Person', 'S-1', 'NOC', 'en', ?, ?, ?, ?, ?)`,
  [`6016${String(process.pid % 10000).padStart(4, '0')}${String(++seq).padStart(3, '0')}`, staff.id, state,
    revokedDaysAgo === null ? null : ago(revokedDaysAgo), ago(500), ago(500)]);
  return Number(r.insertId);
}

// A send that ended `endedDaysAgo` days ago, with one delivery to a fresh user.
async function endedSend(endedDaysAgo) {
  const user = await newUser();
  const id = await withTransaction(pool, tx => teamStore.insertSend(tx, { sentBy: 'seed', text: 'old', teams: [{ id: 1, name: 'Old' }],
    deliveries: [{ userId: user, teamNames: 'Old', status: 'waiting' }], recipients: 1, skippedAtStart: 0,
    createdAt: ago(endedDaysAgo + 1), expiresAt: ago(endedDaysAgo - 1) }));
  await pool.execute("UPDATE alphabot.team_sends SET status = 'finished', ended_at = ? WHERE id = ?", [ago(endedDaysAgo), id]);
  await pool.execute("UPDATE alphabot.team_deliveries SET status = 'sent' WHERE send_id = ?", [id]);
  return id;
}
const count = async (table, sendId) => Number((await pool.execute(`SELECT COUNT(*) AS n FROM alphabot.${table} WHERE send_id = ?`, [sendId]))[0][0].n);

test('deliveries go 90 days after the send ended, the send and its teams 365 days after; a purge writes one record', async () => {
  const recent = await endedSend(30);
  const mid = await endedSend(100);
  const old = await endedSend(400);
  const running = await withTransaction(pool, tx => teamStore.insertSend(tx, { sentBy: 'seed', text: 'live', teams: [{ id: 1, name: 'Old' }], deliveries: [],
    recipients: 0, skippedAtStart: 0, createdAt: ago(500), expiresAt: ago(499) }));

  const removed = await retention().purgeTeamSends();
  assert.equal(removed, 3, 'the deliveries of the 100- and 400-day sends, and the 400-day send');
  assert.deepEqual([await count('team_deliveries', recent), await count('team_send_teams', recent)], [1, 1], 'a recent send is whole');
  assert.deepEqual([await count('team_deliveries', mid), await count('team_send_teams', mid)], [0, 1], 'deliveries gone, the send kept');
  assert.deepEqual([await count('team_deliveries', old), await count('team_send_teams', old)], [0, 0]);
  assert.equal(await count('team_send_teams', running), 1, 'a send that never ended is not purged');
  const [gone] = await pool.execute('SELECT id FROM alphabot.team_sends WHERE id = ?', [old]);
  assert.equal(gone.length, 0, 'the 400-day send is gone');

  const [last] = await pool.execute("SELECT actor_id, target, result, detail FROM alphabot_audit.audit_log WHERE event = 'team_sends_purged' ORDER BY id DESC LIMIT 1");
  assert.equal(last[0].actor_id, 'system');
  assert.equal(last[0].target, null);
  assert.equal(typeof last[0].detail === 'string' ? JSON.parse(last[0].detail).count : last[0].detail.count, 1);
  assert.equal(await retention().purgeTeamSends(), 0, 'nothing left to purge, no record');
});

test('a purged revoked user\'s team memberships go with their details; an active user\'s stay', async () => {
  const [t] = await pool.execute('INSERT INTO alphabot.teams (name, created_at, updated_at) VALUES (?, ?, ?)', [`Ret ${process.pid % 100000}`, ago(1), ago(1)]);
  const team = Number(t.insertId);
  const revoked = await newUser('revoked', 400);
  const active = await newUser();
  for (const u of [revoked, active]) await pool.execute('INSERT INTO alphabot.user_teams (user_id, team_id, created_at) VALUES (?, ?, ?)', [u, team, ago(1)]);

  await retention().purgeUsers();
  const members = async () => (await pool.execute('SELECT user_id FROM alphabot.user_teams WHERE team_id = ?', [team]))[0].map(r => Number(r.user_id));
  assert.deepEqual(await members(), [active]);
  const [[purged]] = await pool.execute('SELECT phone, purged_at FROM alphabot.users WHERE id = ?', [revoked]);
  assert.equal(purged.phone, null);
  assert.ok(purged.purged_at);
});
