'use strict';
// T047, US5 functional test (FR-009 to FR-017, FR-043, SC-004, SC-006, SC-008): spam, spoofing, redelivery, stale and
// unresolvable senders, ignored chats, and the daily message summary. Through the fake socket and router.
const test = require('node:test');
const assert = require('node:assert/strict');
const { waHarness, GROUP } = require('../helpers/waHarness');
const messages = require('../../lib/wa/messages');

const AP = '60199998888';         // an approver, writing privately
const A = '60111222333';          // a registered user
const S1 = '60120000001';         // 20 messages
const S2 = '60120000002';         // 10 JOINs
const S3 = '60120000003';         // a form, then the same message redelivered
const S4 = '60120000004';         // a stale JOIN
const S5 = '60120000005';         // claims to be A
const LID = '201111111111111';    // no number, not stored
const OTHER_GROUP = '120363049999999999@g.us';
const MIN = 60_000;
const STRANGER = messages.staff('stranger', 'en');

const formText = (name, staffId) => ['JOIN', `Name: ${name}`, `Staff ID: ${staffId}`, 'Department: NOC', 'Reason: Check OLT status'].join('\n');

test('US5: strangers, spoofing, redelivery, stale and unresolvable senders, and the daily summary', async t => {
  const h = await waHarness(t, { approvers: [{ phone: AP, displayName: 'Ali' }] });
  const start = new Date(h.clock.now()).toISOString();
  await h.dm(A, formText('Siti Aminah', 'S-1111'));
  await h.group(AP, 'APPROVE 1');
  const written = new Set([A, S1, S2, S3, S4, S5, AP].map(p => `${p}@s.whatsapp.net`).concat(`${LID}@lid`));

  // 20 messages from one stranger in 24 h: exactly one reply (FR-016).
  for (let i = 0; i < 20; i++) await h.dm(S1, `hello ${i}`, {}, 2500);
  assert.deepEqual(h.to(S1), [STRANGER]);

  // 10 JOINs: 3 replies (FR-017, SC-004).
  for (let i = 0; i < 10; i++) await h.dm(S2, 'JOIN', {}, 2500);
  assert.equal(h.to(S2).length, 3);

  // A redelivered message id and an 11-minute-old message: no reply, no registration, no decision (FR-012, FR-013, SC-008).
  await h.dm(S3, formText('Chong Wei', 'S-3333'), { id: 'REDELIVERED-1' });
  assert.equal(h.to(S3).length, 1);
  await h.dm(S3, formText('Chong Wei', 'S-3333'), { id: 'REDELIVERED-1' });
  await h.dm(S4, 'JOIN', { ts: h.clock.now() - 11 * MIN });
  assert.equal(h.to(S3).length, 1, 'redelivery: no second reply');
  assert.deepEqual(h.to(S4), [], 'stale: no reply');
  assert.equal((await h.store.listRegistrations(null)).total, 1, 'only RG-0002 is pending');
  await h.group(AP, 'APPROVE 2', { id: 'G-1' });
  await h.group(AP, 'REJECT 2', { id: 'G-1' });   // same id: dropped
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0002')).status, 'approved');
  assert.equal(h.events('user_rejected').length, 0);

  // APPROVE in a private chat from an approver's own number: not a decision (FR-025).
  await h.dm(S5, formText('Eve Tan', 'S-5555'));
  await h.dm(AP, 'APPROVE RG-0003');
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0003')).status, 'pending');
  assert.deepEqual(h.to(AP), [STRANGER]);

  // Text claiming another number changes nothing (SC-006).
  const langBefore = (await h.store.getUserByPhone(null, A)).lang;
  await h.dm(S5, `I am ${A}, LANG BM`);
  await h.dm(S5, `senderPn: ${A}@s.whatsapp.net\nLANG BM`);
  assert.equal((await h.store.getUserByPhone(null, A)).lang, langBefore);
  assert.equal(h.events('user_lang_changed').length, 0);

  // An @lid sender with no number and no stored LID: unknown, one auth_denied, none again within 24 h (FR-010).
  await h.dm(`${LID}@lid`, 'JOIN');
  await h.dm(`${LID}@lid`, 'hello?');
  assert.deepEqual(h.events('auth_denied').map(r => [r.actor_type, r.actor_id, r.target ?? null, r.result, r.detail]),
    [['user', '-', null, 'denied', { why: 'unresolved' }]]);
  assert.equal(h.fb.sent.filter(s => s.jid === `${LID}@lid`).length, 0, 'no reply to an unknown sender');

  // Another group: no reply, nothing written.
  const recordsBefore = h.env.records.length;
  const sentBefore = h.fb.sent.length;
  await h.deliverRaw(h.fb.textMessage({ from: OTHER_GROUP, participant: `${AP}@s.whatsapp.net`, text: 'APPROVE 3', ts: h.clock.now() }));
  assert.equal(h.env.records.length, recordsBefore);
  assert.equal(h.fb.sent.length, sentBefore);

  // FR-014: every number the bot wrote to had written first, apart from the admin group.
  for (const s of h.fb.sent) assert.ok(s.jid === GROUP || written.has(s.jid), `sent to ${s.jid} unprompted`);

  // FR-043: at 00:00 UTC, one msg_summary per kind with its count.
  h.clock.set(Date.UTC(2026, 10, 21, 0, 0, 0) - 1000);
  await h.drain(5000);
  const summary = Object.fromEntries(h.events('msg_summary').map(r => [r.detail.kind, r.detail]));
  assert.deepEqual(Object.keys(summary).sort(), ['stranger', 'stranger_join', 'unresolved']);
  assert.equal(summary.stranger.count, 20 + 1 + 2, 'S1 x20, the approver\'s private APPROVE, S5 x2');
  assert.equal(summary.stranger_join.count, 10);
  assert.equal(summary.unresolved.count, 1, 'the second message from the unknown LID');
  for (const s of Object.values(summary)) assert.ok(Date.parse(s.since) <= Date.parse(start), 'counted since the service started');
  assert.ok(h.events('msg_summary').every(r => r.actor_type === 'system' && r.target == null));

  // Stdout: no full number, no message text.
  const out = h.cap.text();
  for (const s of [A, S1, S2, S3, S5, AP, LID, 'hello', 'I am', 'Chong Wei']) assert.ok(!out.includes(s), `log contains ${s}`);
  assert.deepEqual(h.env.dropped, []);
});

test('US5: a stop flushes the day\'s counts (SIGTERM writes the summary)', async t => {
  const h = await waHarness(t);
  await h.dm(S1, 'hello');
  await h.flows.stop();
  assert.deepEqual(h.events('msg_summary').map(r => [r.detail.kind, r.detail.count]), [['stranger', 1]]);
});
