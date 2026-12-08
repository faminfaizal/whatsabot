'use strict';
// T015, US2 functional test (FR-005 to FR-008, FR-024): a user's teams are set as a complete set through HTTP; the Users
// list shows them (stopped ones marked) and filters by team; every change is audited with T- ids only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { teamsSetup, rec } = require('../helpers/teamsApp');

test('US2: set a user\'s teams, remove one, filter the Users list, with audit records of ids only', async t => {
  const { h, call, addUser, addTeam, putTeams } = await teamsSetup(t);
  const [north, field, empty] = [await addTeam('NOC North'), await addTeam('Field Ops'), await addTeam('Empty Team')];
  const ali = await addUser({ phone: '60111000001', name: 'Ali Bakar' });
  const siti = await addUser({ phone: '60111000002', name: 'Siti Aminah' });
  const susp = await addUser({ phone: '60111000003', name: 'Badrul Hisham', state: 'suspended' });
  const events = () => h.events('user_teams_changed').map(rec);

  // Two teams for one user, one for another; a suspended user can be assigned too (FR-007).
  let out = await putTeams(ali, [north, field]);
  assert.deepEqual([out.status, out.json], [200, { added: [north, field], removed: [] }]);
  assert.deepEqual(events(), [['admin', 'siti', `U-${ali}`, 'ok', { added: `T-${north},T-${field}` }]]);
  assert.equal((await putTeams(siti, [north])).status, 200);
  assert.equal((await putTeams(susp, [field])).status, 200);

  // The complete set: [field] removes north; the same set again changes nothing and writes nothing.
  out = await putTeams(ali, [field]);
  assert.deepEqual([out.status, out.json], [200, { added: [], removed: [north] }]);
  assert.deepEqual(events().at(-1), ['admin', 'siti', `U-${ali}`, 'ok', { removed: `T-${north}` }]);
  const n = events().length;
  out = await putTeams(ali, [field, field]);
  assert.deepEqual([out.status, out.json], [200, { added: [], removed: [] }]);
  assert.equal(events().length, n, 'no change, no record');

  // Bad requests: an unknown team, a bad list, an unknown user; none writes a record.
  assert.equal((await putTeams(ali, [field, 999])).status, 400);
  assert.equal((await putTeams(ali, 'north')).status, 400);
  assert.equal((await putTeams(ali, [0])).status, 400);
  assert.equal((await putTeams(ali, Array.from({ length: 51 }, (_, i) => i + 1))).status, 400);
  assert.equal((await putTeams(9999, [field])).status, 404);
  assert.equal((await call('siti', 'PUT', '/api/users/abc/teams', { teamIds: [] })).status, 404);
  assert.equal(events().length, n);
  assert.deepEqual((await h.teams.teamsOfUser(null, ali)).map(x => x.teamId), [field], 'a refused request changed nothing');

  // The list: each user carries their teams; ?teamId= keeps members only (FR-006).
  const list = await call('siti', 'GET', '/api/users');
  assert.deepEqual(list.json.items.map(i => [i.id, i.teams.map(x => x.name)]),
    [[ali, ['Field Ops']], [siti, ['NOC North']], [susp, ['Field Ops']]]);
  assert.deepEqual((await call('siti', 'GET', `/api/users?teamId=${field}`)).json.items.map(i => i.id), [ali, susp]);
  assert.deepEqual((await call('siti', 'GET', `/api/users?teamId=${north}`)).json.items.map(i => i.id), [siti]);
  assert.deepEqual((await call('siti', 'GET', `/api/users?teamId=${empty}`)).json.items, []);
  assert.equal((await call('siti', 'GET', '/api/users?teamId=abc')).status, 400);

  // The Teams tab's counts follow (FR-008), and a stopped team is marked on the user (FR-024a).
  assert.deepEqual((await call('siti', 'GET', '/api/teams')).json.items.map(i => [i.name, i.members]),
    [['Empty Team', 0], ['Field Ops', 2], ['NOC North', 1]]);
  await h.teams.setOptOut(null, siti, north, true, h.date());
  assert.deepEqual((await call('siti', 'GET', `/api/users?teamId=${north}`)).json.items[0].teams, [{ id: north, name: 'NOC North', optedOut: true }]);
  // Leaving the team clears the stop (data-model.md user_teams.opted_out_at): joining again starts clean.
  await putTeams(siti, []);
  await putTeams(siti, [north]);
  assert.equal((await call('siti', 'GET', `/api/users?teamId=${north}`)).json.items[0].teams[0].optedOut, false);

  assert.deepEqual(h.env.dropped, []);
  assert.ok(!JSON.stringify(h.env.records).includes('Ali'), 'no record names a user');
});

test('US2: an auditor can\'t change or read memberships, and the refusal is recorded', async t => {
  const { h, call, addUser, addTeam } = await teamsSetup(t);
  const team = await addTeam('NOC North');
  const ali = await addUser({ phone: '60111000001', name: 'Ali Bakar' });

  const out = await call('carol', 'PUT', `/api/users/${ali}/teams`, { teamIds: [team] });
  assert.equal(out.status, 403);
  assert.deepEqual(h.events('user_teams_changed').map(rec), [['admin', 'carol', `U-${ali}`, 'denied', { why: 'not_allowed' }]]);
  assert.deepEqual(await h.teams.teamsOfUser(null, ali), []);
  assert.equal((await call('carol', 'GET', '/api/users')).status, 403, 'the Users list is for owners and admins');
});
