'use strict';
// T023: the setup script's accounts and grants, TLS enforcement, and idempotent migrations.
// (The placeholder guard is proven by run.sh itself, with the real mysql client.)
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');

// "GRANT SELECT, INSERT ON `alphabot_audit`.* TO `alphabot_app`@`%`" -> { object: 'alphabot_audit.*', privs: Set }
function parseGrants(rows) {
  const out = {};
  for (const row of rows) {
    const line = Object.values(row)[0];
    const m = /^GRANT (.+?) ON (?:PROCEDURE )?(\S+) TO /.exec(line);
    if (!m) continue;
    const object = m[2].replace(/`/g, '');
    const privs = new Set(m[1].split(',').map(p => p.trim()));
    out[object] = new Set([...(out[object] || []), ...privs]);
  }
  return out;
}

test('setup', async () => { assert.equal(await h.migrateOnce(), 0); });

test('alphabot_app has exactly the grants in contracts/operator.md §1', async () => {
  const root = await h.connect('root');
  try {
    const [rows] = await root.query("SHOW GRANTS FOR 'alphabot_app'@'%'");
    const g = parseGrants(rows);
    assert.deepEqual([...g['alphabot.*']].sort(), ['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
    assert.deepEqual([...g['alphabot_audit.*']].sort(), ['INSERT', 'SELECT']);
    assert.deepEqual([...g['*.*']], ['USAGE']);
    const objects = Object.keys(g).filter(o => !['alphabot.*', 'alphabot_audit.*', '*.*'].includes(o));
    for (const o of objects) assert.equal(o, 'alphabot_audit.purge_older_than', o);
  } finally { await root.end(); }
});

test('alphabot_migrate can change schema but cannot grant', async () => {
  const root = await h.connect('root');
  try {
    const [rows] = await root.query("SHOW GRANTS FOR 'alphabot_migrate'@'%'");
    const g = parseGrants(rows);
    const want = ['ALTER', 'ALTER ROUTINE', 'CREATE', 'CREATE ROUTINE', 'DELETE', 'DROP', 'INDEX', 'INSERT', 'REFERENCES', 'SELECT', 'UPDATE'];
    assert.deepEqual([...g['alphabot.*']].sort(), want);
    assert.deepEqual([...g['alphabot_audit.*']].sort(), want);
    for (const line of rows.map(r => Object.values(r)[0])) assert.doesNotMatch(line, /WITH GRANT OPTION/);
  } finally { await root.end(); }
});

test('both accounts require TLS: a plain connection is refused, a TLS one works', async () => {
  for (const who of ['app', 'migrate']) {
    await assert.rejects(h.connect(who, { plain: true }).then(c => c.end()), who);
    const c = await h.connect(who);
    try {
      const [[row]] = await c.query("SHOW STATUS LIKE 'Ssl_cipher'");
      assert.ok(row.Value, `${who} connection is encrypted`);
    } finally { await c.end(); }
  }
});

test('migrations are idempotent: a second run skips every file', async () => {
  const out = [];
  assert.equal(await h.runMigrateAgain(l => out.push(l)), 0);
  assert.ok(out.length >= 3);
  assert.equal(out.at(-1), 'ok');
  for (const line of out.slice(0, -1)) assert.match(line, /^skip \d{3}_[a-z0-9_]+$/);
});

test('the schema matches data-model.md: retention seed and audit_log columns', async () => {
  const root = await h.connect('root');
  try {
    const [[s]] = await root.query("SELECT value FROM alphabot.settings WHERE name = 'audit_retention_days'");
    assert.equal(s.value, '365');
    const [cols] = await root.query(
      "SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='alphabot_audit' AND TABLE_NAME='audit_log' ORDER BY ORDINAL_POSITION");
    assert.deepEqual(cols.map(r => r.c), ['id', 'ts', 'request_id', 'actor_type', 'actor_id', 'event', 'target', 'client_ip',
      'command', 'params', 'upstream', 'http_status', 'latency_ms', 'bytes', 'result', 'detail', 'prev_hash', 'hash']);
    const [[u]] = await root.query(
      "SELECT COLLATION_NAME AS coll FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='alphabot' AND TABLE_NAME='admins' AND COLUMN_NAME='username'");
    assert.equal(u.coll, 'utf8mb4_bin');
  } finally { await root.end(); }
});
