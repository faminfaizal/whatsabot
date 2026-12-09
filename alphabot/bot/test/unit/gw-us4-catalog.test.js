'use strict';
// T035, US4 functional test (FR-023 to FR-027a, FR-015a): owners and admins manage the catalog through HTTP; staff see
// the change on their next message; auditors only read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { gatewaySetup, BASE } = require('../helpers/gatewayApp');
const { gate } = require('../helpers/fakeFetch');
const { registerCommandRoutes } = require('../../lib/http');
const messages = require('../../lib/wa/messages');

async function setup(t) {
  const g = await gatewaySetup(t);
  const call = await g.admin((app, mw) => registerCommandRoutes(app, { catalog: g.h.flows.catalog, gateway: g.h.flows.gateway, mw, log: g.h.cap.log }));
  return { ...g, call };
}

const boardBody = upstreamId => ({
  keywords: ['OLT BOARD', 'olt   kad'], upstreamId, pathTemplate: '/api/olt/huawei/{hostname}/board',
  descriptionEn: 'Boards of an OLT', descriptionMs: 'Kad pada OLT', example: 'OLT BOARD OLT-KL-01',
  params: [{ name: 'hostname', in: 'path', type: 'list', source: { kind: 'fixed', values: ['OLT-KL-01'] }, device: true, label_en: 'olt', label_ms: 'olt' }],
  output: { format: 'table' }, enabled: true,
});
const events = (h, name) => h.events(name).map(r => [r.actor_id, r.target || null, r.result, r.detail]);

test('US4: create, grant and run a command; edits, disable and delete apply on the next message', async t => {
  const { h, call, upstream, addUser, send, lastTo } = await setup(t);
  const phone = await addUser();
  const created = await call('siti', 'POST', '/api/commands', boardBody(upstream));
  assert.equal(created.status, 201);
  const id = created.json.id;
  assert.deepEqual(events(h, 'command_changed'), [['siti', `C-${id}`, 'ok', { change: 'created' }]]);
  const read = (await call('siti', 'GET', `/api/commands/${id}`)).json;
  assert.deepEqual(read.keywords, ['OLT BOARD', 'OLT KAD']);
  assert.equal(read.timeoutS, 15);

  assert.equal((await call('siti', 'PUT', '/api/roles/1/commands', { commandIds: [id] })).status, 200);
  assert.deepEqual(events(h, 'role_changed').at(-1), ['siti', 'R-1', 'ok', { change: 'commands', commands: 1 }]);

  h.fetch.on('/board', { json: [{ slot: 1, type: 'H901' }] });
  await send(phone, 'olt kad olt-kl-01');
  assert.deepEqual(h.fetch.urls(), [`${BASE}/api/olt/huawei/OLT-KL-01/board`]);
  assert.match(lastTo(phone), /slot\s+type/);

  assert.equal((await call('siti', 'POST', `/api/commands/${id}`, { descriptionEn: 'Board list' })).status, 200);
  assert.deepEqual(events(h, 'command_changed').at(-1), ['siti', `C-${id}`, 'ok', { change: 'edited' }]);
  assert.equal((await call('siti', 'GET', `/api/commands/${id}`)).json.version, 2);
  await send(phone, 'MENU');
  assert.ok(lastTo(phone).includes('Board list'));

  assert.equal((await call('siti', 'POST', `/api/commands/${id}/enabled`, { enabled: false })).status, 200);
  assert.deepEqual(events(h, 'command_changed').at(-1), ['siti', `C-${id}`, 'ok', { change: 'disabled' }]);
  await send(phone, 'OLT BOARD OLT-KL-01');
  assert.equal(lastTo(phone), messages.staff('cmdNotAllowed', 'en'));
  assert.equal(h.fetch.calls.length, 1);

  assert.equal((await call('siti', 'DELETE', `/api/commands/${id}`)).status, 200);
  assert.equal((await call('siti', 'GET', `/api/commands/${id}`)).status, 404);
  assert.deepEqual(h.env.dropped, []);
  assert.ok(!JSON.stringify(h.env.records.filter(r => r.event === 'command_changed')).includes('OLT'), 'no catalog text in a record');
});

test('US4: keyword uniqueness, reserved words and invalid bodies are refused and recorded', async t => {
  const { h, call, upstream } = await setup(t);
  assert.equal((await call('siti', 'POST', '/api/commands', boardBody(upstream))).status, 201);
  const dup = await call('siti', 'POST', '/api/commands', { ...boardBody(upstream), keywords: ['olt KAD'] });
  assert.equal(dup.status, 409);
  assert.equal((await call('siti', 'POST', '/api/commands', { ...boardBody(upstream), keywords: ['olt version'] })).status, 409, 'an existing command');
  for (const keywords of [['MENU'], ['bantuan'], ['STOP OLT'], ['LANG X'], ['X'], ['a b c d e'], ['bad_word'], [], ['OLT X', 'olt x']]) {
    assert.equal((await call('siti', 'POST', '/api/commands', { ...boardBody(upstream), keywords })).status, 400, JSON.stringify(keywords));
  }
  for (const patch of [{ output: { format: 'html' } }, { cacheTtlS: 9999 }, { ratePerMin: 0 }, { descriptionEn: '' }, { upstreamId: 99 },
    { pathTemplate: '/api/../x' }, { params: [] }]) {
    assert.equal((await call('siti', 'POST', '/api/commands', { ...boardBody(upstream), keywords: ['NEW ONE'], ...patch })).status, 400, JSON.stringify(patch));
  }
  const whys = h.events('command_changed').filter(r => r.result === 'denied').map(r => r.detail.why);
  assert.ok(whys.includes('taken') && whys.includes('invalid'));
});

test('US4: destructive paths and forbidden ports are refused on save; soft paths need the opt-in', async t => {
  const { h, call, upstream } = await setup(t);
  for (const pathTemplate of ['/api/olt/huawei/{hostname}/refresh/x', '/api/delete-ont/{hostname}', '/api/ont/{hostname}/ont-password',
    '/api/olt/{hostname}/raw/x']) {
    const res = await call('siti', 'POST', '/api/commands', { ...boardBody(upstream), pathTemplate });
    assert.equal(res.status, 400, pathTemplate);
    assert.equal(res.json.error, 'That path is not allowed.');
  }
  assert.equal((await call('siti', 'POST', '/api/commands', { ...boardBody(upstream), pathTemplate: '/api/olt/{hostname}/raw/x', allowSensitivePath: true })).status, 201);
  assert.ok(h.events('command_changed').some(r => r.detail && r.detail.why === 'blocked_path'));

  for (const baseUrl of ['http://10.49.39.144:5503', 'http://10.49.39.144:5515']) {
    assert.equal((await call('siti', 'POST', '/api/upstreams', { name: 'BAD', baseUrl })).status, 400, baseUrl);
  }
  assert.equal((await call('siti', 'POST', '/api/upstreams', { name: 'BAD', baseUrl: 'http://example.com:5505' })).status, 400);
  assert.deepEqual(h.events('upstream_changed').map(r => r.detail.why), ['forbidden_port', 'forbidden_port', 'invalid']);
});

test('US4: interface commands can\'t be created or enabled while allow_iface is off', async t => {
  const { h, call, upstream } = await setup(t);
  const body = { keywords: ['METRO PORT'], upstreamId: upstream, pathTemplate: '/api/nokia/port', descriptionEn: 'Port', descriptionMs: 'Port',
    params: [{ name: 'interface', in: 'query', type: 'iface', label_en: 'interface', label_ms: 'antara muka' }], output: { format: 'kv' } };
  const refused = await call('siti', 'POST', '/api/commands', body);
  assert.equal(refused.status, 409);
  assert.equal(h.events('command_changed').at(-1).detail.why, 'iface_off');
  await h.catalog.setSetting(null, 'allowIface', true);
  assert.equal((await call('siti', 'POST', '/api/commands', body)).status, 201);
});

test('US4: an auditor reads the catalog without grant details; every write is refused and recorded', async t => {
  const { h, call, upstream, ids, grant } = await setup(t);
  await grant('STAFF', ids.version);
  const list = (await call('carol', 'GET', '/api/commands')).json.items;
  assert.equal(list.find(c => c.id === ids.version).granted, 1, 'a count, not role ids');
  assert.deepEqual((await call('siti', 'GET', '/api/commands')).json.items.find(c => c.id === ids.version).granted, [1]);
  assert.equal((await call('carol', 'GET', '/api/roles/1/commands')).json.commandCount, 1);
  for (const [method, path, body] of [
    ['POST', '/api/commands', boardBody(upstream)], ['POST', `/api/commands/${ids.version}`, { enabled: false }],
    ['DELETE', `/api/commands/${ids.version}`], ['POST', '/api/upstreams', { name: 'X', baseUrl: BASE }],
    ['DELETE', `/api/upstreams/${upstream}`], ['POST', '/api/value-lists', { name: 'X1', items: [] }],
    ['PUT', '/api/roles/1/commands', { commandIds: [] }], ['POST', '/api/roles/1/grant-upstream', { upstreamId: upstream, grant: true }],
    ['POST', '/api/roles/1/limits', { ratePerMin: 5, ratePerDay: null }], ['POST', '/api/settings/limits', { ratePerMin: 5, ratePerDay: 50 }],
    ['POST', `/api/commands/${ids.version}/test`, { values: ['OLT-KL-01'] }], ['POST', `/api/upstreams/${upstream}/spec`, {}],
  ]) {
    assert.equal((await call('carol', method, path, body)).status, 403, `${method} ${path}`);
  }
  assert.equal((await call('carol', 'GET', '/api/value-lists/1')).status, 403);
  assert.equal(h.fetch.calls.length, 0);
  assert.ok(h.env.records.filter(r => r.detail && r.detail.why === 'not_allowed').length >= 12);
  assert.equal(h.catalog._db().commands.size, 3, 'nothing changed');
});

test('US4: an edit while a command is running doesn\'t change that run', async t => {
  const { h, call, ids, addUser, grant, lastTo } = await setup(t);
  const phone = await addUser();
  await grant('STAFF', ids.version);
  const g = gate();
  h.fetch.on(/\/version$/, { gate: g.promise, json: { version: 'before-edit' } });
  await h.dm(phone, 'OLT VERSION OLT-KL-01', {}, 100);
  assert.equal((await call('siti', 'POST', `/api/commands/${ids.version}`, { enabled: false })).status, 200);
  g.open();
  await h.finishCommands(5000);
  assert.match(lastTo(phone), /before-edit/);
});

test('US4: upstreams with commands can\'t be deleted; value lists hold 500 names and can\'t be deleted while used', async t => {
  const { h, call, upstream, addCommand } = await setup(t);
  assert.equal((await call('siti', 'DELETE', `/api/upstreams/${upstream}`)).status, 409);
  const spare = (await call('siti', 'POST', '/api/upstreams', { name: 'METRO', baseUrl: 'http://10.49.39.144:5514' })).json.id;
  assert.equal((await call('siti', 'DELETE', `/api/upstreams/${spare}`)).status, 200);

  const list = (await call('siti', 'POST', '/api/value-lists', { name: 'AGG-HOSTS', items: Array.from({ length: 499 }, (_, i) => `sw-${i}`) })).json.id;
  assert.equal((await call('siti', 'POST', `/api/value-lists/${list}`, { add: ['a-1', 'a-2'] })).status, 400, 'over 500');
  assert.equal((await call('siti', 'POST', `/api/value-lists/${list}`, { add: ['a-1'], remove: ['sw-0'] })).status, 200);
  assert.deepEqual(events(h, 'command_changed').at(-1), ['siti', `VL-${list}`, 'ok', { change: 'list_items', added: 1, removed: 1 }]);
  assert.equal((await call('siti', 'POST', `/api/value-lists/${list}`, { add: ['bad value'] })).status, 400);

  await addCommand('AGG LLDP', { upstreamId: upstream, pathTemplate: '/api/agghw/lldp',
    params: [{ name: 'hostname', in: 'query', type: 'list', source: { kind: 'list', listId: list }, label_en: 'host', label_ms: 'hos' }] });
  assert.equal((await call('siti', 'DELETE', `/api/value-lists/${list}`)).status, 409);
  assert.equal((await call('siti', 'GET', '/api/value-lists')).json.items[0].commands, 1);
});

test('US4: grant every enabled command of an upstream to a role in one action, with one record', async t => {
  const { h, call, upstream, ids, noc, addUser, send, lastTo } = await setup(t);
  const phone = await addUser({ role: 'NOC' });
  await h.catalog.updateCommand(null, ids.info, { enabled: false });
  const res = await call('siti', 'POST', `/api/roles/${noc}/grant-upstream`, { upstreamId: upstream, grant: true });
  assert.deepEqual([res.status, res.json], [200, { changed: 2 }]);
  assert.deepEqual(events(h, 'role_changed').at(-1), ['siti', `R-${noc}`, 'ok', { change: 'granted', commands: 2, upstream }]);
  await send(phone, 'MENU');
  assert.ok(lastTo(phone).includes('OLT VERSION') && !lastTo(phone).includes('ONT INFO'));
  assert.deepEqual((await call('siti', 'POST', `/api/roles/${noc}/grant-upstream`, { upstreamId: upstream, grant: false })).json, { changed: 2 });
  await send(phone, 'MENU');
  assert.equal(lastTo(phone), messages.staff('menuEmpty', 'en'));
});
