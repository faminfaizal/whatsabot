'use strict';
// T025, US4 functional test (FR-021 to FR-024a, SC-008): the length, recipient and daily limits are refused before anything
// is sent and audited with their reason; STOP / START <team> from WhatsApp behave as contracts/whatsapp.md says.
const test = require('node:test');
const assert = require('node:assert/strict');
const { teamsSetup, rec } = require('../helpers/teamsApp');
const messages = require('../../lib/wa/messages');

const HOUR = 60 * 60_000;
const TEXT = 'Maintenance at 22:00';

test('US4: the length, recipient and daily limits are each refused, audited and leave nothing queued', async t => {
  const { h, call, addUser, addTeam, putTeams } = await teamsSetup(t);
  const team = await addTeam('NOC North');
  const ali = await addUser({ phone: '60111000001', name: 'Ali Bakar' });
  await putTeams(ali, [team]);
  const denied = () => h.events('team_message_sent').filter(r => r.result === 'denied').map(rec);

  // 1,001 characters, and an empty text (FR-021).
  let out = await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: 'x'.repeat(1001) });
  assert.deepEqual([out.status, out.json.error], [400, 'Message is empty or longer than 1,000 characters.']);
  assert.equal((await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: '  \n ' })).status, 400);
  assert.equal((await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: 'x'.repeat(1000) })).status, 201, '1,000 is allowed');
  assert.deepEqual(denied().slice(0, 2), [
    ['admin', 'siti', null, 'denied', { why: 'too_long', teams: `T-${team}` }],
    ['admin', 'siti', null, 'denied', { why: 'too_long', teams: `T-${team}` }]]);
  // A malformed request is a plain 400 and not a refusal worth recording.
  assert.equal((await call('siti', 'POST', '/api/team-sends', { teamIds: 'north', text: TEXT })).status, 400);
  assert.equal((await call('siti', 'POST', '/api/team-sends', { teamIds: [team, 999], text: TEXT })).status, 400);
  assert.equal(denied().length, 2);
  assert.equal(h.teamSends().length, 1);

  // No eligible recipient (FR-011): the only member stops the team.
  await h.teams.setOptOut(null, ali, team, true, h.date());
  out = await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: TEXT });
  assert.deepEqual([out.status, out.json.error], [400, 'No one in these teams can receive messages.']);
  assert.deepEqual(denied().at(-1), ['admin', 'siti', null, 'denied', { why: 'no_recipients', teams: `T-${team}` }]);
  await h.teams.setOptOut(null, ali, team, false, h.date());

  // 301 eligible recipients (FR-021): refused with the count, and nothing was created.
  const big = await addTeam('Everyone');
  for (let i = 0; i < 301; i++) await h.teams.setUserTeams(null, await addUser({ phone: `60122${String(i).padStart(6, '0')}`, name: `Member ${i}` }), [big], h.date());
  out = await call('siti', 'POST', '/api/team-sends', { teamIds: [big], text: TEXT });
  assert.deepEqual([out.status, out.json.error, out.json.recipients, out.json.max], [409, 'Too many recipients.', 301, 300]);
  assert.ok(out.json.ref);
  assert.deepEqual(denied().at(-1), ['admin', 'siti', null, 'denied', { why: 'too_many', teams: `T-${big}`, recipients: 301 }]);
  assert.equal(h.teamSends().length, 1);
  assert.equal((await call('siti', 'POST', '/api/team-sends/preview', { teamIds: [big], text: TEXT })).json.recipients, 301, 'the preview shows the same number');

  // The 11th send in a Malaysia day: the 10 includes cancelled sends (FR-021). The harness starts at 16:00 MYT.
  for (let i = 0; i < 9; i++) assert.equal((await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: `Send ${i}` })).status, 201);
  assert.equal(h.teamSends().length, 10);
  assert.equal((await call('siti', 'POST', '/api/team-sends/10/cancel')).status, 200);
  assert.equal((await call('siti', 'GET', '/api/team-sends/10')).json.status, 'cancelled');
  assert.equal((await call('siti', 'POST', '/api/team-sends/preview', { teamIds: [team], text: TEXT })).json.limits.sendsLeftToday, 0);
  out = await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: TEXT });
  assert.deepEqual([out.status, out.json.error, out.json.nextAt], [429, 'Daily limit reached.', '2026-11-20T16:00:00.000Z']);
  assert.deepEqual(denied().at(-1), ['admin', 'siti', null, 'denied', { why: 'daily_limit', teams: `T-${team}` }]);
  assert.equal(h.teamSends().length, 10);

  // 23:59:59 Malaysia time is still the same day; one second later the count starts again (SC-007's limit, FR-021).
  h.clock.set(Date.parse('2026-11-20T15:59:59.000Z'));
  assert.equal((await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: TEXT })).status, 429);
  h.clock.set(Date.parse('2026-11-20T16:00:00.000Z'));
  assert.equal((await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: TEXT })).status, 201);

  // Refusals record no text (FR-027).
  assert.ok(!JSON.stringify(h.env.records).includes('Maintenance'));
  assert.ok(!JSON.stringify(h.env.records).includes('xxxx'));
  assert.deepEqual(h.env.dropped, []);
});

// One person's side of a WhatsApp conversation: what the bot said in reply to `text`.
const says = (h, phone) => async text => {
  const n = h.to(phone).length;
  await h.dm(phone, text);
  return h.to(phone).slice(n);
};

test('US4: STOP and START per team from WhatsApp, in the user\'s language, reaching nothing beyond their own teams', async t => {
  const { h, call, addUser, addTeam, putTeams } = await teamsSetup(t);
  const north = await addTeam('NOC North');
  const field = await addTeam('Field Ops');
  const other = await addTeam('Secret Squad');
  const [A, B] = ['60111000001', '60111000002'];
  const ali = await addUser({ phone: A, name: 'Ali Bakar' });
  const bob = await addUser({ phone: B, name: 'Bob Tan' });
  await putTeams(ali, [north, field]);
  await putTeams(bob, [north, other]);
  const say = says(h, A);
  const optRecords = () => h.events('team_opt_changed').map(rec);

  // STOP <team>: matched on the user's own teams ignoring case, spaces and *bold*; the reply names the team as stored.
  assert.deepEqual(await say('stop   noc   NORTH'), [messages.staff('teamStopped', 'en', { team: 'NOC North' })]);
  assert.match(h.to(A).at(-1), /^You will no longer get messages for NOC North\. Send START NOC North to get them again\.$/);
  assert.deepEqual(optRecords(), [['user', `U-${ali}`, `T-${north}`, 'ok', { change: 'stop' }]]);
  assert.equal((await call('siti', 'GET', `/api/users?teamId=${north}`)).json.items.find(i => i.id === ali).teams
    .find(x => x.id === north).optedOut, true, 'the Users list marks the stopped team');

  // A later send skips them for that team: ali is stopped for NOC North, bob still gets it (FR-024).
  const pre = await call('siti', 'POST', '/api/team-sends/preview', { teamIds: [north], text: TEXT });
  assert.deepEqual([pre.json.recipients, pre.json.skipped], [1, { noAccess: 0, optedOut: 1 }]);
  const both = await call('siti', 'POST', '/api/team-sends/preview', { teamIds: [north, field], text: TEXT });
  assert.equal(both.json.recipients, 2, 'ali still receives Field Ops');

  // The same command again: no reply and no record, only counted (FR-024).
  assert.deepEqual(await say('*STOP NOC North*'), []);
  assert.equal(optRecords().length, 1);
  assert.equal(h.flows.counter.peek().team_cmd_same, 1);

  // START <team> and its Bahasa Melayu forms.
  assert.deepEqual(await say('START noc north'), [messages.staff('teamStarted', 'en', { team: 'NOC North' })]);
  assert.deepEqual(optRecords().at(-1), ['user', `U-${ali}`, `T-${north}`, 'ok', { change: 'start' }]);
  await h.store.setUserLang(null, ali, 'ms', h.date());
  assert.deepEqual(await say('BERHENTI Field Ops'), [messages.staff('teamStopped', 'ms', { team: 'Field Ops' })]);
  assert.match(h.to(A).at(-1), /^Anda tidak akan menerima mesej untuk Field Ops lagi\./);
  assert.deepEqual(await say('MULA field ops'), [messages.staff('teamStarted', 'ms', { team: 'Field Ops' })]);
  assert.equal(optRecords().length, 4);

  // Bare STOP lists their own teams (stopped ones marked) and never another team (FR-024).
  await say('STOP NOC North');
  const list = await say('BERHENTI');
  assert.deepEqual(list, [messages.staff('teamList', 'ms', { teams: [{ name: 'Field Ops', stopped: false }, { name: 'NOC North', stopped: true }] })]);
  assert.match(list[0], /Field Ops, NOC North \(dihentikan\)/);
  assert.ok(!list[0].includes('Secret Squad'));

  // A team that isn't theirs: the reply names only what they typed, never the team that exists (FR-024).
  const unknown = await say('STOP Secret Squad');
  assert.deepEqual(unknown, [messages.staff('teamNotMember', 'ms', { name: 'Secret Squad' })]);
  assert.equal(optRecords().length, 5, 'nothing changed for bob\'s team');
  assert.deepEqual((await h.teams.teamsOfUser(null, bob)).map(x => [x.name, x.optedOut]), [['NOC North', false], ['Secret Squad', false]]);

  // 3 help replies a day: the list, the unknown name, then a 4th is only counted (FR-024's own limit).
  assert.equal((await say('STOP')).length, 1, 'the third reply of the day');
  assert.deepEqual(await say('STOP Nowhere'), [], 'the fourth gets none');
  assert.deepEqual(await say('stop'), []);
  const c = h.flows.counter.peek();
  assert.deepEqual([c.team_cmd_help, c.team_cmd_unknown], [3, 2]);
  // ...and the ordinary once-a-day reply is a separate limit.
  assert.equal((await say('hello there')).length, 1);
  // After 24 h the help replies are answered again.
  h.clock.advance(24 * HOUR + 1000);
  assert.equal((await say('STOP')).length, 1);

  // A user in no team gets the none reply; a suspended user gets the stranger reply and nothing changes (FR-023).
  const carl = await addUser({ phone: '60111000003', name: 'Carl Ng' });
  assert.deepEqual(await says(h, '60111000003')('STOP NOC North'), [messages.staff('teamNone', 'en')]);
  const dan = await addUser({ phone: '60111000004', name: 'Dan Lee', state: 'suspended' });
  await putTeams(dan, [north]);
  assert.deepEqual(await says(h, '60111000004')('STOP NOC North'), [messages.staff('stranger', 'en')]);
  assert.equal((await h.teams.teamsOfUser(null, dan))[0].optedOut, false);
  assert.ok(carl);

  assert.deepEqual(h.env.dropped, []);
  assert.ok(!JSON.stringify(h.env.records).includes('NOC North'), 'records name no team');
});
