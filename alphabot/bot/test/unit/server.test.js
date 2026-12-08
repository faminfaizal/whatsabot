'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { main } = require('../../server');
const { captureLog } = require('../helpers/captureLog');
const { findLeaks } = require('../helpers/planted');
const { createFakeEnv } = require('../helpers/fakeEnv');

const ENV = {
  BOT_SECRET: 'Planted-Passw0rd-7731-and-more-than-32-bytes',
  ADMIN_ORIGIN: 'http://10.49.39.144:8061',
  DB_HOST: '10.49.39.144', DB_USER: 'alphabot_app', DB_PASSWORD: 'Planted-Passw0rd-7731', DB_CA_FILE: '/data/mysql-ca.pem',
};

test('a bad config refuses to start with exit code 1 and names the setting only', async () => {
  const cap = captureLog();
  const out = await main({ env: { ...ENV, BOT_SECRET: 'short' }, log: cap.log, listen: false });
  assert.equal(out.code, 1);
  assert.equal(cap.lines.length, 1);
  assert.match(cap.lines[0], /ERROR refusing to start: BOT_SECRET must be at least 32 bytes$/);
  assert.deepEqual(findLeaks(cap.text()), []);
});

test('an unreadable CA file refuses to start without printing its path', async () => {
  const cap = captureLog();
  const out = await main({ env: ENV, log: cap.log, listen: false });   // /data/mysql-ca.pem does not exist in tests
  assert.equal(out.code, 1);
  assert.match(cap.lines[0], /refusing to start: DB_CA_FILE could not be read$/);
  assert.deepEqual(findLeaks(cap.text()), []);
});

const BOOT = { BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: 'Planted-OneTime-5519' };

// Starts main() on the in-memory store and audit, with a pool that records end().
async function start(env, fake = createFakeEnv()) {
  const cap = captureLog();
  const pool = { ended: 0, end: async () => { pool.ended++; } };
  let poolConfig;
  const out = await main({ env, log: cap.log, listen: false, makePool: db => { poolConfig = db; return pool; },
    store: fake.store, audit: fake.audit, makeTransaction: () => fake.transaction });
  return { out, cap, pool, poolConfig, fake };
}

test('a good config builds the pool and the app (no listening in unit tests)', async () => {
  const { out, cap, poolConfig } = await start({ ...ENV, ...BOOT });
  assert.equal(out.code, 0);
  assert.equal(poolConfig.user, 'alphabot_app');
  assert.equal(typeof out.app, 'function');
  assert.deepEqual(cap.lines.map(l => l.replace(/^.*?(INFO|ERROR|WARN)\s*/, '$1 ')),
    ['INFO owner account created from the bootstrap settings']);
  assert.deepEqual(findLeaks(cap.text()), []);
});

test('T039 / FR-001: the first start creates the owner; a later start with other settings changes nothing', async () => {
  const fake = createFakeEnv();
  const first = await start({ ...ENV, ...BOOT }, fake);
  assert.equal(first.out.code, 0);
  assert.deepEqual(fake.events(), ['owner_bootstrapped']);
  const second = await start({ ...ENV, BOT_ADMIN_USER: 'someone', BOT_ADMIN_PASSWORD: 'admin123' }, fake);
  assert.equal(second.out.code, 0, 'weak settings are ignored once an admin exists');
  assert.equal(await fake.store.countAdmins(), 1);
  assert.deepEqual(fake.events(), ['owner_bootstrapped']);
  assert.ok(!second.cap.text().includes('owner account created'));
});

test('T039 / FR-002: missing or weak bootstrap settings on an empty DB exit 1, name the setting and create nothing', async () => {
  for (const [env, msg] of [
    [{ ...ENV }, /refusing to start: BOT_ADMIN_USER must be set/],
    [{ ...ENV, BOT_ADMIN_USER: 'owner' }, /refusing to start: BOT_ADMIN_PASSWORD must be set$/],
    [{ ...ENV, BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: 'admin123' }, /refusing to start: BOT_ADMIN_PASSWORD is too weak/],
  ]) {
    const { out, cap, pool, fake } = await start(env);
    assert.equal(out.code, 1);
    assert.equal(out.app, undefined, 'no app is built');
    assert.match(cap.lines.at(-1), msg);
    assert.ok(!cap.text().includes('admin123'), 'the value is never logged');
    assert.equal(await fake.store.countAdmins(), 0);
    assert.equal(pool.ended, 1, 'the pool is closed');
  }
});

test('T039: a failed audit write during bootstrap exits 1 and creates no owner', async () => {
  const fake = createFakeEnv();
  fake.failAuditOnce('owner_bootstrapped');
  const { out, cap, pool } = await start({ ...ENV, ...BOOT }, fake);
  assert.equal(out.code, 1);
  assert.match(cap.lines.at(-1), /refusing to start: owner bootstrap failed \((AuditUnavailableError|Error)\)$/);
  assert.equal(await fake.store.countAdmins(), 0);
  assert.deepEqual(fake.events(), []);
  assert.equal(pool.ended, 1);
  assert.deepEqual(findLeaks(cap.text()), []);
});

// ---- T029 (feature 002): the WhatsApp service is built with the app and starts unlinked when no login exists ----
test('T029: with no auth folder the WhatsApp service reports not_linked and opens no socket', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { createFakeBaileys } = require('../fixtures/fakeBaileys');
  const { createFakeRegistrationStore } = require('../helpers/fakeRegistrationStore');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alphabot-server-'));
  const fake = createFakeEnv();
  const fb = createFakeBaileys();
  const cap = captureLog();
  const pool = { end: async () => {} };
  try {
    const out = await main({ env: { ...ENV, ...BOOT, WA_AUTH_DIR: path.join(root, 'auth') }, log: cap.log, listen: false,
      makePool: () => pool, store: fake.store, audit: fake.audit, makeTransaction: () => fake.transaction,
      regStore: createFakeRegistrationStore(), baileys: fb, waLogger: {} });
    assert.equal(out.code, 0);
    out.wa.start();
    await new Promise(r => setImmediate(r));
    assert.equal(out.wa.status().status, 'not_linked');
    assert.equal(fb.sockets.length, 0);
    await out.wa.stop();
    assert.deepEqual(findLeaks(cap.text()), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
