// Run: node --test applicantCommands.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const createApprovalDb = require('./approvalDb');
const { createApplicantCommands } = require('./applicantCommands');

const A = '60111111111@c.us';
const B = '60122222222@c.us';
const req = (o = {}) => ({ clientJid: A, name: 'Ahmad Faiz', carReg: 'WXY1234', start: '2026-11-01', end: '2026-11-30', justification: 'Night shift duty', ...o });

function harness() {
  const approvals = createApprovalDb(new Database(':memory:'));
  const sent = [], cancelled = [], errors = [];
  let t = 1_000_000;
  const commands = createApplicantCommands({
    approvals, now: () => t,
    send: async (to, text) => { sent.push({ to, text }); },
    onCancelled: async ref => { cancelled.push(ref); },
    log: { error: (...a) => errors.push(a.join(' ')) },
  });
  const say = (body, from = A) => commands.handle({ from, fromMe: false, body });
  return { approvals, commands, sent, cancelled, errors, say, tick: ms => { t += ms; } };
}

test('only STATUS / CANCEL direct messages are handled; groups, own messages and chat are not', async () => {
  const h = harness();
  assert.equal(await h.say('hello'), false);
  assert.equal(await h.say('PERMIT'), false);
  assert.equal(await h.say('statuses of things'), false, 'not the keyword');
  assert.equal(await h.commands.handle({ from: '120363@g.us', body: 'STATUS' }), false);
  assert.equal(await h.commands.handle({ from: A, fromMe: true, body: 'STATUS' }), false);
  assert.equal(await h.say('status'), true);
  assert.equal(await h.say('*Cancel*'), true);
});

test('STATUS with nothing on record explains and points to PERMIT', async () => {
  const h = harness();
  await h.say('STATUS');
  assert.match(h.sent[0].text, /no permit requests on record[\s\S]*Send \*PERMIT\*/);
});

test("STATUS lists the applicant's own requests with car reg and a line per state, never someone else's", async () => {
  const h = harness();
  h.approvals.createRequest(req(), 36);                                                          // PP-0001 pending
  const ok = h.approvals.createRequest(req({ carReg: 'ABC1234' }), 36); h.approvals.approve(ok, 'Siti');   // PP-0002
  const no = h.approvals.createRequest(req({ carReg: 'DEF5678' }), 36); h.approvals.reject(no, 'Siti', 'Car park full');   // PP-0003
  h.approvals.createRequest(req({ clientJid: B, carReg: 'ZZZ0001', name: 'Someone Else' }), 36);   // PP-0004 (B's)
  await h.say('status');
  const text = h.sent[0].text;
  assert.ok(text.includes('*PP-0001* · WXY 1234') && text.includes('Waiting for a decision') && text.includes('*CANCEL 0001*'));
  assert.ok(text.includes('ABC 1234') && text.includes('✅ Approved'));
  assert.ok(text.includes('DEF 5678') && text.includes('Reason: Car park full'));
  assert.ok(!text.includes('ZZZ') && !text.includes('Someone Else'));

  h.sent.length = 0;
  await h.say('STATUS pp-3');
  assert.ok(h.sent[0].text.includes('DEF 5678') && !h.sent[0].text.includes('WXY'));
  await h.say('STATUS 4');   // belongs to B
  assert.match(h.sent[1].text, /couldn.t find a request \*PP-0004\* for this number/);
  await h.say('STATUS banana');
  assert.match(h.sent[2].text, /couldn.t find a request \*banana\*/);
});

test('CANCEL with no number withdraws the only pending request and tells the group', async () => {
  const h = harness();
  h.approvals.createRequest(req(), 36);
  await h.say('cancel');
  assert.match(h.sent[0].text, /request \*PP-0001\* has been cancelled/);
  assert.deepEqual(h.cancelled, ['PP-0001']);
  assert.equal(h.approvals.getLog('PP-0001').status, 'CANCELLED');
  await h.say('CANCEL');
  assert.match(h.sent[1].text, /no pending request to cancel/);
});

test('CANCEL asks which when there are several, and CANCEL <n> picks one', async () => {
  const h = harness();
  h.approvals.createRequest(req(), 36);
  h.approvals.createRequest(req({ carReg: 'ABC1234' }), 36);
  await h.say('CANCEL');
  assert.match(h.sent[0].text, /2 pending requests \(PP-0002, PP-0001\)[\s\S]*CANCEL 0002/);
  assert.equal(h.cancelled.length, 0);
  await h.say('CANCEL PP-0001');
  assert.deepEqual(h.cancelled, ['PP-0001']);
  assert.equal(h.approvals.getLog('PP-0002').status, 'PENDING');
});

test("CANCEL cannot touch another number's request or one that is already decided", async () => {
  const h = harness();
  h.approvals.createRequest(req({ clientJid: B }), 36);
  await h.say('CANCEL 1');
  assert.match(h.sent[0].text, /couldn.t find a request \*PP-0001\*/);
  assert.equal(h.approvals.getLog('PP-0001').status, 'PENDING');
  const mine = h.approvals.createRequest(req(), 36); h.approvals.approve(mine, 'Siti');
  await h.say('CANCEL 2');
  assert.match(h.sent[1].text, /can.t be cancelled because it is already approved/);
  assert.equal(h.cancelled.length, 0);
});

test('flood: past 10 commands a minute the number is ignored silently, others unaffected', async () => {
  const h = harness();
  for (let i = 0; i < 10; i++) await h.say('STATUS');
  const n = h.sent.length;
  assert.equal(await h.say('STATUS'), true);
  assert.equal(h.sent.length, n);
  await h.say('STATUS', B);
  assert.equal(h.sent.length, n + 1);
  h.tick(61_000);
  await h.say('STATUS');
  assert.equal(h.sent.length, n + 2, 'allowed again a minute later');
});

test('errors are logged without message text and the applicant gets a polite failure notice', async () => {
  const h = harness();
  h.approvals.listByClient = () => { throw new Error('db locked'); };
  await h.say('STATUS');
  assert.match(h.sent[0].text, /something went wrong/);
  assert.equal(h.errors.length, 1);
  assert.ok(!h.errors[0].includes('STATUS'));
});
