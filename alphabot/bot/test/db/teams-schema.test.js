'use strict';
// T002: migration 006 (data-model.md teams, user_teams, team_sends, team_send_teams, team_deliveries, the guard row),
// as alphabot_app.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');

let pool;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

let seq = 0;
const tag = () => `${process.pid % 100000}-${++seq}`;
const NOW = new Date('2026-12-08T08:00:00.000Z');
const LATER = new Date('2026-12-09T08:00:00.000Z');

async function newTeam(name = `Team ${tag()}`) {
  const [r] = await pool.execute('INSERT INTO alphabot.teams (name, created_at, updated_at) VALUES (?, ?, ?)', [name, NOW, NOW]);
  return Number(r.insertId);
}

async function newUser() {
  const [[staff]] = await pool.execute("SELECT id FROM alphabot.roles WHERE name = 'STAFF'");
  const phone = `6018${String(process.pid % 10000).padStart(4, '0')}${String(++seq).padStart(3, '0')}`;
  const [r] = await pool.execute(
    `INSERT INTO alphabot.users (phone, name, staff_id, department, lang, role_id, state, created_at, updated_at)
     VALUES (?, 'Test Name', 'S-1', 'NOC', 'en', ?, 'active', ?, ?)`, [phone, staff.id, NOW, NOW]);
  return Number(r.insertId);
}

async function newSend() {
  const [r] = await pool.execute(
    `INSERT INTO alphabot.team_sends (sent_by, text, status, recipients, skipped_at_start, created_at, expires_at)
     VALUES ('siti', 'hello', 'waiting', 1, 0, ?, ?)`, [NOW, LATER]);
  return Number(r.insertId);
}

test('migration 006 applies on top of 005, and a second run skips it', async () => {
  const out = [];
  assert.equal(await h.runMigrateAgain(line => out.push(line)), 0);
  assert.ok(out.includes('skip 006_teams'), out.join('\n'));
  assert.equal(out.at(-1), 'ok');
});

test('teams.name is unique ignoring case', async () => {
  const name = `NOC ${tag()}`;
  await newTeam(name);
  await assert.rejects(newTeam(name.toLowerCase()), e => e.code === 'ER_DUP_ENTRY');
});

test('user_teams: one row per user and team; deleting a team or a user removes its rows', async () => {
  const [a, b] = [await newTeam(), await newTeam()];
  const [u, v] = [await newUser(), await newUser()];
  const add = (user, team) => pool.execute('INSERT INTO alphabot.user_teams (user_id, team_id, created_at) VALUES (?, ?, ?)', [user, team, NOW]);
  await add(u, a);
  await add(u, b);
  await add(v, a);
  await assert.rejects(add(u, a), e => e.code === 'ER_DUP_ENTRY');
  const count = async (col, id) => Number((await pool.execute(`SELECT COUNT(*) AS n FROM alphabot.user_teams WHERE ${col} = ?`, [id]))[0][0].n);

  await pool.execute('DELETE FROM alphabot.teams WHERE id = ?', [a]);
  assert.equal(await count('team_id', a), 0, 'the team\'s memberships went with it');
  assert.equal(await count('user_id', u), 1, 'the other membership stays');
  assert.equal(await count('user_id', v), 0);

  await pool.execute('DELETE FROM alphabot.users WHERE id = ?', [u]);
  assert.equal(await count('team_id', b), 0, 'deleting the user removes its memberships');
});

test('team_deliveries: one delivery per person per send', async () => {
  const send = await newSend();
  const user = await newUser();
  const add = () => pool.execute(
    "INSERT INTO alphabot.team_deliveries (send_id, user_id, team_names, status, updated_at) VALUES (?, ?, 'NOC', 'waiting', ?)",
    [send, user, NOW]);
  await add();
  await assert.rejects(add(), e => e.code === 'ER_DUP_ENTRY');
});

test('team_send_teams keeps the team name after the team is deleted; deleting a send removes its rows', async () => {
  const team = await newTeam(`Gone ${tag()}`);
  const send = await newSend();
  const user = await newUser();
  await pool.execute('INSERT INTO alphabot.team_send_teams (send_id, team_id, team_name) VALUES (?, ?, ?)', [send, team, 'Gone']);
  await pool.execute(
    "INSERT INTO alphabot.team_deliveries (send_id, user_id, team_names, status, updated_at) VALUES (?, ?, 'Gone', 'sent', ?)",
    [send, user, NOW]);
  await pool.execute('DELETE FROM alphabot.teams WHERE id = ?', [team]);
  const [kept] = await pool.execute('SELECT team_name FROM alphabot.team_send_teams WHERE send_id = ?', [send]);
  assert.deepEqual(kept.map(r => r.team_name), ['Gone']);

  await pool.execute('DELETE FROM alphabot.team_sends WHERE id = ?', [send]);
  const [[t]] = await pool.execute('SELECT COUNT(*) AS n FROM alphabot.team_send_teams WHERE send_id = ?', [send]);
  const [[d]] = await pool.execute('SELECT COUNT(*) AS n FROM alphabot.team_deliveries WHERE send_id = ?', [send]);
  assert.deepEqual([Number(t.n), Number(d.n)], [0, 0]);
});

test('the team_send_guard settings row exists, empty', async () => {
  const [rows] = await pool.execute("SELECT value FROM alphabot.settings WHERE name = 'team_send_guard'");
  assert.deepEqual(rows.map(r => r.value), ['']);
});
