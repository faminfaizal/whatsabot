'use strict';
// T019, US3 functional test (FR-010 to FR-020, SC-002, SC-003, SC-004, SC-007): a message to overlapping teams, through
// HTTP and the fake WhatsApp module. Each eligible person gets one message with the right header, at least 2 s apart; skips
// at confirmation and at delivery, progress, cancel and history match; replies overtake the team messages.
const test = require('node:test');
const assert = require('node:assert/strict');
const { teamsSetup, rec } = require('../helpers/teamsApp');
const messages = require('../../lib/wa/messages');

const TEXT = 'Backup window tonight 10pm';
const STRANGER = '60166667777';
const jid = phone => `${phone}@s.whatsapp.net`;

// Teams NOC North (A) and Field Ops (B).
//   A: a1 a2 a3 a4 a5 with access; one suspended, one revoked, one expired → no access
//   B: a5 (also in A), a4 (also in A, stopped Field Ops), b1, b2; o1 only in B and stopped Field Ops
// Eligible: a1 a2 a3 a4 a5 b1 b2 = 7; skipped at confirmation: 3 no access + 1 opted out.
async function scene(t) {
  const s = await teamsSetup(t);
  const { h, addUser, addTeam, putTeams } = s;
  const north = await addTeam('NOC North');
  const field = await addTeam('Field Ops');
  const phone = n => `601110000${String(n).padStart(2, '0')}`;
  const u = {};
  for (const [i, key] of ['a1', 'a2', 'a3', 'a4', 'a5'].entries()) u[key] = await addUser({ phone: phone(i + 1), name: `Person ${key}` });
  u.susp = await addUser({ phone: phone(6), name: 'Person susp', state: 'suspended' });
  u.revoked = await addUser({ phone: phone(7), name: 'Person revoked', state: 'revoked' });
  u.expired = await addUser({ phone: phone(8), name: 'Person expired', expiresAt: new Date(h.clock.now() - 60_000) });
  u.b1 = await addUser({ phone: phone(9), name: 'Person b1' });
  u.b2 = await addUser({ phone: phone(10), name: 'Person b2' });
  u.o1 = await addUser({ phone: phone(11), name: 'Person o1' });
  for (const key of ['a1', 'a2', 'a3', 'susp', 'revoked', 'expired']) await putTeams(u[key], [north]);
  for (const key of ['a4', 'a5']) await putTeams(u[key], [north, field]);
  for (const key of ['b1', 'b2', 'o1']) await putTeams(u[key], [field]);
  await h.teams.setOptOut(null, u.a4, field, true, h.date());
  await h.teams.setOptOut(null, u.o1, field, true, h.date());
  const num = key => phone(Object.keys(u).indexOf(key) + 1);
  const textsTo = key => h.to(num(key));
  return { ...s, north, field, u, num, textsTo };
}

test('US3: preview, one message per eligible person with the right header, skips, history and the auditor view', async t => {
  const { h, call, north, field, u, num, textsTo } = await scene(t);
  const both = [north, field];

  // The preview writes nothing and says what will be sent (FR-011).
  const pre = await call('siti', 'POST', '/api/team-sends/preview', { teamIds: both, text: TEXT });
  assert.deepEqual([pre.status, pre.json], [200, { recipients: 7, skipped: { noAccess: 3, optedOut: 1 }, estimateSeconds: 15,
    limits: { maxRecipients: 300, sendsPerDay: 10, sendsLeftToday: 10, maxLength: 1000 } }]);
  assert.equal(h.events('team_message_sent').length, 0);
  assert.equal(h.teamSends().length, 0);

  // One member is suspended after the confirmation: skipped at delivery, with a denied record (FR-013).
  const sent = await call('siti', 'POST', '/api/team-sends', { teamIds: both, text: TEXT });
  assert.deepEqual([sent.status, sent.json], [201, { id: 1, recipients: 7, skipped: 4 }]);
  assert.deepEqual(h.events('team_message_sent').map(rec), [['admin', 'siti', 'TS-1', 'ok',
    { teams: `T-${north},T-${field}`, recipients: 7, skipped: 4 }]]);
  await h.store.setUserState(null, u.b2, 'suspended', h.date());
  await h.drain(60_000);

  // Each eligible person got exactly one message; the header names only their own not-stopped chosen teams (FR-014).
  const expected = { a1: 'NOC North', a2: 'NOC North', a3: 'NOC North', a4: 'NOC North', a5: 'NOC North, Field Ops', b1: 'Field Ops' };
  for (const [key, names] of Object.entries(expected)) assert.deepEqual(textsTo(key), [`[AlphaBot · ${names}]\n${TEXT}`], key);
  for (const key of ['susp', 'revoked', 'expired', 'b2', 'o1']) assert.deepEqual(textsTo(key), [], `${key} gets nothing`);
  assert.equal(h.fb.sent.length, 6);
  assert.ok(h.sentAt.every((at, i) => i === 0 || at - h.sentAt[i - 1] >= 2000), 'sends are at least 2 s apart (FR-016)');

  // Records: one delivered ok per sent person, one denied for the one skipped at delivery, then the end of the send.
  const delivered = h.events('team_message_delivered');
  assert.equal(delivered.filter(r => r.result === 'ok').length, 6);
  assert.deepEqual(delivered.filter(r => r.result === 'ok').map(r => [r.actor_type, r.target, r.detail]).sort()[0], ['system', `U-${u.a1}`, { send: 'TS-1' }]);
  assert.deepEqual(delivered.filter(r => r.result !== 'ok').map(rec), [['system', 'system', `U-${u.b2}`, 'denied', { send: 'TS-1', why: 'no_access' }]]);
  assert.deepEqual(h.events('team_message_ended').map(rec), [['system', 'system', 'TS-1', 'ok', { status: 'finished', sent: 6, failed: 0, skipped: 5 }]]);

  // History for an auditor: the text and counts, but never the recipients (FR-020).
  const hist = await call('carol', 'GET', '/api/team-sends');
  assert.equal(hist.status, 200);
  assert.deepEqual(hist.json.items.map(i => [i.id, i.teams, i.sentBy, i.status, i.text, i.counts]),
    [[1, ['NOC North', 'Field Ops'], 'siti', 'finished', TEXT, { sent: 6, waiting: 0, failed: 0, skipped: 5 }]]);
  assert.equal((await call('carol', 'GET', '/api/team-sends/1')).json.status, 'finished');
  assert.equal((await call('carol', 'GET', '/api/team-sends/1/recipients')).status, 403);
  const rec1 = await call('siti', 'GET', '/api/team-sends/1/recipients');
  assert.equal(rec1.json.items.length, 11, 'everyone in the chosen teams, with their outcome');
  const byName = Object.fromEntries(rec1.json.items.map(i => [i.name, [i.status, i.reason, i.number]]));
  assert.deepEqual(byName['Person a1'], ['sent', null, `+${num('a1')}`]);
  assert.deepEqual(byName['Person susp'], ['skipped', 'no_access', `+${num('susp')}`]);
  assert.deepEqual(byName['Person o1'], ['skipped', 'opted_out', `+${num('o1')}`]);
  assert.deepEqual(byName['Person b2'], ['skipped', 'no_access', `+${num('b2')}`]);
  assert.equal((await call('siti', 'GET', '/api/team-sends/99')).status, 404);

  // An auditor can't send or cancel, and each attempt is recorded (FR-004's reading of FR-010, FR-019).
  assert.equal((await call('carol', 'POST', '/api/team-sends', { teamIds: both, text: TEXT })).status, 403);
  assert.equal((await call('carol', 'POST', '/api/team-sends/1/cancel')).status, 403);
  assert.deepEqual(h.events('team_message_sent').slice(1).map(rec), [['admin', 'carol', null, 'denied', { why: 'not_allowed' }]]);
  assert.deepEqual(h.events('team_message_cancelled').map(rec), [['admin', 'carol', 'TS-1', 'denied', { why: 'not_allowed' }]]);
  assert.equal(h.teamSends().length, 1);

  // A finished send can't be cancelled; the refusal is recorded.
  assert.equal((await call('siti', 'POST', '/api/team-sends/1/cancel')).status, 409);
  assert.deepEqual(h.events('team_message_cancelled').at(-1).detail, { why: 'not_running' });

  // No audit record carries the text, a name or a number (FR-027).
  const all = JSON.stringify(h.env.records);
  for (const bad of [TEXT, 'NOC North', 'Person', '60111']) assert.ok(!all.includes(bad), `no record contains ${bad}`);
  assert.deepEqual(h.env.dropped, []);
});

test('US3: cancel stops the rest, and a stranger\'s message is answered before the next team message', async t => {
  const { h, call, north } = await scene(t);
  const sent = await call('siti', 'POST', '/api/team-sends', { teamIds: [north], text: TEXT });
  assert.deepEqual([sent.status, sent.json.recipients, sent.json.skipped], [201, 5, 3]);

  // Two messages have gone and the third is waiting for its gap; a stranger writes meanwhile (FR-016, SC-004).
  await h.drain(2500);
  assert.equal(h.fb.sent.length, 2);
  const before = h.fb.sent.length;
  await h.dm(STRANGER, 'hello', {}, 100);
  await h.drain(10_000);
  const at = h.fb.sent.findIndex(s => s.jid === jid(STRANGER));
  assert.ok(at >= before && at - before <= 1, `the reply went out at position ${at}, right after ${before} team messages`);
  assert.deepEqual(h.to(STRANGER), [messages.staff('stranger', 'en')]);
  assert.equal(h.fb.sent.filter(s => s.jid !== jid(STRANGER)).length, 5, 'and the team messages all went out');

  // A second send, cancelled while running: the waiting ones are skipped; the one already on the wire still goes.
  const second = await call('siti', 'POST', '/api/team-sends', { teamIds: [north], text: 'Second message' });
  assert.equal(second.json.id, 2);
  await h.drain(2500);
  const out = await call('siti', 'POST', '/api/team-sends/2/cancel');
  assert.deepEqual([out.status, out.json], [200, { status: 'cancelled', sent: 2, skipped: 5 }]);
  assert.deepEqual(h.events('team_message_cancelled').map(rec), [['admin', 'siti', 'TS-2', 'ok', { sent: 2, waiting: 2 }]]);
  await h.drain(30_000);
  const sentSecond = h.fb.sent.filter(s => s.content.text.includes('Second message')).length;
  assert.equal(sentSecond, 3, 'the one on the wire still went out, nothing after it');
  assert.equal(h.deliveriesOf(2).filter(d => d.status === 'skipped' && d.reason === 'cancelled').length, 2);
  assert.deepEqual((await call('siti', 'GET', '/api/team-sends/2')).json.counts, { sent: 3, waiting: 0, failed: 0, skipped: 5 });
  assert.equal((await call('siti', 'GET', '/api/team-sends/2')).json.status, 'cancelled');
  assert.equal(h.events('team_message_ended').length, 1, 'a cancelled send writes team_message_cancelled, not an end record');
});

test('US3: a 100-recipient send to connected members finishes within 5 minutes (SC-003)', async t => {
  const { h, call, addUser, addTeam, putTeams } = await teamsSetup(t);
  const team = await addTeam('Everyone');
  for (let i = 0; i < 100; i++) await putTeams(await addUser({ phone: `60122${String(i).padStart(6, '0')}`, name: `Member ${i}` }), [team]);
  const start = h.clock.now();
  const out = await call('siti', 'POST', '/api/team-sends', { teamIds: [team], text: TEXT });
  assert.deepEqual([out.status, out.json.recipients], [201, 100]);
  await h.drain(5 * 60_000);
  assert.equal(h.fb.sent.length, 100);
  assert.ok(h.sentAt.at(-1) - start < 5 * 60_000, 'the last message went out inside 5 minutes');
  assert.equal((await call('siti', 'GET', '/api/team-sends/1')).json.status, 'finished');
});

test('the header stays under 120 characters, cutting names with an ellipsis', () => {
  const long = ['A'.repeat(40), 'B'.repeat(40), 'C'.repeat(40)];
  const header = messages.teamHeader(long);
  assert.ok(header.length < 120, `${header.length} characters`);
  assert.ok(header.startsWith('[AlphaBot · AAAA') && header.endsWith('…]'));
  assert.equal(messages.teamHeader(['NOC North', 'Field Ops']), '[AlphaBot · NOC North, Field Ops]');
  assert.equal(messages.teamMessage(['NOC North'], 'Hi'), '[AlphaBot · NOC North]\nHi');
});
