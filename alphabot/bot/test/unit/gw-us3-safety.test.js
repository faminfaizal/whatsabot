'use strict';
// T031, US3 functional test (FR-012 to FR-019a, constitution II): the gateway can only read, never leaks, and protects
// the devices. Every request that would reach an upstream is recorded by the fake fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const { gatewaySetup, BASE } = require('../helpers/gatewayApp');
const { gate } = require('../helpers/fakeFetch');

const config = upstream => ({ upstreamId: upstream, pathTemplate: '/api/huawei/config', output: { format: 'raw' }, params: [
  { name: 'hostname', in: 'query', type: 'name', preset: 'host', device: true, label_en: 'host', label_ms: 'hos' },
  { name: 'interface', in: 'query', type: 'iface', label_en: 'interface', label_ms: 'antara muka' }] });

test('US3: every request is a GET to the upstream\'s base address plus the template; typed text never picks a host or path', async t => {
  const { h, ids, addUser, grant, send, records } = await gatewaySetup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version);
  for (const value of ['http://evil.example/x', 'user@10.0.0.1', '..\\..\\x', 'a/../../x', 'OLT-KL-01?x=1', 'OLT-KL-01#y', '%2e%2e']) {
    await send(phone, `OLT VERSION ${value}`);
  }
  assert.equal(h.fetch.calls.length, 0);
  assert.equal(records('command_denied').length, 7);
  await send(phone, 'OLT VERSION OLT-KL-01');
  assert.deepEqual(h.fetch.calls.map(c => [c.method, c.url, c.redirect]), [['GET', `${BASE}/api/olt/huawei/OLT-KL-01/version`, 'error']]);
});

test('US3: a destructive path in the catalog (e.g. from an old backup) is refused when run; soft paths need the opt-in', async t => {
  const { h, upstream, addUser, grant, send, records, addCommand, hostParam } = await gatewaySetup(t);
  const phone = await addUser();
  const hard = await addCommand('BAD REFRESH', { upstreamId: upstream, pathTemplate: '/api/olt/huawei/{hostname}/refresh/status', params: [hostParam()] });
  const soft = await addCommand('RAW PROFILE', { upstreamId: upstream, pathTemplate: '/api/olt/huawei/{hostname}/raw/lineprofile', params: [hostParam()] });
  const optedHard = await addCommand('BAD DELETE', { upstreamId: upstream, pathTemplate: '/api/delete-ont/{hostname}', params: [hostParam()], allowSensitivePath: true });
  await grant('STAFF', hard, soft, optedHard);
  await send(phone, 'BAD REFRESH OLT-KL-01');
  await send(phone, 'BAD DELETE OLT-KL-01');
  await send(phone, 'RAW PROFILE OLT-KL-01');
  assert.equal(h.fetch.calls.length, 0, 'a hard path is refused even with the opt-in');
  assert.deepEqual(records('command_denied').map(r => r.detail.why), ['blocked_path', 'blocked_path', 'blocked_path']);

  h.fetch.on('lineprofile', { text: 'profile text' });
  await h.catalog.updateCommand(null, soft, { allowSensitivePath: true });
  h.flows.view.invalidate();
  await send(phone, 'RAW PROFILE OLT-KL-01');
  assert.equal(h.fetch.calls.length, 1, 'the soft class is allowed once an admin opted in');
});

test('US3: a freely typed value that is a denied word is refused in the built path', async t => {
  const { h, upstream, addUser, grant, send, records, addCommand } = await gatewaySetup(t);
  const phone = await addUser();
  const id = await addCommand('ANY SECTION', { upstreamId: upstream, pathTemplate: '/api/{section}/info',
    params: [{ name: 'section', in: 'path', type: 'name', label_en: 'section', label_ms: 'seksyen' }] });
  await grant('STAFF', id);
  await send(phone, 'ANY SECTION delete');
  assert.equal(h.fetch.calls.length, 0);
  assert.deepEqual(records('command_denied').map(r => r.detail.why), ['blocked_path']);
});

test('US3: an interface name runs only with allow_iface on, as an encoded query value', async t => {
  const { h, upstream, addUser, grant, send, records, addCommand } = await gatewaySetup(t);
  const phone = await addUser();
  const id = await addCommand('METRO CONFIG', config(upstream));
  await grant('STAFF', id);
  await send(phone, 'METRO CONFIG SW-1 GigabitEthernet0/0/1');
  assert.equal(h.fetch.calls.length, 0);
  assert.deepEqual(records('command_denied').map(r => r.detail.why), ['blocked_path']);

  await h.catalog.setSetting(null, 'allowIface', true);
  h.flows.view.invalidate();
  h.fetch.on('/api/huawei/config', { text: 'interface config' });
  await send(phone, 'METRO CONFIG SW-1 GigabitEthernet0/0/1');
  assert.deepEqual(h.fetch.urls(), [`${BASE}/api/huawei/config?hostname=SW-1&interface=GigabitEthernet0%2F0%2F1`]);
  await send(phone, 'METRO CONFIG SW-1 ../0/0/1');
  assert.equal(h.fetch.calls.length, 1);
});

test('US3: a redirect is an error, and secrets in the answer never leave the bot', async t => {
  const { h, ids, addUser, grant, send, records, lastTo } = await gatewaySetup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version, ids.list);
  h.fetch.on(/\/version$/, { redirect: true });
  await send(phone, 'OLT VERSION OLT-KL-01');
  assert.deepEqual(records('command_error').map(r => r.detail.why), ['upstream']);

  h.fetch.on(/\/version$/, { json: { version: 'R018', password: 'planted-pw', snmp: { community: 'planted-comm' }, note: 'secret: planted-note' } });
  await send(phone, 'OLT VERSION OLT-KL-01');
  const reply = lastTo(phone);
  for (const planted of ['planted-pw', 'planted-comm', 'planted-note']) assert.ok(!reply.includes(planted), planted);
  assert.ok(reply.includes('••••'));

  // A long table goes as a file, and the file is redacted too.
  h.fetch.on('/api/olt/huawei/list', { json: Array.from({ length: 150 }, (_, i) => ({ name: `OLT-${i}`, ont_password: 'planted-file', info: 'x'.repeat(20) })) });
  await send(phone, 'OLT LIST');
  const content = h.contentTo(phone).at(-1);
  assert.equal(content.fileName, 'olt-list.csv');
  assert.equal(content.mimetype, 'text/csv');
  assert.ok(!content.document.toString('utf8').includes('planted-file'));
  assert.ok(!JSON.stringify(h.env.records).includes('planted'), 'no record holds the answer');
});

test('US3: one call per device at a time, and a 10 s cooldown after a live-device call', async t => {
  const { h, ids, addUser, grant, records, lastTo } = await gatewaySetup(t);
  const [a, b] = [await addUser(), await addUser()];
  await grant('STAFF', ids.version, ids.info);
  const g = gate();
  h.fetch.on(/OLT-KL-01\/version$/, { gate: g.promise, json: { version: 'x' } });
  await h.dm(a, 'OLT VERSION OLT-KL-01', {}, 100);
  await h.dm(b, 'OLT VERSION olt-kl-01', {}, 100);
  await h.drain(3000);
  assert.equal(h.fetch.calls.length, 1, 'the second one never reaches the upstream');
  assert.match(lastTo(b), /^This device is busy\. Try again in \d+ seconds\.$/);
  assert.deepEqual(records('command_denied').map(r => r.detail.why), ['device_busy']);
  await h.dm(b, 'OLT VERSION OLT-PJ-02', {}, 100);
  await h.drain(2500);
  assert.equal(h.fetch.calls.length, 2, 'another device is free');
  g.open();
  await h.finishCommands();

  await h.dm(a, 'ONT INFO OLT-PJ-02 0 1 2 5', {}, 100);
  await h.finishCommands(2000);
  await h.dm(b, 'ONT INFO OLT-PJ-02 0 1 2 6', {}, 100);
  await h.finishCommands(3000);
  assert.equal(h.fetch.calls.length, 3, 'cooling down');
  assert.match(lastTo(b), /^This device is busy\./);
  await h.drain(10_000);
  await h.dm(b, 'ONT INFO OLT-PJ-02 0 1 2 6', {}, 100);
  await h.finishCommands();
  assert.equal(h.fetch.calls.length, 4);
});

test('US3: at most 4 calls in flight; a fifth waits 5 s, then gets the busy reply', async t => {
  const { h, ids, addUser, grant, records, lastTo } = await gatewaySetup(t);
  await grant('STAFF', ids.list);
  const users = [];
  for (let i = 0; i < 5; i++) users.push(await addUser());
  const g = gate();
  h.fetch.on('/api/olt/huawei/list', { gate: g.promise, json: ['OLT-KL-01'] });
  for (const u of users) await h.dm(u, 'OLT LIST', {}, 100);
  assert.equal(h.fetch.calls.length, 4, 'a command with no device takes no device lock, only a slot');
  await h.drain(8000);
  assert.match(lastTo(users[4]), /^The bot is busy\..*Ref Q-/);
  assert.deepEqual(records('command_denied').map(r => r.detail.why), ['busy']);
  g.open();
  await h.finishCommands(15_000);
  assert.equal(records('command_ok').length, 4);
});
