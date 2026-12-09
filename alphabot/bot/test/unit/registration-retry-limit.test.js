'use strict';
// A message WhatsApp keeps refusing is tried 5 times and then given up (2026-12-09), instead of every minute for 24 hours.
//   - an outcome message (approved / rejected / expired) is dropped for good, with the same outcomes_dropped record as one older
//     than 24 h, and is never sent later even when WhatsApp recovers;
//   - a group summary stops being posted (the registration can still be decided on the dashboard);
//   - a message that succeeds after a few failures is sent and forgotten.
const test = require('node:test');
const assert = require('node:assert/strict');
const { waHarness } = require('../helpers/waHarness');
const messages = require('../../lib/wa/messages');

const NAME = 'Planted Name Zulkifli';
const STAFF_ID = 'PLT-77331';
const NUMBER = '60123456789';
const MINUTE = 60_000;
const form = ['JOIN', `Name: ${NAME}`, `Staff ID: ${STAFF_ID}`, 'Department: NOC', 'Reason: Check OLT status'].join('\n');
const count = (text, re) => (text.match(re) || []).length;

const setup = t => waHarness(t, { approvers: [{ phone: '60199998888', displayName: 'Approver' }] });

test('a group summary that WhatsApp refuses 5 times is given up, and not posted later', async t => {
  const h = await setup(t);
  const group = () => h.fb.sent.filter(s => s.jid === h.GROUP);
  h.fb.settings.failSends = true;
  await h.dm(NUMBER, form);                          // RG-0001; attempt 1 at creation
  await h.drain(10 * MINUTE);                        // a sweep a minute

  const out = h.cap.text();
  assert.equal(count(out, /summary of RG-0001 not posted to the admin group \(failed\), attempt \d of 5, will retry/g), 4);
  assert.equal(count(out, /summary of RG-0001 given up after 5 failed attempts; it can still be decided on the dashboard/g), 1);

  h.fb.settings.failSends = false;                   // WhatsApp recovers: the given-up summary is not posted
  await h.drain(5 * MINUTE);
  assert.deepEqual(group(), []);
  assert.equal(count(h.cap.text(), /summary of RG-0001/g), 5, 'no further attempts');
  for (const planted of [NAME, STAFF_ID, NUMBER]) assert.ok(!h.cap.text().includes(planted), `log contains ${planted}`);
});

test('an outcome message that WhatsApp refuses 5 times is dropped for good; one that succeeds on the third try is sent', async t => {
  const h = await setup(t);
  await h.dm(NUMBER, form);                          // RG-0001, its summary posted
  await h.dm('60133334444', form.replace(STAFF_ID, 'S-2'));   // RG-0002
  const decide = ref => h.flows.registrations.decide(ref, 'reject', { type: 'admin', id: 'siti' }, 'dashboard', { reason: 'No' }, 'A-DDDDDD');

  h.fb.settings.failSends = true;
  const first = decide('RG-0001');
  await h.drain(10 * MINUTE);
  await first;
  const out = h.cap.text();
  assert.equal(count(out, /outcome message to RG-0001 not sent \(failed\), attempt \d of 5, will retry/g), 4);
  assert.equal(count(out, /outcome message to RG-0001 given up after 5 failed attempts/g), 1);
  assert.deepEqual(h.events('outcomes_dropped').map(r => r.detail), [{ count: 1 }]);

  h.fb.settings.failSends = false;                   // WhatsApp recovers: RG-0001 stays dropped
  await h.drain(5 * MINUTE);
  assert.ok(!h.to(NUMBER).includes(messages.staff('rejected', 'en', { ref: 'RG-0001' })), 'the dropped outcome is never sent');
  assert.equal(count(h.cap.text(), /outcome message to RG-0001/g), 5, 'no further attempts');

  // Two failures, then success: the message goes out once and nothing is dropped.
  h.fb.settings.failSends = true;
  const second = decide('RG-0002');
  await h.drain(MINUTE + 5000);                      // attempts 1 and 2
  h.fb.settings.failSends = false;
  await h.drain(2 * MINUTE);
  await second;
  assert.equal(count(h.cap.text(), /outcome message to RG-0002 not sent/g), 2);
  assert.ok(!h.cap.text().includes('RG-0002 given up'));
  assert.equal(h.events('outcomes_dropped').length, 1, 'only RG-0001 was dropped');
  assert.equal(h.to('60133334444').filter(text => text === messages.staff('rejected', 'en', { ref: 'RG-0002' })).length, 1, 'sent exactly once');
});
