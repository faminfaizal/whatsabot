'use strict';
// T008 (research W4; FR-011 to FR-013): what reaches the router. Drops the bot's own messages, status updates,
// broadcast lists, newsletters and every group except the admin group; anything over 10 minutes old on the
// server clock; and a message id already handled. seenIds is bounded (constitution IV).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPipeline } = require('../../lib/wa/pipeline');
const { fakeClock } = require('../helpers/clock');

const ADMIN_GROUP = '120363041234567890@g.us';
const OTHER_GROUP = '120363049999999999@g.us';
const MIN = 60_000;

function setup({ group = ADMIN_GROUP } = {}) {
  const clock = fakeClock();
  const cfg = { group };
  const p = createPipeline({ getAdminGroupJid: () => cfg.group, now: clock.now });
  let n = 0;
  const msg = (o = {}) => ({ id: `ID${++n}`, chatJid: '60123456789@s.whatsapp.net', isGroup: false, fromMe: false,
    senderJid: '60123456789@s.whatsapp.net', senderPn: null, senderLid: null, text: 'hi', tsMs: clock.now(), pushName: '', ...o });
  return { p, clock, cfg, msg };
}

test('a fresh direct message is accepted', () => {
  const { p, msg } = setup();
  assert.deepEqual(p.accept(msg()), { ok: true });
});

test('own messages, status, broadcast lists and newsletters are dropped', () => {
  const { p, msg } = setup();
  const drops = [
    [msg({ fromMe: true }), 'from_me'],
    [msg({ chatJid: 'status@broadcast' }), 'not_a_chat'],
    [msg({ chatJid: '1234567890@broadcast' }), 'not_a_chat'],
    [msg({ chatJid: '120363000000000000@newsletter' }), 'not_a_chat'],
    [msg({ chatJid: '' }), 'not_a_chat'],
  ];
  for (const [m, why] of drops) assert.deepEqual(p.accept(m), { ok: false, why }, m.chatJid);
});

test('only the configured admin group gets through; the group is read on every call', () => {
  const { p, msg, cfg } = setup();
  assert.deepEqual(p.accept(msg({ chatJid: ADMIN_GROUP, isGroup: true })), { ok: true });
  assert.deepEqual(p.accept(msg({ chatJid: OTHER_GROUP, isGroup: true })), { ok: false, why: 'other_group' });
  cfg.group = OTHER_GROUP;
  assert.deepEqual(p.accept(msg({ chatJid: OTHER_GROUP, isGroup: true })), { ok: true });
  assert.deepEqual(p.accept(msg({ chatJid: ADMIN_GROUP, isGroup: true })), { ok: false, why: 'other_group' });
  cfg.group = '';
  assert.deepEqual(p.accept(msg({ chatJid: OTHER_GROUP, isGroup: true })), { ok: false, why: 'other_group' },
    'no admin group set: every group is ignored');
});

test('a message more than 10 minutes old on the server clock is dropped', () => {
  const { p, msg, clock } = setup();
  const t = clock.now();
  clock.advance(11 * MIN);
  assert.deepEqual(p.accept(msg({ tsMs: t })), { ok: false, why: 'stale' });
  assert.deepEqual(p.accept(msg({ tsMs: clock.now() - 9 * MIN })), { ok: true });
  assert.deepEqual(p.accept(msg({ tsMs: null })), { ok: false, why: 'stale' }, 'no timestamp fails closed');
});

test('a message id already seen is dropped, even from another chat form', () => {
  const { p, msg } = setup();
  const m = msg({ id: 'ABC' });
  assert.deepEqual(p.accept(m), { ok: true });
  assert.deepEqual(p.accept({ ...m }), { ok: false, why: 'duplicate' });
  assert.deepEqual(p.accept({ ...m, chatJid: '201234567890123@lid' }), { ok: false, why: 'duplicate' });
});

test('a dropped message is not remembered, so it does not block a later valid one', () => {
  const { p, msg } = setup({ group: '' });
  const m = msg({ id: 'XYZ', chatJid: OTHER_GROUP, isGroup: true });
  assert.equal(p.accept(m).ok, false);
  assert.equal(p.accept({ ...m, chatJid: '60123456789@s.whatsapp.net', isGroup: false }).ok, true);
});

test('seenIds never exceeds its cap of 20,000', () => {
  const { p, msg } = setup();
  for (let i = 0; i < 25_000; i++) p.accept(msg());
  assert.equal(p.seenSize(), 20_000);
});
