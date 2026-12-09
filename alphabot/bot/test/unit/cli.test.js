'use strict';
// T051 / T052: verifyAll pages through the chain; cli.js verify-audit prints only the contract lines
// (contracts/operator.md §4) with exit 0 / 1, and never a credential, host or path.
const test = require('node:test');
const assert = require('node:assert/strict');
const chain = require('../../lib/auditChain');
const { verifyAll } = require('../../lib/audit');
const { run } = require('../../cli');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');

const ENV = {
  BOT_SECRET: 's'.repeat(40), ADMIN_ORIGIN: 'http://10.49.39.144:8061',
  DB_HOST: '10.49.39.144', DB_USER: 'alphabot_app', DB_PASSWORD: PLANTED.password, DB_CA_FILE: '/data/mysql-ca.pem',
};

// n chained rows, as MySQL returns them.
function makeChain(n, { first = 1, prev = chain.GENESIS } = {}) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const row = { id: first + i, ts: new Date(Date.UTC(2026, 10, 20, 8, 0, i)), request_id: `A-T${String(i).padStart(5, '0')}`,
      actor_type: 'admin', actor_id: 'owner', event: 'admin_login', target: null, client_ip: '10.0.0.5', command: null,
      params: null, upstream: null, http_status: null, latency_ms: null, bytes: null, result: 'ok',
      detail: '{"replaced_session":false}', prev_hash: i === 0 ? prev : rows[i - 1].hash };
    row.hash = chain.hashRow(row);
    rows.push(row);
  }
  return rows;
}

// A pool-like fake that answers verifyAll's two queries and records the page requests.
function fakePool(rows, { fail = null } = {}) {
  const pool = { pages: [], ended: 0 };
  pool.execute = async (sql, params) => {
    if (fail) throw fail;
    if (sql.includes('WHERE event = ?')) {
      const anchors = rows.filter(r => r.event === params[0]);
      return [anchors.length ? [anchors.at(-1)] : []];
    }
    const limit = Number(sql.match(/LIMIT (\d+)$/)[1]);
    pool.pages.push(params[0]);
    return [rows.filter(r => r.id > params[0]).slice(0, limit)];
  };
  pool.end = async () => { pool.ended++; };
  return pool;
}

async function cli(argv, pool, env = ENV) {
  const lines = [];
  const cap = captureLog();
  const code = await run(argv, { env, out: l => lines.push(l), log: cap.log, makePool: () => pool });
  return { code, lines, logged: cap.lines };
}

test('verifyAll pages by id and stops at the first bad row', async () => {
  const rows = makeChain(10);
  const pool = fakePool(rows);
  assert.deepEqual(await verifyAll(pool, { pageSize: 3 }), { status: 'intact', rows: 10 });
  assert.deepEqual(pool.pages, [0, 3, 6, 9]);

  const exact = fakePool(makeChain(9));
  assert.deepEqual(await verifyAll(exact, { pageSize: 3 }), { status: 'intact', rows: 9 });
  assert.deepEqual(exact.pages, [0, 3, 6, 9], 'a full last page asks once more and gets nothing');

  rows[4].actor_id = 'mallory';
  const bad = fakePool(rows);
  assert.deepEqual(await verifyAll(bad, { pageSize: 3 }), { status: 'broken', firstBadId: 5, reason: 'hash' });
  assert.deepEqual(bad.pages, [0, 3], 'no page is read after the break');

  assert.deepEqual(await verifyAll(fakePool([])), { status: 'intact', rows: 0 });
  await assert.rejects(verifyAll(fakePool([]), { pageSize: 0 }), TypeError);
});

test('verifyAll accepts a purged log whose first row points at the anchor\'s boundary', async () => {
  const boundary = 'b'.repeat(64);
  const rows = makeChain(3, { first: 40, prev: boundary });
  const anchor = { ...rows[2], id: 43, event: 'audit_purged', actor_type: 'system', actor_id: 'system',
    client_ip: null, detail: JSON.stringify({ deleted: 39, cutoff: '2025-11-20', boundary_prev_hash: boundary }),
    prev_hash: rows[2].hash };
  anchor.hash = chain.hashRow(anchor);
  assert.deepEqual(await verifyAll(fakePool([...rows, anchor])), { status: 'intact', rows: 4 });
  assert.deepEqual(await verifyAll(fakePool(rows)), { status: 'broken', firstBadId: 40, reason: 'link' });
});

test('verify-audit: intact prints "intact (N records)" and exits 0', async () => {
  const pool = fakePool(makeChain(7));
  const r = await cli(['verify-audit'], pool);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['intact (7 records)']);
  assert.equal(pool.ended, 1, 'the pool is closed');
});

test('verify-audit: a changed row or a broken link prints its id and reason, exit 1', async () => {
  const rows = makeChain(5);
  rows[2].detail = '{"replaced_session":true}';
  let r = await cli(['verify-audit'], fakePool(rows));
  assert.equal(r.code, 1);
  assert.deepEqual(r.lines, ['broken at record 3 (hash)']);

  const relinked = makeChain(5);
  relinked.splice(1, 1);   // a deleted row breaks the link at the next one
  r = await cli(['verify-audit'], fakePool(relinked));
  assert.equal(r.code, 1);
  assert.deepEqual(r.lines, ['broken at record 3 (link)']);
});

test('verify-audit: a DB error prints a generic line with a ref and leaks nothing', async () => {
  const err = new Error(`Access denied for 'alphabot_app'@'10.49.39.144' using ${PLANTED.password} /data/mysql-ca.pem`);
  err.code = 'ER_ACCESS_DENIED_ERROR';
  const pool = fakePool([], { fail: err });
  const r = await cli(['verify-audit'], pool);
  assert.equal(r.code, 1);
  assert.equal(r.lines.length, 1);
  const ref = r.lines[0].match(/^error: could not read the audit log \(ref (A-[A-Z0-9]{6})\)$/);
  assert.ok(ref, r.lines[0]);
  assert.equal(r.logged.length, 1);
  assert.match(r.logged[0], new RegExp(`verify-audit failed \\(ER_ACCESS_DENIED_ERROR\\) ref=${ref[1]}$`));
  const all = r.lines.concat(r.logged).join('\n');
  assert.deepEqual(findLeaks(all), []);
  assert.doesNotMatch(all, /10\.49|alphabot_app|mysql-ca/);
  assert.equal(pool.ended, 1);
});

test('verify-audit: a bad setting names it and exits 1; an unknown command prints usage', async () => {
  let r = await cli(['verify-audit'], fakePool([]), { ...ENV, BOT_SECRET: 'short' });
  assert.equal(r.code, 1);
  assert.deepEqual(r.lines, ['error: BOT_SECRET must be at least 32 bytes']);
  for (const argv of [[], ['nope'], ['verify-audit', '--extra']]) {
    r = await cli(argv, fakePool([]));
    assert.equal(r.code, 1, JSON.stringify(argv));
    assert.deepEqual(r.lines, ['usage: node cli.js verify-audit | recover-owner --username <name> --reset 2fa|password | set-flag allow_iface 0|1 | db-tls']);
  }
});

// T043 (feature 004, FR-015a): set-flag changes only allow_iface, records it, and says nothing about the database.
test('set-flag allow_iface 0|1 changes the setting once, with a system record; anything else is a usage error', async () => {
  const { createFakeEnv } = require('../helpers/fakeEnv');
  const { createFakeCatalogStore } = require('../helpers/fakeCatalogStore');
  const { createFakeRegistrationStore } = require('../helpers/fakeRegistrationStore');
  const env = createFakeEnv();
  const store = createFakeCatalogStore(createFakeRegistrationStore(), env);
  const cap = captureLog();
  const lines = [];
  const go = argv => run(argv, { env: ENV, out: l => lines.push(l), log: cap.log, makePool: () => ({ end: async () => {} }),
    commandStore: store, audit: env.audit, makeTransaction: () => env.transaction });

  assert.equal(await go(['set-flag', 'allow_iface', '1']), 0);
  assert.equal((await store.getSettings()).allowIface, true);
  assert.deepEqual(env.records.map(r => [r.actor_type, r.actor_id, r.event, r.target, r.detail]),
    [['system', 'system', 'setting_changed', 'allow_iface', { from: '0', to: '1' }]]);
  assert.equal(await go(['set-flag', 'allow_iface', '1']), 0);
  assert.equal(env.records.length, 1, 'no change, no record');
  assert.equal(await go(['set-flag', 'allow_iface', '0']), 0);
  assert.equal(env.records.length, 2);
  for (const argv of [['set-flag'], ['set-flag', 'allow_iface'], ['set-flag', 'allow_iface', 'yes'], ['set-flag', 'rate_per_min', '1'],
    ['set-flag', 'allow_iface', '1', 'extra']]) {
    assert.equal(await go(argv), 1, argv.join(' '));
    assert.match(lines.at(-1), /^usage:/);
  }
  assert.deepEqual(findLeaks(`${lines.join('\n')}\n${cap.text()}`), []);
});

// ---- Feature 005 (T047): db-tls ----

function statusPool(rows, { fail = null } = {}) {
  const pool = { sql: [], ended: 0 };
  pool.execute = async sql => { pool.sql.push(sql); if (fail) throw fail; return [rows]; };
  pool.end = async () => { pool.ended++; };
  return pool;
}

test('db-tls: an encrypted connection prints the cipher and exits 0, and only reads one status value', async () => {
  const pool = statusPool([{ Variable_name: 'Ssl_cipher', Value: 'TLS_AES_256_GCM_SHA384' }]);
  const r = await cli(['db-tls'], pool);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['encrypted (TLS_AES_256_GCM_SHA384)']);
  assert.deepEqual(pool.sql, ["SHOW STATUS LIKE 'Ssl_cipher'"]);
  assert.equal(pool.ended, 1);
});

test('db-tls: no cipher means "not encrypted" and exit 1', async () => {
  for (const rows of [[{ Variable_name: 'Ssl_cipher', Value: '' }], []]) {
    const r = await cli(['db-tls'], statusPool(rows));
    assert.equal(r.code, 1);
    assert.deepEqual(r.lines, ['not encrypted']);
  }
});

test('db-tls: a failure prints a generic line with a ref and leaks no host, credential or path', async () => {
  const pool = statusPool([], { fail: Object.assign(new Error(`${PLANTED.password}@10.49.39.144 /data/mysql-ca.pem`), { code: 'ECONNREFUSED' }) });
  const r = await cli(['db-tls'], pool);
  assert.equal(r.code, 1);
  assert.match(r.lines[0], /^error: could not read the connection status \(ref A-[0-9A-Z]{6}\)$/);
  assert.deepEqual(findLeaks([...r.lines, ...r.logged].join('\n')), []);
  assert.ok(![...r.lines, ...r.logged].join('\n').includes('10.49.39.144'));
  assert.equal(pool.ended, 1);
});

test('db-tls: extra arguments print the usage, which names the command', async () => {
  const r = await cli(['db-tls', 'now'], statusPool([]));
  assert.equal(r.code, 1);
  assert.match(r.lines[0], /db-tls/);
});
