'use strict';
// T020 (research T2, T8, T9; FR-017, FR-018): the invariants the functional test can't reach cheaply. A delivery is never
// sent twice, a restart never resends a delivery that was on the wire, the connection dropping pauses the loop, a send
// older than 24 h ends incomplete, and every outgoing team message passes through redact().
const test = require('node:test');
const assert = require('node:assert/strict');
const { teamsSetup, rec } = require('../helpers/teamsApp');
const { createTeamSender } = require('../../lib/wa/teamSender');
const { settle } = require('../helpers/fakeTimers');

const HOUR = 60 * 60_000;

// Two or three people in one team and a send of 'text' to them, written straight into the fake store. The harness's own
// sender is stopped, so nothing is delivered until the test starts one.
async function scene(t, { people = 3, text = 'Maintenance at 22:00' } = {}) {
  const s = await teamsSetup(t);
  const { h, addUser, addTeam } = s;
  await h.flows.sender.stop();
  const team = await addTeam('NOC North');
  const users = [];
  for (let i = 0; i < people; i++) {
    const id = await addUser({ phone: `6011100000${i}`, name: `Person ${i}` });
    await h.teams.setUserTeams(null, id, [team], h.date());
    users.push(id);
  }
  const makeSend = async (statuses = users.map(() => 'waiting'), body = text) => h.teams.insertSend(null, {
    sentBy: 'siti', text: body, teams: [{ id: team, name: 'NOC North' }], recipients: users.length, skippedAtStart: 0,
    createdAt: h.date(), expiresAt: new Date(h.clock.now() + 24 * HOUR),
    deliveries: users.map((userId, i) => ({ userId, teamNames: 'NOC North', status: statuses[i] })) });
  const sender = opts => createTeamSender({ store: h.teams, userStore: h.store, audit: h.env.audit, transaction: h.transaction,
    reader: null, now: h.clock.now, log: h.cap.log, ...opts });
  return { ...s, team, users, makeSend, sender };
}

test('a delivery left sending by a crash is failed as interrupted on start and never sent; the rest still go', async t => {
  const { h, users, makeSend, sender } = await scene(t, { people: 2 });
  const id = await makeSend();
  await h.teams.claimNextDelivery(null, id, h.date());   // the process died with this one on the wire
  assert.equal(h.deliveriesOf(id)[0].status, 'sending');

  const sent = [];
  const s = sender({ send: async (to, text) => { sent.push([to, text]); return { ok: true }; } });
  await s.start();
  await settle();
  await s.stop();

  assert.deepEqual(h.deliveriesOf(id).map(d => [d.userId, d.status, d.reason]), [[users[0], 'failed', 'interrupted'], [users[1], 'sent', null]]);
  assert.deepEqual(sent.map(x => x[0]), ['60111000001@s.whatsapp.net'], 'the interrupted person was not messaged again');
  assert.deepEqual(h.events('team_message_delivered').map(rec), [
    ['system', 'system', `U-${users[0]}`, 'error', { send: `TS-${id}`, why: 'interrupted' }],
    ['system', 'system', `U-${users[1]}`, 'ok', { send: `TS-${id}` }],
  ]);
  assert.deepEqual(h.events('team_message_ended').map(r => r.detail), [{ status: 'finished', sent: 1, failed: 1, skipped: 0 }]);

  // Starting again (another restart) sends nothing more.
  const again = sender({ send: async (to, text) => { sent.push([to, text]); return { ok: true }; } });
  await again.start();
  await settle();
  await again.stop();
  assert.equal(sent.length, 1);
});

test('the loop idles while disconnected, resumes when kicked, and a dropped connection mid-send never duplicates a delivery', async t => {
  const { h, makeSend, sender } = await scene(t, { people: 3 });
  const id = await makeSend();
  const state = { connected: false };
  const sent = [];
  const s = sender({
    isConnected: () => state.connected,
    send: async (to, text) => {
      sent.push(to);
      if (sent.length === 1) state.connected = false;   // the connection drops right after the first message
      return { ok: true };
    },
  });
  await s.start();
  await settle();
  assert.deepEqual(sent, [], 'nothing is sent while disconnected');
  assert.deepEqual(h.deliveriesOf(id).map(d => d.status), ['waiting', 'waiting', 'waiting']);

  state.connected = true;
  await Promise.all([s.kick(), s.kick(), s.kick()]);   // three triggers at once are one loop
  assert.equal(sent.length, 1, 'paused after the connection dropped');
  assert.deepEqual(h.deliveriesOf(id).map(d => d.status), ['sent', 'waiting', 'waiting']);

  state.connected = true;
  await s.kick();
  await settle();
  assert.equal(sent.length, 3);
  assert.equal(new Set(sent).size, 3, 'each person exactly once');
  assert.deepEqual(h.deliveriesOf(id).map(d => d.status), ['sent', 'sent', 'sent']);
  assert.equal(h.teamSends()[0].status, 'finished');
  await s.stop();
});

test('a failed WhatsApp send is recorded as failed (send_failed), not retried, and the send still ends', async t => {
  const { h, users, makeSend, sender } = await scene(t, { people: 2 });
  const id = await makeSend();
  let n = 0;
  const s = sender({ send: async () => (++n === 1 ? { ok: false, why: 'failed' } : { ok: true }) });
  await s.start();
  await settle();
  await s.stop();
  assert.equal(n, 2, 'one attempt each');
  assert.match(h.cap.text(), new RegExp(`team send TS-${id}: a delivery was not sent \\(failed\\)`), 'the log says why');
  assert.equal(h.cap.text().match(/a delivery was not sent/g).length, 1, 'only the failed one');
  assert.deepEqual(h.deliveriesOf(id).map(d => [d.userId, d.status, d.reason]), [[users[0], 'failed', 'send_failed'], [users[1], 'sent', null]]);
  assert.deepEqual(h.events('team_message_delivered').map(r => [r.result, r.detail.why || null]), [['error', 'send_failed'], ['ok', null]]);
  assert.deepEqual(h.events('team_message_ended').map(r => r.detail), [{ status: 'finished', sent: 1, failed: 1, skipped: 0 }]);
});

test('a send still waiting 24 h after confirmation ends incomplete; its waiting deliveries fail as expired, each recorded', async t => {
  const { h, users, makeSend } = await scene(t, { people: 3 });
  const id = await makeSend(['waiting', 'waiting', 'sending']);
  h.clock.advance(23 * HOUR);
  assert.equal(await h.flows.teamSends.expireDue(), 0, 'not yet');
  h.clock.advance(HOUR + 1000);
  assert.equal(await h.flows.teamSends.expireDue(), 1);

  assert.equal(h.teamSends()[0].status, 'incomplete');
  assert.deepEqual(h.deliveriesOf(id).map(d => [d.status, d.reason]), [['failed', 'expired'], ['failed', 'expired'], ['failed', 'interrupted']]);
  assert.deepEqual(h.events('team_message_delivered').map(r => [r.target, r.result, r.detail.why]).sort(), [
    [`U-${users[0]}`, 'error', 'expired'], [`U-${users[1]}`, 'error', 'expired'], [`U-${users[2]}`, 'error', 'interrupted'],
  ].sort());
  assert.deepEqual(h.events('team_message_ended').map(rec), [['system', 'system', `TS-${id}`, 'ok', { status: 'incomplete', sent: 0, failed: 3, skipped: 0 }]]);
  assert.equal(h.fb.sent.length, 0);
  assert.equal(await h.flows.teamSends.expireDue(), 0, 'an ended send is not ended twice');
});

test('every outgoing team message, header and text, passes through the injected redact function (constitution II)', async t => {
  const { makeSend, sender } = await scene(t, { people: 1 });
  await makeSend(undefined, 'Call 0123456789 about SECRET-42');
  const sent = [];
  const s = sender({ redact: text => text.replace(/SECRET-\d+|0123456789/g, '[redacted]'), send: async (to, text) => { sent.push(text); return { ok: true }; } });
  await s.start();
  await settle();
  await s.stop();
  assert.deepEqual(sent, ['[AlphaBot · NOC North]\nCall [redacted] about [redacted]']);
});

test('a person who left every chosen team, or stopped it, or lost access after the confirmation is skipped, not messaged', async t => {
  const { h, users, makeSend, sender, team } = await scene(t, { people: 3 });
  const id = await makeSend();
  await h.teams.setUserTeams(null, users[0], [], h.date());               // taken out of the team
  await h.teams.setOptOut(null, users[1], team, true, h.date());           // stopped it
  await h.store.setUserState(null, users[2], 'revoked', h.date());         // lost access
  const sent = [];
  const s = sender({ send: async (to, text) => { sent.push(text); return { ok: true }; } });
  await s.start();
  await settle();
  await s.stop();
  assert.deepEqual(sent, []);
  assert.deepEqual(h.deliveriesOf(id).map(d => [d.status, d.reason]), [['skipped', 'no_access'], ['skipped', 'opted_out'], ['skipped', 'no_access']]);
  assert.deepEqual(h.events('team_message_delivered').map(r => [r.result, r.detail.why]),
    [['denied', 'no_access'], ['denied', 'opted_out'], ['denied', 'no_access']]);
  assert.deepEqual(h.events('team_message_ended').map(r => r.detail), [{ status: 'finished', sent: 0, failed: 0, skipped: 3 }]);
});
