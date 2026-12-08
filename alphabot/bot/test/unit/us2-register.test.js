'use strict';
// T030, US2 functional test (FR-015 to FR-030, SC-002): a stranger asks for access, a picked approver decides in the
// admin group, the registrant is told the outcome once. Through the fake socket, router and fake stores.
const test = require('node:test');
const assert = require('node:assert/strict');
const { waHarness } = require('../helpers/waHarness');
const messages = require('../../lib/wa/messages');

const A = '60111222333';        // the main registrant
const B = '60144445555';        // DAFTAR
const C = '60155556666';        // JOIN
const D = '60166667777';        // approved by the LID-only approver
const E = '60177778888';        // rejected
const F = '60188889999';        // expires
const G = '60122223333';        // approved while offline, told after reconnect
const H = '60133334444';        // approved while offline for more than 24 h
const AP = '60199998888';       // approver known by number
const AP_LID = '201234567890123';   // approver known only by LID
const OUTSIDER = '60100001111';
const HOUR = 60 * 60_000;

const formText = (o = {}) => ['JOIN', `Name: ${o.name || 'Siti Aminah'}`, `Staff ID: ${o.staffId || 'S-1234'}`,
  `Department: ${o.department === undefined ? 'NOC' : o.department}`, `Reason: ${o.reason || 'Check OLT status'}`].join('\n');
// detail ?? null: the fake audit keeps an absent detail as undefined; MySQL stores NULL.
const rows = (h, event) => h.events(event).map(r => [r.actor_type, r.actor_id, r.target ?? null, r.result, r.detail ?? null]);

test('US2: register, decide in the group, and tell the registrant once', async t => {
  const h = await waHarness(t, { approvers: [{ phone: AP, displayName: 'Ali' }, { lid: AP_LID, displayName: 'Mei' }] });
  const [ap1, ap2] = h.approverIds;

  // Templates in the keyword's language (FR-015).
  await h.dm(C, 'JOIN');
  assert.deepEqual(h.to(C), [messages.staff('template', 'en')]);
  await h.dm(B, 'daftar');
  assert.deepEqual(h.to(B), [messages.staff('template', 'ms')]);

  // A form missing Department: the field is named, nothing is created (FR-018).
  await h.dm(A, formText({ department: '' }));
  assert.deepEqual(h.to(A), ['Please check: Department. Send the whole form again.']);
  assert.equal((await h.store.listRegistrations(null)).total, 0);

  // A valid form: RG-0001, the pending reply, join_requested, and a masked summary in the group (FR-019, FR-022).
  await h.dm(A, formText());
  assert.equal(h.to(A)[1], messages.staff('pending', 'en', { ref: 'RG-0001' }));
  assert.deepEqual(rows(h, 'join_requested'), [['user', 'RG-0001', 'RG-0001', 'ok', { lang: 'en' }]]);
  const summary = h.toGroup()[0];
  assert.match(summary, /^New access request RG-0001\n/);
  assert.match(summary, /Number: \+60••••2333/);
  assert.ok(!summary.includes(A), 'the full number is never posted to the group');
  assert.match(summary, /reply to this message with APPROVE \[ROLE\] or REJECT \[reason\]/);
  assert.match(summary, /APPROVE RG-0001 \[ROLE\] \/ REJECT RG-0001 \[reason\]/);

  // JOIN again while pending: the existing ref, no second registration (FR-020).
  await h.dm(A, 'JOIN');
  assert.equal(h.to(A)[2], messages.staff('alreadyPending', 'en', { ref: 'RG-0001' }));
  assert.equal((await h.store.listRegistrations(null)).total, 1);

  // APPROVE 1 from the approver: approved, active STAFF user, group line, welcome, one user_approved (FR-026, FR-028).
  await h.group(AP, 'approve 1');
  const reg1 = await h.store.getRegistrationByRef(null, 'RG-0001');
  assert.equal(reg1.status, 'approved');
  const user = await h.store.getUserByPhone(null, A);
  assert.equal(user.state, 'active');
  assert.equal(user.roleName, 'STAFF');
  assert.ok(h.toGroup().includes('✅ RG-0001 approved (STAFF).'));
  assert.deepEqual(h.to(A).slice(3), [messages.staff('approved', 'en', { ref: 'RG-0001', role: 'STAFF' })]);
  assert.deepEqual(rows(h, 'user_approved'), [[`approver`, `AP-${ap1}`, 'RG-0001', 'ok', { via: 'group', role: 'STAFF', user: `U-${user.id}` }]]);
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0001')).notifyState, 'sent');

  // A second APPROVE of the same ref: "already approved", one denied record (FR-027, FR-042a).
  await h.group(AP, '*APPROVE* RG-0001');
  assert.ok(h.toGroup().includes('RG-0001 was already approved.'));
  assert.deepEqual(rows(h, 'user_approved').at(-1), ['approver', `AP-${ap1}`, 'RG-0001', 'denied', { via: 'group', why: 'already_decided' }]);
  assert.equal(h.to(A).length, 4, 'the registrant is told once');

  // The LID-only approver: a role that doesn't exist and one not marked group-grantable are refused (FR-026).
  await h.dm(D, formText({ name: 'Dan Lee', staffId: 'S-2000' }));
  await h.store.insertRole(null, { name: 'NOC', enabled: true, groupGrantable: false }, h.date());
  const lid = { participant: `${AP_LID}@lid` };
  await h.group(`${AP_LID}@lid`, 'APPROVE 2 NOSUCHROLE', lid);
  await h.group(`${AP_LID}@lid`, 'APPROVE rg-2 noc', lid);
  assert.ok(h.toGroup().includes('Role NOSUCHROLE can\'t be given here. Give it on the dashboard.'));
  assert.ok(h.toGroup().includes('Role NOC can\'t be given here. Give it on the dashboard.'));
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0002')).status, 'pending');
  assert.deepEqual(rows(h, 'user_approved').slice(-2).map(r => [r[1], r[3], r[4].why]),
    [[`AP-${ap2}`, 'denied', 'role_refused'], [`AP-${ap2}`, 'denied', 'role_refused']]);
  await h.group(`${AP_LID}@lid`, 'APPROVE 0002', lid);
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0002')).status, 'approved', 'matched by LID');

  // A ref that doesn't exist (FR-042a).
  await h.group(AP, 'APPROVE 99');
  assert.ok(h.toGroup().includes('RG-0099 was not found.'));
  assert.deepEqual(rows(h, 'user_approved').at(-1), ['approver', `AP-${ap1}`, 'RG-0099', 'denied', { via: 'group', why: 'not_found' }]);

  // REJECT with a reason: stored, never sent to the registrant (FR-024).
  await h.dm(E, formText({ name: 'Eve Tan', staffId: 'S-3000' }));
  await h.group(AP, 'REJECT 3 not staff');
  assert.ok(h.toGroup().includes('❌ RG-0003 rejected.'));
  const rejected = h.to(E).at(-1);
  assert.equal(rejected, messages.staff('rejected', 'en', { ref: 'RG-0003' }));
  assert.ok(!rejected.includes('not staff'));
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0003')).rejectReason, 'not staff');
  assert.deepEqual(rows(h, 'user_rejected'), [['approver', `AP-${ap1}`, 'RG-0003', 'ok', { via: 'group' }]]);

  // A non-approver's command: no reply, one auth_denied with no identity (FR-029). Chatter is ignored silently.
  const groupBefore = h.toGroup().length;
  await h.group(OUTSIDER, 'APPROVE 1');
  await h.group(OUTSIDER, 'good morning all');
  await h.group(AP, 'thanks!');
  assert.equal(h.toGroup().length, groupBefore);
  assert.deepEqual(rows(h, 'auth_denied'), [['approver', '-', null, 'denied', { why: 'not_approver' }]]);

  // Expiry after 72 h: registration_expired, one notice in the group, the registrant told once (FR-023, FR-024).
  await h.dm(F, formText({ name: 'Fay Wong', staffId: 'S-4000' }));
  h.clock.advance(72 * HOUR + 60_000);
  await h.drain(3 * 60_000);
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0004')).status, 'expired');
  assert.deepEqual(rows(h, 'registration_expired'), [['system', 'system', 'RG-0004', 'ok', null]]);
  assert.equal(h.toGroup().filter(x => x === 'RG-0004 expired without a decision.').length, 1);
  assert.deepEqual(h.to(F).slice(1), [messages.staff('expired', 'en', { ref: 'RG-0004' })]);
  await h.drain(5 * 60_000);
  assert.equal(h.to(F).length, 2, 'told once');

  // Approved while disconnected: sent after the reconnect, within 24 h (FR-024).
  await h.dm(G, formText({ name: 'Gan Wei', staffId: 'S-5000' }));
  h.fb.latest().close('connectionLost');
  await h.settle();
  const g = await h.flows.registrations.decide('RG-0005', 'approve', { type: 'admin', id: 'siti' }, 'dashboard', {}, 'A-BBBBBB');
  assert.equal(g.ok, true);
  await h.drain(3000);
  assert.equal(h.to(G).length, 1, 'nothing sent while offline');
  await h.drain(6000);
  h.fb.latest().open();
  await h.drain(10_000);
  assert.deepEqual(h.to(G).slice(1), [messages.staff('approved', 'en', { ref: 'RG-0005', role: 'STAFF' })]);

  // Approved while disconnected for more than 24 h: marked dropped, one outcomes_dropped, never sent.
  await h.dm(H, formText({ name: 'Hana Lim', staffId: 'S-6000' }));
  h.fb.latest().close('connectionLost');
  await h.settle();
  await h.flows.registrations.decide('RG-0006', 'approve', { type: 'admin', id: 'siti' }, 'dashboard', {}, 'A-CCCCCC');
  h.clock.advance(25 * HOUR);
  await h.drain(10 * 60_000);
  h.fb.latest().open();
  await h.drain(3 * 60_000);
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0006')).notifyState, 'dropped');
  assert.deepEqual(rows(h, 'outcomes_dropped'), [['system', 'system', null, 'ok', { count: 1 }]]);
  assert.equal(h.to(H).length, 1, 'only the pending reply, never the outcome');

  // No full number or form text in the logs; no detail key dropped.
  const out = h.cap.text();
  for (const s of [A, D, E, F, G, H, 'Siti Aminah', 'not staff']) assert.ok(!out.includes(s), `log contains ${s}`);
  assert.deepEqual(h.env.dropped, []);
});
