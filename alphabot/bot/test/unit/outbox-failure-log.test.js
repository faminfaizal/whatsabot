'use strict';
// A failed WhatsApp send is logged with its kind, and the sweep that retries it says which registration it is for, so the
// repeating "a WhatsApp send failed" can be traced (2026-12-09). The log carries the error's type, code and status, the
// lane, and a registration's own ref (RG-0001); never the error message, a name, a staff ID or a number (constitution VII).
const test = require('node:test');
const assert = require('node:assert/strict');
const { waHarness } = require('../helpers/waHarness');
const { PLANTED, findLeaks } = require('../helpers/planted');
const { createOutbox } = require('../../lib/wa/outbox');
const { captureLog } = require('../helpers/captureLog');

const NAME = 'Planted Name Zulkifli';
const STAFF_ID = 'PLT-77331';
const NUMBER = PLANTED.phone.slice(1);
const form = ['JOIN', `Name: ${NAME}`, `Staff ID: ${STAFF_ID}`, 'Department: NOC', 'Reason: Check OLT status'].join('\n');
// Real timers that keep the event loop alive (the outbox unrefs the timers it gets from setTimeout itself, and then an awaited send never finishes).
const setTimer = (fn, ms) => ({ t: setTimeout(fn, ms) });
const clearTimer = x => clearTimeout(x.t);
const boom = () => Object.assign(new Error(`${NAME} ${NUMBER} ${STAFF_ID}`), { code: 'ECONNRESET', output: { statusCode: 428 } });

test('the outbox warning names the error type, code, status and lane, and nothing from the message', async () => {
  const { log, text } = captureLog();
  const outbox = createOutbox({ send: async () => { throw boom(); }, log, gapMs: 0, setTimer, clearTimer });
  assert.deepEqual(await outbox.send('x@s.whatsapp.net', 'hello'), { ok: false, why: 'failed' });
  assert.deepEqual(await outbox.send('x@s.whatsapp.net', 'hello', { lane: 'low' }), { ok: false, why: 'failed' });
  assert.match(text(), /outbox: a WhatsApp send failed \(Error ECONNRESET 428, text, normal lane\)/);
  assert.match(text(), /outbox: a WhatsApp send failed \(Error ECONNRESET 428, text, low lane\)/);

  const odd = createOutbox({ send: async () => { throw Object.assign(new Error('x'), { name: `Bad ${NUMBER}`, code: `lower ${NAME}`, statusCode: 99999 }); }, log, gapMs: 0, setTimer, clearTimer });
  await odd.send('x@s.whatsapp.net', 'hello');
  assert.match(text(), /a WhatsApp send failed \(Error, text, normal lane\)/, 'values that do not match the patterns are dropped');
  assert.deepEqual(findLeaks(text()), []);
  for (const planted of [NAME, STAFF_ID, NUMBER]) assert.ok(!text().includes(planted));
});

test('sweeps say which registration a failing summary and a failing outcome message are for', async t => {
  const h = await waHarness(t, { approvers: [{ phone: '60199998888', displayName: 'Approver' }] });
  h.fb.settings.failSends = true;
  h.fb.settings.failError = boom();
  await h.dm(NUMBER, form);                          // RG-0001 is created; its summary can't be posted
  await h.drain(70_000);                             // a sweep tries again
  assert.match(h.cap.text(), /summary of RG-0001 not posted to the admin group \(failed\), attempt \d of 5, will retry/);
  assert.match(h.cap.text(), /a WhatsApp send failed \(Error ECONNRESET 428, text, normal lane\)/);

  h.fb.settings.failSends = false;
  await h.drain(70_000);                             // posted at last
  h.fb.settings.failSends = true;
  const decided = h.flows.registrations.decide('RG-0001', 'reject', { type: 'admin', id: 'siti' }, 'dashboard', { reason: 'No' }, 'A-DDDDDD');
  await h.drain(70_000);                             // the outcome message fails and is retried by the sweep (paced sends finish only as the clock moves)
  await decided;
  assert.match(h.cap.text(), /outcome message to RG-0001 not sent \(failed\), attempt \d of 5, will retry/);

  const out = h.cap.text();
  for (const planted of [NAME, STAFF_ID, NUMBER, 'Check OLT status']) assert.ok(!out.includes(planted), `log contains ${planted}`);
  assert.deepEqual(findLeaks(out), []);
});
