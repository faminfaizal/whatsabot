'use strict';
// Decisions by reply (Min, 2026-12-08; amends research W15): an approver replies to the bot's summary with APPROVE
// [ROLE] or REJECT [reason] instead of typing the ref. The ref comes from the summary's stored message id, so only the
// bot's own summaries count; a typed ref that differs is refused; a reply to anything else gets a hint.
const test = require('node:test');
const assert = require('node:assert/strict');
const { waHarness } = require('../helpers/waHarness');
const messages = require('../../lib/wa/messages');

const AP = '60199998888';
const OUTSIDER = '60100001111';
const [A, B, C, D] = ['60111222333', '60144445555', '60155556666', '60166667777'];
const formText = (name, staffId) => ['JOIN', `Name: ${name}`, `Staff ID: ${staffId}`, 'Department: NOC', 'Reason: Check OLT status'].join('\n');

test('decisions by replying to the summary', async t => {
  const h = await waHarness(t, { approvers: [{ phone: AP, displayName: 'Ali' }] });
  const [ap] = h.approverIds;
  for (const [p, name, sid] of [[A, 'Siti Aminah', 'S-1'], [B, 'Badrul Hisham', 'S-2'], [C, 'Chong Wei', 'S-3'], [D, 'Dan Lee', 'S-4']]) {
    await h.dm(p, formText(name, sid));
  }
  const summaryId = ref => h.fb.sent.find(s => s.jid === h.GROUP && s.content.text.startsWith(`New access request ${ref}\n`)).key.id;
  const reply = (from, text, ref) => h.group(from, text, { quoted: { id: typeof ref === 'string' && ref.startsWith('RG-') ? summaryId(ref) : ref } });
  const denied = () => h.env.records.filter(r => r.result === 'denied' && r.event.startsWith('user_')).map(r => [r.event, r.target ?? null, r.detail]);

  // The stored message id points at the right registration.
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0001')).groupMsgId, summaryId('RG-0001'));

  // APPROVE alone, as a reply: the default role.
  await reply(AP, 'APPROVE', 'RG-0001');
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0001')).status, 'approved');
  assert.ok(h.toGroup().includes('✅ RG-0001 approved (STAFF).'));
  assert.equal(h.to(A).at(-1), messages.staff('approved', 'en', { ref: 'RG-0001', role: 'STAFF' }));
  assert.equal(h.events('user_approved').at(-1).actor_id, `AP-${ap}`);

  // A role after APPROVE, as a reply.
  await h.store.insertRole(null, { name: 'NOC', enabled: true, groupGrantable: true }, h.date());
  await reply(AP, 'approve noc', 'RG-0002');
  assert.equal((await h.store.getUserByPhone(null, B)).roleName, 'NOC');

  // REJECT with a reason, as a reply: the whole text after REJECT is the reason.
  await reply(AP, 'REJECT not staff', 'RG-0003');
  const r3 = await h.store.getRegistrationByRef(null, 'RG-0003');
  assert.deepEqual([r3.status, r3.rejectReason], ['rejected', 'not staff']);

  // A typed ref that differs from the replied-to summary: refused, nothing decided.
  await reply(AP, 'APPROVE 1', 'RG-0004');
  assert.ok(h.toGroup().includes('You replied to RG-0004 but typed RG-0001. Use one of them.'));
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0004')).status, 'pending');
  assert.deepEqual(denied().at(-1), ['user_approved', null, { via: 'group' }]);

  // A reply to something that isn't a summary (here the bot's own confirmation line): a hint, audited as not_found.
  const confirmation = h.fb.sent.find(s => s.jid === h.GROUP && s.content.text === '✅ RG-0001 approved (STAFF).').key.id;
  await reply(AP, 'APPROVE', confirmation);
  assert.ok(h.toGroup().includes(messages.group('notASummary')));
  assert.deepEqual(denied().at(-1), ['user_approved', null, { via: 'group', why: 'not_found' }]);

  // ...but a typed ref in such a reply is used as usual.
  await reply(AP, 'APPROVE 4', confirmation);
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0004')).status, 'approved');

  // A reply to an already decided summary: "already approved".
  await reply(AP, 'APPROVE', 'RG-0001');
  assert.ok(h.toGroup().includes('RG-0001 was already approved.'));

  // A non-approver's reply: no reply, one auth_denied, nothing decided.
  await h.dm('60177778888', formText('Eve Tan', 'S-5'));
  const before = h.toGroup().length;
  await reply(OUTSIDER, 'APPROVE', 'RG-0005');
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0005')).status, 'pending');
  assert.equal(h.toGroup().length, before);
  assert.equal(h.events('auth_denied').at(-1).detail.why, 'not_approver');
  assert.deepEqual(h.env.dropped, []);
});
