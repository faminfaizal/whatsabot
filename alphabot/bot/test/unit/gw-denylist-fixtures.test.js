'use strict';
// T002 (research G2, SC-002; constitution VIII): the path denylist against every operation of the 13 committed
// /openapi.json copies (test/fixtures/openapi/). Test containers never reach the upstreams (constitution I), so the
// fixtures are the contract. A new fixture with a dangerous path that the denylist lets through fails here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { check } = require('../../lib/gateway/denylist');

const DIR = path.join(__dirname, '..', 'fixtures', 'openapi');
const PORTS = [5501, 5502, 5503, 5504, 5505, 5506, 5507, 5510, 5511, 5512, 5513, 5514, 5515];
const specs = PORTS.map(port => ({ port, spec: JSON.parse(fs.readFileSync(path.join(DIR, `${port}.json`), 'utf8')) }));
const operations = specs.flatMap(({ port, spec }) => Object.entries(spec.paths)
  .flatMap(([p, ops]) => Object.keys(ops).map(method => ({ port, method: method.toUpperCase(), path: p }))));

// What a path-substring scan finds in the path with its {placeholders} removed. Independent of denylist.js on purpose.
const SUBSTRINGS = ['delete', 'refresh', 'password', 'passwd', 'credential', 'mac-delete', 'flush-sn', 'release-sn', 'cut', 'shutdown', 'raw', 'current-config'];
const bare = p => p.toLowerCase().replace(/\{[^}]*\}/g, '');

test('the 13 fixtures are all there and hold the operations the plan was written against', () => {
  assert.equal(specs.length, 13);
  assert.ok(operations.length >= 250, `operations: ${operations.length}`);
  for (const port of [5505, 5507, 5514]) assert.ok(operations.some(o => o.port === port && o.method === 'GET'), `port ${port} has GET operations`);
});

test('every path with a destructive or secret term is refused, whatever its method', () => {
  let refused = 0;
  for (const op of operations) {
    const text = bare(op.path);
    const hit = SUBSTRINGS.find(term => text.includes(term));
    if (!hit) continue;
    refused += 1;
    assert.equal(check(op.path).ok, false, `${op.port} ${op.method} ${op.path} must be refused (contains "${hit}")`);
  }
  assert.ok(refused >= 40, `refused paths: ${refused}`);
});

test('no path is refused unless it has a term, and no allowed path has one (token rule, no substring surprises)', () => {
  for (const op of operations) {
    const result = check(op.path);
    const text = bare(op.path);
    const hit = SUBSTRINGS.some(term => text.includes(term));
    assert.equal(!result.ok, hit, `${op.port} ${op.method} ${op.path}: check says ${JSON.stringify(result)}`);
  }
});

// The reviewed list: the paths the plan names (research G2), with their class. `soft` terms are off by default and need
// an admin's explicit choice; `hard` are never allowed.
const REVIEWED = [
  [5505, 'POST', '/api/delete-ont/huawei/{hostname}/delete', 'delete', false],
  [5505, 'GET', '/api/delete-ont/huawei/{hostname}/preview', 'delete', false],
  [5505, 'GET', '/api/delete-ont/huawei/{hostname}/raw', 'delete', false],
  [5505, 'POST', '/api/olt/huawei/{hostname}/refresh/{status_type}', 'refresh', false],
  [5505, 'POST', '/api/interface/nokia7342/{hostname}/release-sn/{interface}/{ont_id}', 'release-sn', false],
  [5505, 'GET', '/api/interface/nokia/{hostname}/flush-sn/{ont_interface}', 'flush-sn', false],
  [5505, 'GET', '/api/ont/zte/{hostname}/7-mac-delete/{mac_address}', 'mac-delete', false],
  [5505, 'GET', '/api/interface/huawei/{hostname}/ont-password/{frame}/{slot}/{port}/{ont_id}', 'password', false],
  [5505, 'GET', '/api/interface/huawei/{hostname}/summary-with-password/{frame}/{slot}/{port}', 'password', false],
  [5505, 'GET', '/api/ont/huawei/{hostname}/by-password/{ont_password}', 'password', false],
  [5505, 'GET', '/api/ont/huawei/{hostname}/find-by-password/{ont_password}', 'password', false],
  [5503, 'GET', '/api/olt-credentials/{olt_id}', 'credentials', false],
  [5506, 'POST', '/api/ibse/user/{user_id}/cut', 'cut', false],
  [5515, 'POST', '/ports/{slot}/{mda}/{port}/shutdown', 'shutdown', false],
  [5515, 'POST', '/ports/{slot}/{mda}/{port}/no-shutdown', 'no-shutdown', false],
  [5505, 'GET', '/api/olt/huawei/{hostname}/raw/lineprofile/{profile_id}', 'raw', true],
  [5505, 'GET', '/api/interface/huawei/{hostname}/display-ont-version-raw/{frame}/{slot}/{port}/{ont_id}', 'raw', true],
  [5505, 'GET', '/api/ont/huawei/{hostname}/current-config/{frame}/{slot}/{port}/{ont_id}', 'current-config', true],
];

test('the reviewed paths are refused with the right class (hard or soft)', () => {
  for (const [port, method, p, term, soft] of REVIEWED) {
    assert.ok(operations.some(o => o.port === port && o.method === method && o.path === p), `${port} ${method} ${p} is in the fixture`);
    const r = check(p);
    assert.equal(r.ok, false, p);
    assert.equal(r.soft, soft, `${p} soft`);
    if (term !== 'no-shutdown') assert.equal(r.term, term, p);
  }
});

test('the seed paths and look-alikes are allowed', () => {
  for (const p of [
    '/api/olt/huawei/{hostname}/version',
    '/api/olt/huawei/{hostname}/board',
    '/api/olt/huawei/list',
    '/api/ont/huawei/{hostname}/ont-info/{frame}/{slot}/{port}/{ont_id}',
    '/api/agghw/cc-interface',
    '/api/nokia/hosts',
    '/api/huawei/mac-vsi',
    '/api/olt/execute/{hostname}',
    '/api/olt/cutover/{hostname}',
    '/api/crawler/{hostname}',
  ]) assert.equal(check(p).ok, true, p);
});

test('placeholders never match, and matching is on whole tokens', () => {
  assert.equal(check('/api/x/{delete}/info').ok, true);
  assert.equal(check('/api/x/{raw_value}').ok, true);
  assert.equal(check('/api/x/DELETE').ok, false, 'case does not matter');
  assert.equal(check('/api/x/ont_password').ok, false, 'underscores split tokens');
  assert.equal(check('/api/x/mac-delete').ok, false);
  assert.equal(check('/api/x/macdelete').ok, true, 'no separator, no token');
  assert.equal(check('/api/x/flush-snapshot').ok, true, 'flush-sn only as its own words');
  assert.equal(check('/api/x/flush-sn').term, 'flush-sn');
  assert.equal(check('/api/x/refresh?x=1').ok, false, 'a query part is ignored for the term search');
  assert.equal(check(undefined).ok, false);
});

test('hard wins over soft when both appear', () => {
  const r = check('/api/raw/delete');
  assert.deepEqual([r.ok, r.soft, r.term], [false, false, 'delete']);
});
