'use strict';
// Drives every feature 003 flow once with planted values, for the audit-content and leak-scan tests (FR-027, FR-029,
// SC-006): team changes, memberships, a send that finishes (one delivery refused at delivery), STOP / START, a cancelled
// send, refusals (too long, nobody to send to, an auditor), a send that expires after 24 h, a delivery interrupted by a
// restart, a team deletion and the retention purge. No team name, member name, staff ID, number or message text may reach
// an audit record or a log line.

const { teamsSetup } = require('./teamsApp');
const { createRetention } = require('../../lib/retention');
const { newRef } = require('../../lib/requestRef');

const DAY = 24 * 60 * 60_000;
const P = Object.freeze({
  team1: 'Planted Team Zebra', team1b: 'Planted Team Zebra Prime', team2: 'Planted Squad Otter', team3: 'Planted Empty Team',
  name1: 'Planted Person Aishah', name2: 'Planted Person Bilal', staffId1: 'PLT-90210', staffId2: 'PLT-90211',
  number1: '60123456789', number2: '60198765432',
  text: 'Planted message 8841 do not log',
});

async function driveTeams(t) {
  const s = await teamsSetup(t);
  const { h, call, addUser, addTeam, putTeams } = s;

  // Teams and memberships: create, rename, assign.
  const north = await addTeam(P.team1);
  const field = await addTeam(P.team2);
  const empty = await addTeam(P.team3);
  await call('siti', 'POST', `/api/teams/${north}`, { name: P.team1b });
  const u1 = await addUser({ phone: P.number1, name: P.name1, staffId: P.staffId1 });
  const u2 = await addUser({ phone: P.number2, name: P.name2, staffId: P.staffId2 });
  const u3 = await addUser({ phone: '60111000003', name: 'Planted Person Carol', staffId: 'PLT-3' });
  const u4 = await addUser({ phone: '60111000004', name: 'Planted Person Dan', staffId: 'PLT-4' });
  await putTeams(u1, [north, field]);
  await putTeams(u2, [north]);
  await putTeams(u3, [field]);
  await putTeams(u4, [north]);
  await putTeams(u4, [north, field]);

  // A send that finishes; one member loses access after the confirmation.
  await call('siti', 'POST', '/api/team-sends/preview', { teamIds: [north, field], text: P.text });
  await call('siti', 'POST', '/api/team-sends', { teamIds: [north, field], text: P.text });
  await h.store.setUserState(null, u4, 'suspended', h.date());
  await h.drain(60_000);

  // STOP and START from WhatsApp: a change, the same again, the list, an unknown team.
  await h.dm(P.number1, `STOP ${P.team1b}`);
  await h.dm(P.number1, `STOP ${P.team1b}`);
  await h.dm(P.number1, 'STOP');
  await h.dm(P.number1, 'STOP Planted Nowhere');
  await h.dm(P.number1, `START ${P.team1b}`);

  // A send cancelled while running.
  await call('siti', 'POST', '/api/team-sends', { teamIds: [north], text: P.text });
  await call('siti', 'POST', '/api/team-sends/2/cancel');
  await h.drain(10_000);

  // Refusals: too long, nobody to send to, an auditor's send and cancel, a cancel of a send that is over.
  await call('siti', 'POST', '/api/team-sends', { teamIds: [north], text: 'x'.repeat(1001) });
  await call('siti', 'POST', '/api/team-sends', { teamIds: [empty], text: P.text });
  await call('carol', 'POST', '/api/team-sends', { teamIds: [north], text: P.text });
  await call('carol', 'POST', '/api/team-sends/1/cancel');
  await call('carol', 'POST', '/api/teams', { name: 'Planted Sneaky Team' });
  await call('carol', 'PUT', `/api/users/${u1}/teams`, { teamIds: [empty] });
  await call('siti', 'POST', '/api/team-sends/1/cancel');

  // A send that is still waiting 24 h later ends incomplete.
  await h.flows.sender.stop();
  await call('siti', 'POST', '/api/team-sends', { teamIds: [field], text: P.text });
  h.clock.advance(25 * 60 * 60_000);
  await h.flows.teamSends.expireDue();

  // A delivery on the wire when the process died is failed as interrupted, and the send ends.
  const crashed = await h.teams.insertSend(null, { sentBy: 'siti', text: P.text, teams: [{ id: north, name: P.team1b }],
    deliveries: [{ userId: u2, teamNames: P.team1b, status: 'waiting' }], recipients: 1, skippedAtStart: 0,
    createdAt: h.date(), expiresAt: new Date(h.clock.now() + DAY) });
  await h.teams.claimNextDelivery(null, crashed, h.date());
  await h.flows.sender.start();
  await h.drain(5000);

  // Deleting a team, then the retention purge a year on.
  await call('siti', 'DELETE', `/api/teams/${field}`);
  h.clock.advance(400 * DAY);
  await createRetention({ store: h.store, teamStore: h.teams, audit: h.env.audit, transaction: h.transaction, now: h.clock.now, newRef }).purgeTeamSends();

  return { ...s, ids: { north, field, empty, u1, u2, u3, u4 } };
}

module.exports = { driveTeams, P };
