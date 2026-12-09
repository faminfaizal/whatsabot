'use strict';
// T003 (research G3, SC-003; constitution II and VIII): parameter injection for every type, the interface-name
// exception (constitution v1.2.0) and the upstream base-URL rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateValue, parseSpec, closest, precheck } = require('../../lib/gateway/params');
const template = require('../../lib/gateway/template');
const upstreamUrl = require('../../lib/gateway/upstreamUrl');

const LIST = ['OLT-KL-01', 'OLT-PJ-02'];
const P = {
  list: { name: 'hostname', in: 'path', type: 'list', source: { kind: 'fixed', values: LIST }, label_en: 'OLT', label_ms: 'OLT' },
  int: { name: 'slot', in: 'path', type: 'int', min: 0, max: 20, label_en: 'Slot', label_ms: 'Slot' },
  name: { name: 'ref', in: 'query', type: 'name', preset: 'word', label_en: 'Ref', label_ms: 'Rujukan' },
  host: { name: 'h', in: 'query', type: 'name', preset: 'host', label_en: 'Host', label_ms: 'Hos' },
  iface: { name: 'interface', in: 'query', type: 'iface', label_en: 'Interface', label_ms: 'Antara muka' },
};
const ctx = { allowIface: true, listValues: LIST };
const v = (param, raw, c = ctx) => validateValue(param, raw, c);

const INJECTIONS = ['../x', '..', 'a..b', 'a/b', '/x', 'x/', 'a\\b', '%2F', '%2f', 'a%20b', '%', 'a?b', 'a#b', '?x=1', '#frag',
  'a b', ' a', 'a ', 'a\tb', 'a\nb', 'a\rb', 'a\u0000b', 'a\u0007b', 'a\u007fb', 'a b', 'a b', '', 'x'.repeat(65)];

test('every type rejects every injection value before any request could be built', () => {
  for (const type of ['list', 'int', 'name']) {
    for (const bad of INJECTIONS) {
      const param = type === 'name' ? P.name : P[type];
      const out = v(param, bad);
      assert.equal(out.ok, false, `${type} ${JSON.stringify(bad)}`);
    }
  }
  assert.equal(v(P.host, 'a..b').ok, false);
  assert.equal(v(P.host, '.a').ok, false);
  assert.equal(v(P.host, 'a.').ok, false);
  assert.equal(v(P.host, 'sw-1.example').ok, true);
  for (const bad of INJECTIONS) assert.equal(v(P.iface, bad).ok, false, `iface ${JSON.stringify(bad)}`);
  for (const nonString of [null, undefined, 7, {}, [], true]) {
    for (const param of Object.values(P)) assert.equal(v(param, nonString).ok, false, `${param.type} ${String(nonString)}`);
  }
});

test('list: the listed spelling is what is used, case-insensitively; an unknown name gets suggestions', () => {
  assert.deepEqual(v(P.list, 'olt-kl-01'), { ok: true, value: 'OLT-KL-01' });
  const out = v(P.list, 'OLT-KL-1');
  assert.equal(out.ok, false);
  assert.equal(out.why, 'unknown_value');
  assert.deepEqual(out.suggestions, ['OLT-KL-01', 'OLT-PJ-02']);
  assert.equal(v(P.list, 'OLT-KL-01', { allowIface: true, listValues: null }).why, 'list_unavailable', 'no list, no value is passed on');
  assert.deepEqual(closest('zzzzzzzzz', LIST), [], 'far names are not suggestions');
  assert.equal(closest('olt', Array.from({ length: 20 }, (_, i) => `OLT-${i}`)).length, 5, 'at most 5');
});

test('int: whole numbers in range, canonical form', () => {
  assert.deepEqual(v(P.int, '7'), { ok: true, value: '7' });
  assert.deepEqual(v(P.int, '007'), { ok: true, value: '7' });
  for (const bad of ['-1', '1.5', '1e3', '21', 'abc', '0x10', '+3', '9999999999']) assert.equal(v(P.int, bad).ok, false, bad);
});

test('name: preset patterns only', () => {
  assert.equal(v(P.name, 'abc-1_x').ok, true);
  assert.equal(v(P.name, 'a.b').ok, false, 'word has no dots');
  assert.equal(v(P.name, 'x'.repeat(41)).ok, false);
});

test('iface: only with allow_iface on, only strict shapes, rebuilt from parts', () => {
  for (const good of ['GigabitEthernet0/0/1', 'Eth-Trunk1', '1/1/1', 'Eth-Trunk1.100', '1/1/1/1', 'XGigabitEthernet10/0/1', 'Vlanif100',
    '25GE2/0/12', '100GE1/0/1', '10GE1/0/1.100', '40GE0/0/1']) {
    assert.deepEqual(v(P.iface, good), { ok: true, value: good }, good);
  }
  for (const bad of ['Gig0/0/1/', '/Gig0/0/1', '../1/1', '1//1', '1/1', 'Gig0//1', 'Gig/0/1', '1/1/1/1/1', 'Eth-Trunk', '0/0/1.', 'Gig0/0/1.x',
    `Gig${'1/'.repeat(40)}1`, `${'a'.repeat(80)}1`, 'a b1', 'a%2F0/1', 'a?0/1', 'Gig0/0/1#x', '1/1/1\n', 'Gig0/0/1\\x',
    '25GE', '25', '1234GE1/0/1', '25 GE2/0/12', '25GE2/0/12/', '25GE2//12']) {
    assert.equal(v(P.iface, bad).ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(v(P.iface, 'Eth-Trunk1', { allowIface: false }), { ok: false, why: 'iface_off' }, 'refused while allow_iface is 0');
  assert.deepEqual(v(P.iface, '1/1/1', {}), { ok: false, why: 'iface_off' });
  assert.equal(precheck('0/1/2'), false, 'every other type still rejects "/"');
});

test('parseSpec: a saved parameter list is checked and normalised', () => {
  const ok = parseSpec([P.list, P.int, P.iface, { ...P.name, device: false }], ['hostname', 'slot']);
  assert.equal(ok.ok, true);
  assert.equal(ok.params.length, 4);
  const dev = parseSpec([{ ...P.list, device: true }], ['hostname']);
  assert.equal(dev.params[0].device, true);
  const why = (params, ph) => parseSpec(params, ph).why;
  assert.equal(why([{ ...P.list, device: true }, { ...P.int, device: true }], ['hostname', 'slot']), 'device', 'one device parameter at most');
  assert.equal(why([P.list], []), 'placeholders', 'a path parameter without a placeholder');
  assert.equal(why([], ['hostname']), 'placeholders', 'a placeholder without a parameter');
  assert.equal(why([{ ...P.iface, in: 'path' }], ['interface']), 'iface_in_path', 'an interface name never goes in a path');
  assert.equal(why([P.list, P.list], ['hostname']), 'name', 'names are unique');
  assert.equal(why([{ ...P.name, preset: '^.*$' }], []), 'preset', 'no admin-written patterns');
  assert.equal(why([{ ...P.int, min: 5, max: 1 }], ['slot']), 'min');
  assert.equal(why([{ ...P.list, source: { kind: 'fixed', values: ['a/b'] } }], ['hostname']), 'source');
  assert.equal(why([{ ...P.list, source: { kind: 'endpoint', path: '/api/../x' } }], ['hostname']), 'source');
  assert.equal(why([{ ...P.list, source: { kind: 'list', listId: 3 } }], ['hostname']), undefined);
  assert.equal(why([{ ...P.list, extra: 1 }], ['hostname']), 'params', 'unknown keys are refused');
  assert.equal(why(Array.from({ length: 7 }, (_, i) => ({ ...P.name, name: `p${i}` })), []), 'params', 'at most 6');
  assert.equal(why('x', []), 'params');
});

test('template: whole-segment placeholders, encoded values, no raw "/" from a value', () => {
  assert.deepEqual(template.placeholders('/api/olt/huawei/{hostname}/ont-info/{frame}/{slot}'), ['hostname', 'frame', 'slot']);
  assert.equal(template.parse('/api/{a}x/y').ok, false, 'a placeholder must be a whole segment');
  assert.equal(template.parse('/api/../x').ok, false);
  assert.equal(template.parse('/api/x?y=1').ok, false);
  assert.equal(template.parse('/api/x#y').ok, false);
  assert.equal(template.parse('/api/%2e/x').ok, false);
  assert.equal(template.parse('/api/a b').ok, false);
  assert.equal(template.parse('api/x').ok, false, 'starts with /');
  assert.equal(template.parse('/api/{a}/{a}').ok, false, 'a placeholder once');
  const url = template.build('http://10.49.39.144:5505', '/api/olt/huawei/{hostname}/version', { hostname: 'OLT-KL-01' }, []);
  assert.equal(url, 'http://10.49.39.144:5505/api/olt/huawei/OLT-KL-01/version');
  const q = template.build('http://10.49.39.144:5514', '/api/huawei/config', {}, [['hostname', 'SW-1'], ['interface', 'GigabitEthernet0/0/1']]);
  assert.equal(q, 'http://10.49.39.144:5514/api/huawei/config?hostname=SW-1&interface=GigabitEthernet0%2F0%2F1', 'the interface slash is data, encoded');
  assert.throws(() => template.build('http://10.49.39.144:5505', '/api/x/{a}', { a: 'a/b' }, []), /value/);
  assert.throws(() => template.build('http://10.49.39.144:5505', '/api/x/{a}', {}, []), /value/);
  const path = new URL(q).pathname;
  assert.equal(path, '/api/huawei/config');
});

test('upstream base URLs: a private IPv4 literal, http(s), no credentials or path, not the forbidden ports', () => {
  for (const ok of ['http://10.49.39.144:5505', 'http://192.168.1.5:8000', 'https://172.16.0.9:8443', 'http://10.0.0.1:80']) {
    assert.equal(upstreamUrl.parse(ok).ok, true, ok);
  }
  assert.equal(upstreamUrl.parse('http://10.49.39.144:5505/').base, 'http://10.49.39.144:5505', 'a single trailing slash is dropped');
  for (const bad of ['http://localhost:5505', 'http://alpha.local:5505', 'http://127.0.0.1:5505', 'http://8.8.8.8:5505', 'http://172.32.0.1:80',
    'http://10.49.39.144', 'ftp://10.49.39.144:21', 'http://user:pw@10.49.39.144:5505', 'http://10.49.39.144:5505/api', 'http://10.49.39.144:5505?x=1',
    'http://10.49.39.144:5505#x', 'http://10.49.39.144:99999', 'http://10.49.39.144:0', 'http://10.49.39.1444:5505', 'http://[::1]:5505', '', 'x', 7]) {
    assert.equal(upstreamUrl.parse(bad).ok, false, String(bad));
  }
  for (const port of [5501, 5502, 5503, 5504, 5506, 5515]) {
    assert.deepEqual(upstreamUrl.parse(`http://10.49.39.144:${port}`), { ok: false, why: 'forbidden_port' }, String(port));
  }
  for (const port of [5505, 5507, 5510, 5514]) assert.equal(upstreamUrl.parse(`http://10.49.39.144:${port}`).ok, true, String(port));
});
