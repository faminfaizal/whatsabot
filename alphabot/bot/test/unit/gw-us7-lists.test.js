'use strict';
// T054, US7 functional test (FR-023a, FR-028): values from lists, suggestions for a typo, and a list that can't be read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { gatewaySetup, BASE } = require('../helpers/gatewayApp');
const messages = require('../../lib/wa/messages');

async function withEndpointList(t) {
  const g = await gatewaySetup(t);
  const board = await g.addCommand('OLT BOARD', { upstreamId: g.upstream, pathTemplate: '/api/olt/huawei/{hostname}/board', params: [
    { name: 'hostname', in: 'path', type: 'list', source: { kind: 'endpoint', path: '/api/olt/huawei/list' }, device: true, label_en: 'olt', label_ms: 'olt' }] });
  g.h.fetch.on('/board', { json: { boards: 3 } });
  const phone = await g.addUser();
  await g.grant('STAFF', board, g.ids.version);
  return { ...g, board, phone };
}

test('US7: a near-miss name suggests close ones and writes one command_denied', async t => {
  const { h, phone, send, records, lastTo } = await withEndpointList(t);
  await send(phone, 'OLT VERSION olt-kl-1');
  assert.equal(lastTo(phone), '"olt-kl-1" is not known. Did you mean: OLT-KL-01, OLT-PJ-02?');
  assert.deepEqual(records('command_denied').map(r => r.detail), [{ why: 'unknown_value' }]);
  assert.equal(h.fetch.calls.length, 0, 'a fixed list needs no call');
});

test('US7: an endpoint list is read once, cached for 10 minutes, and used for the listed spelling', async t => {
  const { h, phone, send, lastTo } = await withEndpointList(t);
  await send(phone, 'OLT BOARD olt-kl-01');
  await send(phone, 'OLT BOARD olt-pj-02');
  assert.deepEqual(h.fetch.urls(), [`${BASE}/api/olt/huawei/list`, `${BASE}/api/olt/huawei/OLT-KL-01/board`, `${BASE}/api/olt/huawei/OLT-PJ-02/board`]);
  await h.drain(11 * 60_000);
  await send(phone, 'OLT BOARD olt-kl-01');
  assert.equal(h.fetch.urls().filter(u => u.endsWith('/list')).length, 2, 'read again after 10 minutes');
  assert.match(lastTo(phone), /boards: 3/);
});

test('US7: when the list can\'t be read nothing unchecked is sent, and the reply is the friendly one', async t => {
  const { h, phone, send, records, lastTo } = await withEndpointList(t);
  for (const answer of [{ status: 500, json: {} }, { json: { unexpected: true } }, { text: 'nope', contentType: 'application/json' }, { json: ['bad name', '../x'] }]) {
    h.fetch.on('/api/olt/huawei/list', answer);
    h.fetch.reset();
    await send(phone, 'OLT BOARD OLT-KL-01');
    assert.deepEqual(h.fetch.urls(), [`${BASE}/api/olt/huawei/list`], 'only the list was asked');
    assert.match(lastTo(phone), /^Sorry, could not get this now\. Ref Q-/);
  }
  assert.deepEqual(records('command_error').map(r => r.detail.why), ['upstream', 'upstream', 'upstream', 'upstream']);
});

test('US7: a value list behaves like a fixed list, and a list endpoint with objects uses its name field', async t => {
  const { h, upstream, phone, send, lastTo, addCommand, grant } = await withEndpointList(t);
  const list = await h.catalog.insertValueList(null, 'AGG-HOSTS');
  await h.catalog.addItems(null, list, ['AGG-JB-01']);
  const lldp = await addCommand('AGG LLDP', { upstreamId: upstream, pathTemplate: '/api/agghw/lldp', params: [
    { name: 'hostname', in: 'query', type: 'list', source: { kind: 'list', listId: list }, label_en: 'host', label_ms: 'hos' }] });
  const metro = await addCommand('METRO LLDP', { upstreamId: upstream, pathTemplate: '/api/nokia/lldp', params: [
    { name: 'hostname', in: 'query', type: 'list', source: { kind: 'endpoint', path: '/api/nokia/hosts', field: 'name' }, label_en: 'host', label_ms: 'hos' }] });
  await grant('STAFF', lldp, metro);
  h.fetch.on('/api/agghw/lldp', { json: [{ port: 'x' }] });
  h.fetch.on('/api/nokia/hosts', { json: { hosts: [{ name: 'PE-KL-1' }, { name: 'PE-PG-1' }] } });
  h.fetch.on('/api/nokia/lldp', { json: { neighbours: 2 } });

  await send(phone, 'AGG LLDP agg-jb-01');
  assert.equal(h.fetch.urls().at(-1), `${BASE}/api/agghw/lldp?hostname=AGG-JB-01`);
  await send(phone, 'AGG LLDP agg-xx');
  assert.match(lastTo(phone), /^"agg-xx" is not known\./);
  await send(phone, 'METRO LLDP pe-pg-1');
  assert.equal(h.fetch.urls().at(-1), `${BASE}/api/nokia/lldp?hostname=PE-PG-1`);
  await send(phone, 'METRO LLDP');
  assert.equal(lastTo(phone), messages.staff('cmdUsage', 'en', { usage: 'METRO LLDP <host>', example: '' }));
});
