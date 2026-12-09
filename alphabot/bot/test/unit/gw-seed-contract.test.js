'use strict';
// T036 (constitution VIII; FR-027, FR-027b): every seeded command exists in its upstream's API description (the committed
// copy), is a GET, passes the denylist and parses; seeding twice adds nothing, a deleted command stays deleted, and no
// role is granted anything.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const seed = require('../../seed/commands.json');
const denylist = require('../../lib/gateway/denylist');
const template = require('../../lib/gateway/template');
const { parseSpec } = require('../../lib/gateway/params');
const { parseKeywords, createCatalogService } = require('../../lib/gateway/catalogService');
const { createCatalogView } = require('../../lib/gateway/catalogView');
const { createFakeCatalogStore } = require('../helpers/fakeCatalogStore');
const { createFakeRegistrationStore } = require('../helpers/fakeRegistrationStore');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');

const spec = port => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'openapi', `${port}.json`), 'utf8'));
const portOf = name => seed.upstreams.find(u => u.name === name).port;
const IFACE_COMMANDS = ['AGG HW CONFIG', 'AGG HW IPINT', 'AGG ZTE IPINT', 'METRO HUAWEI CONFIG', 'METRO HUAWEI MAC-INTERFACE',
  'METRO HUAWEI SERVICES', 'METRO NOKIA PORT', 'METRO NOKIA SERVICES'];

test('the seed holds 3 upstreams (the MVP ports) and 26 commands with unique keywords', () => {
  assert.deepEqual(seed.upstreams.map(u => [u.name, u.port]), [['AMCC', 5505], ['AGG', 5507], ['METRO', 5514]]);
  assert.equal(seed.commands.length, 26);
  assert.equal(new Set(seed.commands.map(c => c.keyword)).size, 26);
  for (const c of seed.commands) assert.ok(parseKeywords([c.keyword, ...c.aliases]), c.keyword);
});

test('every seeded path is a GET in its upstream\'s API description, with parameters that exist there', () => {
  for (const c of seed.commands) {
    const doc = spec(portOf(c.upstream));
    const op = doc.paths[c.path] && doc.paths[c.path].get;
    assert.ok(op, `${c.keyword}: GET ${c.path} is in ${portOf(c.upstream)}`);
    const parsed = template.parse(c.path);
    assert.equal(parsed.ok, true, c.path);
    const declared = new Map((op.parameters || []).map(p => [`${p.in}:${p.name}`, p]));
    for (const p of c.params) assert.ok(declared.has(`${p.in}:${p.name}`), `${c.keyword}: ${p.in} ${p.name}`);
    for (const p of (op.parameters || []).filter(x => x.required)) {
      assert.ok(c.params.some(q => q.name === p.name && q.in === p.in), `${c.keyword}: required ${p.name}`);
    }
    for (const p of c.params) {
      if (p.source && p.source.kind === 'endpoint') assert.ok(doc.paths[p.source.path] && doc.paths[p.source.path].get, p.source.path);
    }
    const params = c.params.map(p => (p.source && p.source.kind === 'list' ? { ...p, source: { kind: 'list', listId: 1 } } : p));
    assert.deepEqual(parseSpec(params, parsed.placeholders).why, undefined, `${c.keyword} parses`);
  }
});

test('no seeded path is destructive or secret; the interface commands, config ones included, start disabled', () => {
  for (const c of seed.commands) {
    assert.equal(denylist.check(c.path).ok, true, c.path);
    for (const p of c.params) if (p.source && p.source.kind === 'endpoint') assert.equal(denylist.check(p.source.path).ok, true, p.source.path);
  }
  assert.deepEqual(seed.commands.filter(c => !c.enabled).map(c => c.keyword).sort(), IFACE_COMMANDS);
  assert.deepEqual(seed.commands.filter(c => c.params.some(p => p.type === 'iface')).map(c => c.keyword).sort(), IFACE_COMMANDS);
});

test('seeding adds everything once, grants nothing, writes one system record, and never brings back a deleted command', async () => {
  const env = createFakeEnv();
  const regStore = createFakeRegistrationStore();
  const store = createFakeCatalogStore(regStore, env);
  const view = createCatalogView({ store, reader: null });
  const cap = captureLog();
  const catalog = createCatalogService({ store, view, audit: env.audit, transaction: env.transaction, reader: null, log: cap.log });

  const first = await catalog.seed(seed, { upstreamHost: '10.49.39.144' });
  assert.deepEqual([first.ok, first.seeded, first.commands, first.upstreams], [true, true, 26, 3]);
  assert.deepEqual((await store.listUpstreams()).map(u => u.baseUrl).sort(),
    ['http://10.49.39.144:5505', 'http://10.49.39.144:5507', 'http://10.49.39.144:5514']);
  assert.deepEqual(await store.listGrants(), [], 'deny by default');
  assert.deepEqual(env.records.map(r => [r.actor_type, r.event, r.detail]), [['system', 'command_changed', { change: 'seeded', count: 26 }]]);
  assert.deepEqual((await store.listValueLists()).map(l => [l.name, l.itemCount]), [['AGG-HOSTS', 0]]);

  const [one] = await store.listCommands();
  await store.deleteCommand(null, one.id);
  const again = await catalog.seed(seed, { upstreamHost: '10.49.39.144' });
  assert.equal(again.seeded, false);
  assert.equal((await store.listCommands()).length, 25, 'the deleted command stays deleted');
  assert.equal(env.records.length, 1);
  assert.match(cap.text(), /catalog seeded \(26 commands, 3 upstreams\)/);
});
