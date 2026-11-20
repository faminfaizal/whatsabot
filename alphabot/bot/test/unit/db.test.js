'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { poolOptions, withTransaction, DbConfigError } = require('../../lib/db');

const DB = { host: '10.49.39.144', port: 3306, user: 'alphabot_app', password: 'x-planted', caFile: '/data/mysql-ca.pem' };

test('pool options: 10 connections, no multiple statements, UTC, CA pinned from DB_CA_FILE', () => {
  const opts = poolOptions(DB, { readFile: p => Buffer.from(`CA(${p})`) });
  assert.equal(opts.connectionLimit, 10);
  assert.equal(opts.multipleStatements, false);
  assert.equal(opts.timezone, 'Z');
  assert.equal(opts.host, DB.host);
  assert.equal(opts.port, 3306);
  assert.deepEqual(opts.ssl, { ca: Buffer.from('CA(/data/mysql-ca.pem)'), rejectUnauthorized: true, verifyIdentity: false });
});

test('no CA file fails closed, and the error never contains the path', () => {
  assert.throws(() => poolOptions({ ...DB, caFile: '' }), DbConfigError);
  assert.throws(() => poolOptions(DB, { readFile: () => { throw new Error('ENOENT /data/mysql-ca.pem'); } }), err => {
    assert.ok(err instanceof DbConfigError);
    assert.ok(!err.message.includes('/data/'));
    return true;
  });
});

test('an injected ssl option (tests only) replaces the CA file', () => {
  const opts = poolOptions({ ...DB, caFile: '' }, { ssl: { rejectUnauthorized: false } });
  assert.deepEqual(opts.ssl, { rejectUnauthorized: false });
});

function fakePool({ failOn } = {}) {
  const calls = [];
  const conn = {
    execute: async (sql, params) => { calls.push(['execute', sql, params]); if (sql === failOn) throw new Error('boom'); return [[], []]; },
    beginTransaction: async () => calls.push(['begin']),
    commit: async () => calls.push(['commit']),
    rollback: async () => calls.push(['rollback']),
    release: () => calls.push(['release']),
  };
  return { calls, pool: { getConnection: async () => conn } };
}

test('withTransaction: READ COMMITTED, begin, work, commit, then end hooks, then release', async () => {
  const { calls, pool } = fakePool();
  const out = await withTransaction(pool, async tx => {
    await tx.execute('UPDATE x SET y=?', [1]);
    tx.afterEnd(async ({ committed }) => calls.push(['afterEnd', committed]));
    return 42;
  });
  assert.equal(out, 42);
  assert.deepEqual(calls.map(c => c[0] === 'execute' ? c[1] : c[0]), [
    'SET TRANSACTION ISOLATION LEVEL READ COMMITTED', 'begin', 'UPDATE x SET y=?', 'commit', 'afterEnd', 'release']);
  assert.deepEqual(calls.find(c => c[0] === 'afterEnd'), ['afterEnd', true]);
});

test('withTransaction: an error rolls back, still runs end hooks and releases, and rethrows', async () => {
  const { calls, pool } = fakePool({ failOn: 'BAD' });
  await assert.rejects(withTransaction(pool, async tx => {
    tx.afterEnd(async ({ committed }) => calls.push(['afterEnd', committed]));
    await tx.execute('BAD');
  }), /boom/);
  assert.deepEqual(calls.slice(-3), [['rollback'], ['afterEnd', false], ['release']]);
});

test('withTransaction: a failing end hook does not hide the result or skip release', async () => {
  const { calls, pool } = fakePool();
  const out = await withTransaction(pool, async tx => { tx.afterEnd(async () => { throw new Error('hook'); }); return 'ok'; });
  assert.equal(out, 'ok');
  assert.deepEqual(calls.at(-1), ['release']);
});

test('the tx object offers execute only (no query)', async () => {
  const { pool } = fakePool();
  await withTransaction(pool, async tx => { assert.equal(tx.query, undefined); });
});
