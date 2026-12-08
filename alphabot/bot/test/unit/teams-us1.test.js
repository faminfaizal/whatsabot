'use strict';
// T011, US1 functional test (FR-001 to FR-004): create, rename and delete teams through HTTP with the fakes; the audit
// records carry ids only; an auditor sees names and counts and nothing else.
const test = require('node:test');
const assert = require('node:assert/strict');
const { teamsSetup, rec } = require('../helpers/teamsApp');

test('US1: teams are created, renamed and deleted, with audit records that name no team', async t => {
  const { h, call, addUser } = await teamsSetup(t);
  const events = () => h.events('team_changed').map(rec);

  // Create: 201 with the id, 0 members, one record (target T-id, no name).
  const created = await call('siti', 'POST', '/api/teams', { name: '  NOC   North ' });
  assert.equal(created.status, 201);
  const north = created.json.id;
  assert.deepEqual(events(), [['admin', 'siti', `T-${north}`, 'ok', { change: 'created' }]]);
  assert.deepEqual((await call('siti', 'GET', '/api/teams')).json.items, [{ id: north, name: 'NOC North', members: 0 }], 'trimmed, inner spaces collapsed');

  // A duplicate in another case → 409; the names must be 2 to 40 letters, digits, spaces or hyphens → 400.
  assert.equal((await call('siti', 'POST', '/api/teams', { name: 'noc north' })).status, 409);
  for (const bad of ['a', 'x'.repeat(41), 'bad_name', 'Ops!', '', '   ', 7, null]) {
    assert.equal((await call('siti', 'POST', '/api/teams', { name: bad })).status, 400, `name ${JSON.stringify(bad)}`);
  }
  assert.equal((await call('siti', 'POST', '/api/teams', 'not an object')).status, 400);
  assert.equal(events().length, 1, 'refused names write no record');

  const field = (await call('owner', 'POST', '/api/teams', { name: 'Field-Ops 2' })).json.id;
  assert.deepEqual((await call('siti', 'GET', '/api/teams')).json.items.map(i => i.name), ['Field-Ops 2', 'NOC North'], 'sorted by name');

  // Rename: 200 and a record; renaming to the same name changes nothing; a name taken by another team → 409.
  assert.equal((await call('siti', 'POST', `/api/teams/${north}`, { name: 'NOC Utara' })).status, 200);
  assert.deepEqual(events().at(-1), ['admin', 'siti', `T-${north}`, 'ok', { change: 'renamed' }]);
  const before = events().length;
  assert.equal((await call('siti', 'POST', `/api/teams/${north}`, { name: 'NOC Utara' })).status, 200);
  assert.equal(events().length, before, 'the same name is not a change');
  assert.equal((await call('siti', 'POST', `/api/teams/${north}`, { name: 'field-ops 2' })).status, 409);
  assert.equal((await call('siti', 'POST', '/api/teams/999', { name: 'Nobody Here' })).status, 404);
  assert.equal((await call('siti', 'POST', '/api/teams/abc', { name: 'Nobody Here' })).status, 404);

  // Delete a team with 3 members: the memberships go, the users stay (FR-002).
  const people = [];
  for (const [phone, name] of [['60111000001', 'Ali Bakar'], ['60111000002', 'Siti Aminah'], ['60111000003', 'Badrul Hisham']]) {
    const id = await addUser({ phone, name });
    await h.teams.setUserTeams(null, id, [north], h.date());
    people.push(id);
  }
  assert.equal((await call('siti', 'GET', '/api/teams')).json.items.find(i => i.id === north).members, 3);
  const gone = await call('siti', 'DELETE', `/api/teams/${north}`);
  assert.deepEqual([gone.status, gone.json], [200, { membersRemoved: 3 }]);
  assert.deepEqual(events().at(-1), ['admin', 'siti', `T-${north}`, 'ok', { change: 'deleted', members: 3 }]);
  for (const id of people) assert.ok(await h.store.getUserById(null, id), 'the user is untouched');
  assert.deepEqual(await h.teams.teamsOfUser(null, people[0]), []);
  assert.equal((await call('siti', 'DELETE', `/api/teams/${north}`)).status, 404);

  assert.deepEqual(h.env.dropped, [], 'no audit detail key was dropped');
  assert.ok(!JSON.stringify(h.env.records).includes('NOC'), 'no record names a team');
  assert.ok(!JSON.stringify(h.env.records).includes('Field'), 'no record names a team');
  assert.ok(field);
});

test('US1: an auditor reads names and counts only, and every change is refused and recorded', async t => {
  const { h, call, addTeam, addUser } = await teamsSetup(t);
  const team = await addTeam('NOC North');
  await h.teams.setUserTeams(null, await addUser({ phone: '60111000001', name: 'Ali Bakar' }), [team], h.date());
  const before = h.events('team_changed').length;

  assert.deepEqual((await call('carol', 'GET', '/api/teams')).json.items, [{ id: team, name: 'NOC North', members: 1 }]);
  assert.equal((await call('carol', 'POST', '/api/teams', { name: 'Sneaky' })).status, 403);
  assert.equal((await call('carol', 'POST', `/api/teams/${team}`, { name: 'Sneaky' })).status, 403);
  assert.equal((await call('carol', 'DELETE', `/api/teams/${team}`)).status, 403);
  assert.equal((await call('carol', 'GET', `/api/teams/${team}/members`)).status, 403, 'members are for owners and admins');
  assert.deepEqual(h.events('team_changed').slice(before).map(rec), [
    ['admin', 'carol', null, 'denied', { why: 'not_allowed' }],
    ['admin', 'carol', `T-${team}`, 'denied', { why: 'not_allowed' }],
    ['admin', 'carol', `T-${team}`, 'denied', { why: 'not_allowed' }],
  ], 'one denied record per refused change; a refused read is not recorded');
  assert.equal((await call('siti', 'GET', '/api/teams')).json.items.length, 1, 'nothing changed');

  const members = await call('siti', 'GET', `/api/teams/${team}/members`);
  assert.deepEqual(members.json.items.map(m => [m.name, m.number, m.state, m.optedOut]), [['Ali Bakar', '+60111000001', 'active', false]]);
  assert.equal((await call('siti', 'GET', '/api/teams/999/members')).status, 404);
  assert.equal((await call(null, 'GET', '/api/teams')).status, 401);
});
