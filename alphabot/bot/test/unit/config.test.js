'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig, bootstrapSettings, ConfigError } = require('../../lib/config');

const SECRET = 'S3cret-'.repeat(6);   // 42 bytes
const BASE = Object.freeze({
  BOT_SECRET: SECRET,
  ADMIN_ORIGIN: 'http://10.49.39.144:8061',
  DB_HOST: '10.49.39.144',
  DB_PORT: '3306',
  DB_USER: 'alphabot_app',
  DB_PASSWORD: 'db-Password-planted-1',
  DB_CA_FILE: '/data/mysql-ca.pem',
});

function refused(env, setting) {
  assert.throws(() => loadConfig(env), err => {
    assert.ok(err instanceof ConfigError);
    assert.ok(err.message.includes(setting), err.message);
    for (const v of Object.values(env)) if (typeof v === 'string' && v.length > 6) assert.ok(!err.message.includes(v), 'value leaked');
    return true;
  });
}

test('a complete environment loads', () => {
  const c = loadConfig(BASE);
  assert.equal(c.adminOrigin, 'http://10.49.39.144:8061');
  assert.equal(c.port, 5200);
  assert.deepEqual(c.db, { host: '10.49.39.144', port: 3306, user: 'alphabot_app', password: BASE.DB_PASSWORD, caFile: '/data/mysql-ca.pem' });
  assert.equal(c.botSecret, SECRET);
});

test('BOT_SECRET is always required and must be at least 32 bytes', () => {
  refused({ ...BASE, BOT_SECRET: undefined }, 'BOT_SECRET');
  refused({ ...BASE, BOT_SECRET: 'x'.repeat(31) }, 'BOT_SECRET');
});

test('DB settings are required; DB_CA_FILE fails closed', () => {
  for (const k of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_CA_FILE']) refused({ ...BASE, [k]: '' }, k);
  refused({ ...BASE, DB_PORT: '99999' }, 'DB_PORT');
  assert.equal(loadConfig({ ...BASE, DB_PORT: undefined }).db.port, 3306);
});

test('ADMIN_ORIGIN must be a bare http(s) origin', () => {
  refused({ ...BASE, ADMIN_ORIGIN: undefined }, 'ADMIN_ORIGIN');
  refused({ ...BASE, ADMIN_ORIGIN: 'http://10.49.39.144:8061/' }, 'ADMIN_ORIGIN');
  refused({ ...BASE, ADMIN_ORIGIN: 'http://10.49.39.144:8061/admin' }, 'ADMIN_ORIGIN');
  refused({ ...BASE, ADMIN_ORIGIN: 'ftp://10.49.39.144' }, 'ADMIN_ORIGIN');
  refused({ ...BASE, ADMIN_ORIGIN: 'not a url' }, 'ADMIN_ORIGIN');
});

test('bootstrap settings are validated only when asked for (FR-002)', () => {
  assert.doesNotThrow(() => loadConfig(BASE));   // no BOT_ADMIN_* needed when admins exist
  const ok = bootstrapSettings({ BOT_ADMIN_USER: 'Owner.One', BOT_ADMIN_PASSWORD: 'Long-Enough-Pass-1' });
  assert.deepEqual(ok, { username: 'owner.one', password: 'Long-Enough-Pass-1' });
});

test('missing or weak bootstrap settings refuse to start and never echo the value', () => {
  const cases = [
    [{ BOT_ADMIN_PASSWORD: 'Long-Enough-Pass-1' }, 'BOT_ADMIN_USER'],
    [{ BOT_ADMIN_USER: 'a b', BOT_ADMIN_PASSWORD: 'Long-Enough-Pass-1' }, 'BOT_ADMIN_USER'],
    [{ BOT_ADMIN_USER: 'owner' }, 'BOT_ADMIN_PASSWORD'],
    [{ BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: 'Short-pw-1' }, 'BOT_ADMIN_PASSWORD'],
    [{ BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: 'admin123' }, 'BOT_ADMIN_PASSWORD'],
    [{ BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: 'password1234' }, 'BOT_ADMIN_PASSWORD'],
    [{ BOT_ADMIN_USER: 'ownerowner12', BOT_ADMIN_PASSWORD: 'OwnerOwner12' }, 'BOT_ADMIN_PASSWORD'],
  ];
  for (const [env, setting] of cases) {
    assert.throws(() => bootstrapSettings(env), err => {
      assert.ok(err instanceof ConfigError);
      assert.ok(err.message.includes(setting), err.message);
      if (env.BOT_ADMIN_PASSWORD) assert.ok(!err.message.includes(env.BOT_ADMIN_PASSWORD));
      return true;
    }, JSON.stringify(Object.keys(env)));
  }
});

test('feature 002: WA_AUTH_DIR defaults to /data/auth, may be overridden, and must be absolute and two levels deep', () => {
  assert.deepEqual(loadConfig(BASE).wa, { authDir: '/data/auth', authRoot: '/data' });
  assert.deepEqual(loadConfig({ ...BASE, WA_AUTH_DIR: '/tmp/test-x/auth' }).wa, { authDir: '/tmp/test-x/auth', authRoot: '/tmp/test-x' });
  for (const bad of ['relative/auth', '/', '/data']) refused({ ...BASE, WA_AUTH_DIR: bad }, 'WA_AUTH_DIR');
});

test('feature 004: UPSTREAM_HOST defaults to the server, takes a private IPv4 address, and refuses anything else', () => {
  assert.equal(loadConfig({ ...BASE }).upstreamHost, '10.49.39.144');
  assert.equal(loadConfig({ ...BASE, UPSTREAM_HOST: '192.168.5.9' }).upstreamHost, '192.168.5.9');
  assert.equal(loadConfig({ ...BASE, UPSTREAM_HOST: '' }).upstreamHost, '10.49.39.144');
  for (const bad of ['internal.example', '203.0.113.9', '127.0.0.1', 'http://10.0.0.1', '10.0.0.1:8080', '10.0.0.1/path']) {
    refused({ ...BASE, UPSTREAM_HOST: bad }, 'UPSTREAM_HOST');
  }
});
