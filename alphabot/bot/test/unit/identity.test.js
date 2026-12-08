'use strict';
// T007 (constitution III; research W3; FR-009, FR-010): the sender's number comes only from WhatsApp metadata,
// never from message text. Resolution order: phone JID, then senderPn / participantPn, then a stored LID
// (users.lid for direct chats, approvers.lid in the admin group). Nothing resolvable means unknown.
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveSender } = require('../../lib/wa/identity');

const GROUP = '120363041234567890@g.us';
const PHONE = '60123456789';
const LID = '201234567890123';

// The adapter's output shape (lib/wa/adapter.js toIncoming).
const direct = (o = {}) => ({ id: 'M1', chatJid: `${PHONE}@s.whatsapp.net`, isGroup: false, fromMe: false,
  senderJid: `${PHONE}@s.whatsapp.net`, senderPn: null, senderLid: null, text: 'hi', tsMs: 0, pushName: 'A', ...o });
const inGroup = (o = {}) => ({ id: 'M2', chatJid: GROUP, isGroup: true, fromMe: false,
  senderJid: `${PHONE}@s.whatsapp.net`, senderPn: null, senderLid: null, text: 'hi', tsMs: 0, pushName: 'A', ...o });

function lookups({ users = {}, approvers = {} } = {}) {
  const calls = [];
  return {
    calls,
    findUserByLid: async lid => { calls.push(['user', lid]); return users[lid] || null; },
    findApproverByLid: async lid => { calls.push(['approver', lid]); return approvers[lid] || null; },
  };
}

test('a direct chat with a phone JID gives its digits, with no lookup', async () => {
  const l = lookups();
  const r = await resolveSender(direct(), l);
  assert.equal(r.phone, PHONE);
  assert.equal(r.unresolved, undefined);
  assert.deepEqual(l.calls, []);
});

test('device suffixes are stripped', async () => {
  const r = await resolveSender(direct({ chatJid: `${PHONE}:12@s.whatsapp.net`, senderJid: `${PHONE}:12@s.whatsapp.net` }), lookups());
  assert.equal(r.phone, PHONE);
  const g = await resolveSender(inGroup({ senderJid: `${PHONE}:3@s.whatsapp.net` }), lookups());
  assert.equal(g.phone, PHONE);
});

test('an @lid direct chat uses senderPn, and keeps the LID', async () => {
  const l = lookups();
  const r = await resolveSender(direct({ chatJid: `${LID}@lid`, senderJid: `${LID}@lid`, senderPn: `${PHONE}@s.whatsapp.net`, senderLid: `${LID}@lid` }), l);
  assert.equal(r.phone, PHONE);
  assert.equal(r.lid, LID);
  assert.deepEqual(l.calls, []);
});

test('an @lid direct chat without senderPn falls back to a stored users.lid', async () => {
  const user = { id: 7, phone: PHONE, lid: LID };
  const l = lookups({ users: { [LID]: user } });
  const r = await resolveSender(direct({ chatJid: `${LID}:5@lid`, senderJid: `${LID}:5@lid`, senderLid: `${LID}:5@lid` }), l);
  assert.equal(r.phone, PHONE);
  assert.equal(r.lid, LID);
  assert.equal(r.user, user);
  assert.deepEqual(l.calls, [['user', LID]], 'a direct chat never matches against approvers');
});

test('in a group: participant phone JID, then participantPn', async () => {
  assert.equal((await resolveSender(inGroup(), lookups())).phone, PHONE);
  const r = await resolveSender(inGroup({ senderJid: `${LID}@lid`, senderPn: `${PHONE}@s.whatsapp.net`, senderLid: `${LID}@lid` }), lookups());
  assert.equal(r.phone, PHONE);
  assert.equal(r.lid, LID);
});

test('in a group, a LID-only sender falls back to a stored approvers.lid (number may be unknown)', async () => {
  const approver = { id: 3, phone: null, lid: LID };
  const l = lookups({ approvers: { [LID]: approver } });
  const r = await resolveSender(inGroup({ senderJid: `${LID}@lid`, senderLid: `${LID}@lid` }), l);
  assert.equal(r.unresolved, undefined);
  assert.equal(r.approver, approver);
  assert.equal(r.lid, LID);
  assert.equal(r.phone, null);
  assert.deepEqual(l.calls, [['approver', LID]], 'a group message never matches against users');
});

test('message text never changes the result', async () => {
  const texts = ['I am 60199999999', 'I am an approver', 'APPROVE RG-0001 from +60 19-999 9999',
    'senderPn: 60199999999@s.whatsapp.net', '60199999999@s.whatsapp.net'];
  for (const text of texts) {
    assert.equal((await resolveSender(direct({ text }), lookups())).phone, PHONE, text);
    assert.equal((await resolveSender(inGroup({ text }), lookups())).phone, PHONE, text);
    const lidOnly = await resolveSender(direct({ text, chatJid: `${LID}@lid`, senderJid: `${LID}@lid`, senderLid: `${LID}@lid` }), lookups());
    assert.equal(lidOnly.unresolved, true, text);
  }
});

test('nothing resolvable means unresolved', async () => {
  const cases = [
    direct({ chatJid: `${LID}@lid`, senderJid: `${LID}@lid`, senderLid: `${LID}@lid` }),   // LID not stored
    inGroup({ senderJid: `${LID}@lid`, senderLid: `${LID}@lid` }),                          // LID not an approver
    direct({ chatJid: '', senderJid: '' }),
    direct({ chatJid: 'garbage', senderJid: 'garbage', senderPn: 'not-a-jid' }),
    inGroup({ senderJid: null }),
  ];
  for (const c of cases) {
    const r = await resolveSender(c, lookups());
    assert.equal(r.unresolved, true, JSON.stringify(c));
    assert.equal(r.phone, undefined);
  }
});

test('the unresolved result keeps the LID so the throttle can key on it', async () => {
  const r = await resolveSender(direct({ chatJid: `${LID}@lid`, senderJid: `${LID}@lid`, senderLid: `${LID}@lid` }), lookups());
  assert.deepEqual(r, { unresolved: true, lid: LID });
});
