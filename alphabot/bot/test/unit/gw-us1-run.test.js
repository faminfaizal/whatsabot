'use strict';
// T022, US1 functional test (FR-001 to FR-009): staff run a lookup from WhatsApp, on the fake WhatsApp module, the
// in-memory catalog and the fake fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const { gatewaySetup, BASE } = require('../helpers/gatewayApp');
const messages = require('../../lib/wa/messages');

const REF = /Q-[0-9A-HJKMNP-TV-Z]{6}/;

test('US1: a granted command runs, with the listed spelling used upstream and one command_ok record', async t => {
  const { h, upstream, ids, addUser, grant, send, records, lastTo } = await gatewaySetup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version);

  await send(phone, '  *olt   version   olt-kl-01* ');
  assert.deepEqual(h.fetch.urls(), [`${BASE}/api/olt/huawei/OLT-KL-01/version`], 'the listed spelling, not the typed one');
  assert.equal(h.fetch.calls[0].method, 'GET');
  const reply = lastTo(phone);
  assert.match(reply, /version: MA5800V100R018/);
  assert.match(reply, /uptime: 12 days/);

  const [r] = records('command_ok');
  assert.equal(records('command_ok').length, 1);
  assert.match(r.request_id, /^Q-/);
  assert.equal(r.actor_type, 'user');
  assert.match(r.actor_id, /^U-\d+$/);
  assert.equal(r.target, `C-${ids.version}`);
  assert.equal(r.command, 'OLT VERSION');
  assert.deepEqual(r.params, { hostname: 'OLT-KL-01' });
  assert.equal(r.upstream, String(upstream));
  assert.equal(r.http_status, 200);
  assert.equal(r.result, 'ok');
  assert.ok(r.bytes > 0);
  assert.match(r.detail.sha256, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(r).includes('MA5800'), 'the answer is not stored');
  assert.deepEqual(h.env.dropped, []);

  // An alias runs the same command.
  await send(phone, 'olt ver OLT-PJ-02');
  assert.equal(h.fetch.urls().at(-1), `${BASE}/api/olt/huawei/OLT-PJ-02/version`);
});

test('US1: wrong number of values gives the usage line, reaches nothing and writes one command_denied', async t => {
  const { h, ids, addUser, grant, send, records, lastTo } = await gatewaySetup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version);
  for (const text of ['OLT VERSION', 'OLT VERSION OLT-KL-01 extra']) await send(phone, text);
  assert.equal(h.fetch.calls.length, 0);
  assert.equal(lastTo(phone), 'Usage: OLT VERSION <olt>\ne.g. OLT VERSION OLT-KL-01');
  assert.equal(records('command_denied').length, 2);
  assert.deepEqual(records('command_denied')[0].detail, { why: 'usage' });
});

test('US1: an upstream failure gives a friendly reply with a ref, no upstream text, and one command_error', async t => {
  for (const [label, answer, why] of [
    ['500', { status: 500, json: { detail: 'telnet login failed password: hunter2' } }, 'upstream'],
    ['network', { fail: true }, 'upstream'],
    ['bad json', { text: '<html>oops</html>', contentType: 'application/json' }, 'bad_data'],
    ['too large', { oversize: 2_000_000 }, 'too_large'],
  ]) {
    await t.test(label, async tt => {
      const { h, ids, addUser, grant, send, records, lastTo } = await gatewaySetup(tt);
      const phone = await addUser();
      await grant('STAFF', ids.version);
      h.fetch.on(/\/version$/, answer);
      await send(phone, 'OLT VERSION OLT-KL-01');
      const reply = lastTo(phone);
      assert.match(reply, /^Sorry, could not get this now\. Ref Q-/);
      for (const leak of ['hunter2', 'telnet', 'oops', '10.49.39.144', '500', 'password']) assert.ok(!reply.includes(leak), leak);
      const [r] = records('command_error');
      assert.equal(records('command_error').length, 1);
      assert.equal(r.detail.why, why);
      assert.ok(reply.includes(r.request_id), 'the ref in the reply finds the record');
      assert.ok(!JSON.stringify(h.env.records).includes('hunter2'));
    });
  }
});

test('US1: a timeout is a command_error with why timeout', async t => {
  const { h, ids, addUser, grant, records, lastTo } = await gatewaySetup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version);
  h.fetch.on(/\/version$/, { hang: true });
  await h.dm(phone, 'OLT VERSION OLT-KL-01', {}, 14_000);
  assert.equal(records('command_error').length, 0, 'still waiting');
  await h.drain(2000);
  await h.flows.gateway.idle();
  await h.drain(10_000);
  assert.deepEqual(records('command_error').map(r => r.detail.why), ['timeout']);
  assert.match(lastTo(phone), REF);
});

test('US1: a role without the grant, a disabled command and a disabled upstream all refuse without a call', async t => {
  const { h, ids, upstream, addUser, grant, send, records, lastTo } = await gatewaySetup(t);
  const noc = await addUser({ role: 'NOC' });
  await grant('STAFF', ids.version);
  await send(noc, 'OLT VERSION OLT-KL-01');
  assert.equal(lastTo(noc), messages.staff('cmdNotAllowed', 'en'));

  const staff = await addUser();
  await h.catalog.updateCommand(null, ids.version, { enabled: false });
  h.flows.view.invalidate();
  await send(staff, 'OLT VERSION OLT-KL-01');
  assert.equal(lastTo(staff), messages.staff('cmdNotAllowed', 'en'));

  await h.catalog.updateCommand(null, ids.version, { enabled: true });
  await h.catalog.updateUpstream(null, upstream, { enabled: false });
  h.flows.view.invalidate();
  await send(staff, 'OLT VERSION OLT-KL-01');
  assert.equal(h.fetch.calls.length, 0);
  assert.deepEqual(records('command_denied').map(r => r.detail.why), ['not_allowed', 'disabled', 'upstream_off']);
});

test('US1: a chat message keeps the notice (now pointing at MENU) and writes no record; unknown-looking commands are counted', async t => {
  const { h, ids, addUser, grant, send, records, lastTo } = await gatewaySetup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version);
  await send(phone, 'hello there');
  assert.match(lastTo(phone), /Send MENU/);
  const sent = h.to(phone).length;
  await send(phone, 'olt foo x');
  assert.equal(h.to(phone).length, sent, 'the notice only once a day');
  assert.equal(h.fetch.calls.length, 0);
  assert.equal(records('command_ok').length + records('command_denied').length, 0);
});

test('US1: strangers, suspended and expired users never reach the gateway', async t => {
  const { h, ids, addUser, grant, send, records } = await gatewaySetup(t);
  await grant('STAFF', ids.version);
  const suspended = await addUser({ state: 'suspended' });
  const expired = await addUser({ expiresAt: new Date(h.clock.now() - 1000) });
  await send('60199990000', 'OLT VERSION OLT-KL-01');
  await send(suspended, 'OLT VERSION OLT-KL-01');
  await send(expired, 'OLT VERSION OLT-KL-01');
  assert.equal(h.fetch.calls.length, 0);
  assert.equal(records('command_ok').length + records('command_denied').length, 0);
});

test('US1: the same message delivered twice runs once', async t => {
  const { h, ids, addUser, grant, send } = await gatewaySetup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version);
  const m = h.fb.textMessage({ from: `${phone}@s.whatsapp.net`, text: 'OLT VERSION OLT-KL-01', ts: h.clock.now() });
  await h.deliverRaw(m);
  await h.deliverRaw(m);
  await h.flows.gateway.idle();
  await h.drain(5000);
  assert.equal(h.fetch.calls.length, 1);
  assert.ok(send);
});

test('US1: when the audit record can\'t be written, no data is delivered', async t => {
  const { h, ids, addUser, grant, send, records, lastTo } = await gatewaySetup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version);
  h.env.failAuditOnce('command_ok');
  await send(phone, 'OLT VERSION OLT-KL-01');
  assert.match(lastTo(phone), /^Sorry, could not get this now\. Ref Q-/);
  assert.ok(!h.to(phone).some(x => x.includes('MA5800')));
  assert.equal(records('command_ok').length, 0);
});

test('US1: ONT INFO takes frame, slot, port and ONT id as separate numbers', async t => {
  const { h, ids, addUser, grant, send, lastTo } = await gatewaySetup(t);
  const phone = await addUser();
  await grant('STAFF', ids.info);
  await send(phone, 'ont info olt-kl-01 0 1 2 5');
  assert.equal(h.fetch.urls()[0], `${BASE}/api/ont/huawei/OLT-KL-01/ont-info/0/1/2/5`);
  assert.match(lastTo(phone), /status: online/);
  await send(phone, 'ONT INFO OLT-KL-01 0/1/2 5 1 1');
  assert.equal(h.fetch.calls.length, 1, '"0/1/2" is not a value');
  assert.match(lastTo(phone), /is not valid for frame/);
});

test('US1: captured log lines and audit records hold no number, staff ID, device name, secret, upstream text or message', async t => {
  const { h, ids, addUser, grant, send } = await gatewaySetup(t);
  const phone = await addUser({ name: 'Siti Aminah' });
  await grant('STAFF', ids.version);
  h.fetch.on(/\/version$/, { json: { version: 'V-planted-9981', password: 'planted-secret-77' } });
  await send(phone, 'OLT VERSION OLT-KL-01');
  h.fetch.on(/\/version$/, { status: 502, json: { detail: 'planted-upstream-text' } });
  await send(phone, 'OLT VERSION OLT-PJ-02');
  const logs = h.cap.text();
  for (const planted of [phone, 'Siti', 'S-1', 'OLT-KL-01', 'OLT-PJ-02', 'planted-secret-77', 'planted-upstream-text', 'V-planted-9981', 'OLT VERSION']) {
    assert.ok(!logs.includes(planted), `log leaked ${planted}`);
  }
  const audit = JSON.stringify(h.env.records);
  for (const planted of [phone, 'Siti', 'planted-secret-77', 'planted-upstream-text', 'V-planted-9981']) {
    assert.ok(!audit.includes(planted), `audit leaked ${planted}`);
  }
});
