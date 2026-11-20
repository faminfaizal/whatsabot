'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, splitStatements } = require('../../migrate');

test('splitter: "--;;" lines separate statements; procedure bodies keep their semicolons', () => {
  const sql = [
    '-- header comment',
    'CREATE TABLE a (x INT)',
    '--;;',
    'CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END',
    '  --;;  ',
    '-- only a comment here',
    '--;;',
    '',
  ].join('\n');
  assert.deepEqual(splitStatements(sql), [
    '-- header comment\nCREATE TABLE a (x INT)',
    'CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END',
  ]);
});

function tmpMigrations(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alphabot-mig-'));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

function fakeDb({ failOn } = {}) {
  const state = { ddl: [], rows: [], ended: false, connects: 0 };
  const connect = async () => {
    state.connects++;
    return {
      query: async sql => {
        if (/^SELECT version, checksum/.test(sql)) return [state.rows.map(r => ({ ...r })), []];
        if (failOn && sql.includes(failOn)) { const e = new Error('Planted-Passw0rd-7731 in a message'); e.code = 'ER_TEST'; throw e; }
        state.ddl.push(sql);
        return [{}, []];
      },
      execute: async (sql, params) => {
        if (/^INSERT INTO alphabot\.schema_migrations/.test(sql)) state.rows.push({ version: params[0], checksum: params[1] });
        return [{}, []];
      },
      end: async () => { state.ended = true; },
    };
  };
  return { state, connect };
}

const DB = { host: '10.9.9.9', port: 3306, user: 'alphabot_migrate', password: 'Planted-Passw0rd-7731' };
const FILES = {
  '002_b.sql': 'CREATE TABLE b (y INT)',
  '001_a.sql': 'CREATE TABLE a (x INT)\n--;;\nINSERT INTO a VALUES (1)',
  'notes.txt': 'not a migration',
  'x.sql': 'SELECT 1',
};

test('applies new files in order, records each with its checksum, prints applied/ok, exit 0', async () => {
  const dir = tmpMigrations(FILES);
  const { state, connect } = fakeDb();
  const out = [];
  assert.equal(await run({ db: DB, ssl: {}, dir, connect, log: l => out.push(l) }), 0);
  assert.deepEqual(out, ['applied 001_a', 'applied 002_b', 'ok']);
  assert.deepEqual(state.ddl.slice(1), ['CREATE TABLE a (x INT)', 'INSERT INTO a VALUES (1)', 'CREATE TABLE b (y INT)']);
  assert.match(state.ddl[0], /^CREATE TABLE IF NOT EXISTS alphabot\.schema_migrations/);
  assert.deepEqual(state.rows.map(r => r.version), ['001_a', '002_b']);
  assert.ok(state.rows.every(r => /^[0-9a-f]{64}$/.test(r.checksum)));
  assert.equal(state.ended, true);
});

test('a second run skips everything and runs no DDL', async () => {
  const dir = tmpMigrations(FILES);
  const { state, connect } = fakeDb();
  await run({ db: DB, ssl: {}, dir, connect, log: () => {} });
  const ddlBefore = state.ddl.length;
  const out = [];
  assert.equal(await run({ db: DB, ssl: {}, dir, connect, log: l => out.push(l) }), 0);
  assert.deepEqual(out, ['skip 001_a', 'skip 002_b', 'ok']);
  assert.equal(state.ddl.length, ddlBefore + 1);   // only the CREATE TABLE IF NOT EXISTS bootstrap
});

test('an applied file whose checksum changed is refused and nothing after it runs', async () => {
  const dir = tmpMigrations(FILES);
  const { state, connect } = fakeDb();
  await run({ db: DB, ssl: {}, dir, connect, log: () => {} });
  fs.writeFileSync(path.join(dir, '001_a.sql'), 'CREATE TABLE a (x BIGINT)');
  fs.writeFileSync(path.join(dir, '003_c.sql'), 'CREATE TABLE c (z INT)');
  const out = [];
  assert.equal(await run({ db: DB, ssl: {}, dir, connect, log: l => out.push(l) }), 1);
  assert.deepEqual(out, ['error 001_a: checksum changed (applied files must never be edited)']);
  assert.ok(!state.ddl.includes('CREATE TABLE c (z INT)'));
});

test('a failing statement stops the run, is not recorded, and prints only the error code', async () => {
  const dir = tmpMigrations(FILES);
  const { state, connect } = fakeDb({ failOn: 'CREATE TABLE b' });
  const out = [];
  assert.equal(await run({ db: DB, ssl: {}, dir, connect, log: l => out.push(l) }), 1);
  assert.deepEqual(out, ['applied 001_a', 'error 002_b: ER_TEST']);
  assert.deepEqual(state.rows.map(r => r.version), ['001_a']);
  assert.equal(state.ended, true);
});

test('a connection failure prints the code only', async () => {
  const out = [];
  const connect = async () => { const e = new Error(`connect to ${DB.host} failed`); e.code = 'ECONNREFUSED'; throw e; };
  assert.equal(await run({ db: DB, ssl: {}, dir: tmpMigrations(FILES), connect, log: l => out.push(l) }), 1);
  assert.deepEqual(out, ['error: could not connect (ECONNREFUSED)']);
});

test('output never contains credentials, the host or the migrations path', async () => {
  const dir = tmpMigrations(FILES);
  const out = [];
  for (const failOn of [null, 'CREATE TABLE b']) {
    const { connect } = fakeDb({ failOn });
    await run({ db: DB, ssl: {}, dir, connect, log: l => out.push(l) });
  }
  const text = out.join('\n');
  for (const secret of [DB.password, DB.host, DB.user, dir]) assert.ok(!text.includes(secret), secret);
});

test('the real migration files parse into statements', () => {
  const real = path.join(__dirname, '../../migrations');
  const names = fs.readdirSync(real).filter(n => /^\d{3}_[a-z0-9_]+\.sql$/.test(n)).sort();
  assert.ok(names.includes('001_init.sql') && names.includes('002_audit.sql'));
  for (const n of names) {
    const stmts = splitStatements(fs.readFileSync(path.join(real, n), 'utf8'));
    assert.ok(stmts.length > 0, n);
    for (const s of stmts) assert.doesNotMatch(s, /;\s*$/, `${n}: a statement must not end with ";"`);
  }
});
