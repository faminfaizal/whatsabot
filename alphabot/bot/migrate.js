'use strict';
// Applies migrations/NNN_name.sql in order (research R14). Run by the `alphabot-migrate` service with
// .env.alphabot-migrate, never by the running bot:
//
//   node migrate.js        (MIGRATE_USER, MIGRATE_PASSWORD, DB_HOST, DB_PORT, DB_CA_FILE)
//
// Statements are separated by lines containing only "--;;", so procedure bodies keep their ";".
// DDL runs with query(): MySQL can't prepare CREATE PROCEDURE and some DDL. Constitution VII (v1.0.3) allows
// this for the migration tool only. Output names versions and error codes, never credentials, hosts or paths.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DIR = path.join(__dirname, 'migrations');
const FILE_RE = /^(\d{3}_[a-z0-9_]+)\.sql$/;
const ENSURE_TABLE = 'CREATE TABLE IF NOT EXISTS alphabot.schema_migrations (\n'
  + '  version VARCHAR(64) NOT NULL PRIMARY KEY, checksum CHAR(64) NOT NULL, applied_at DATETIME(3) NOT NULL\n'
  + ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci';

function splitStatements(sql) {
  return sql.split(/^[ \t]*--;;[ \t]*$/m)
    .map(chunk => chunk.trim())
    .filter(chunk => chunk.split('\n').some(line => line.trim() && !line.trim().startsWith('--')));
}

function listMigrations(dir) {
  return fs.readdirSync(dir)
    .map(name => FILE_RE.exec(name))
    .filter(Boolean)
    .map(m => m[1])
    .sort();
}

async function run({ db, ssl, dir = DEFAULT_DIR, log = line => console.log(line),
  connect = opts => require('mysql2/promise').createConnection(opts) }) {
  let conn;
  try {
    conn = await connect({
      host: db.host, port: db.port, user: db.user, password: db.password, ssl,
      multipleStatements: false, timezone: 'Z', connectTimeout: 10_000,
    });
  } catch (err) {
    log(`error: could not connect (${(err && err.code) || 'unknown'})`);
    return 1;
  }
  let current = null;
  try {
    await conn.query(ENSURE_TABLE);
    const [rows] = await conn.query('SELECT version, checksum FROM alphabot.schema_migrations');
    const applied = new Map(rows.map(r => [r.version, r.checksum]));
    for (const version of listMigrations(dir)) {
      current = version;
      const body = fs.readFileSync(path.join(dir, `${version}.sql`));
      const checksum = crypto.createHash('sha256').update(body).digest('hex');
      if (applied.has(version)) {
        if (applied.get(version) !== checksum) {
          log(`error ${version}: checksum changed (applied files must never be edited)`);
          return 1;
        }
        log(`skip ${version}`);
        continue;
      }
      for (const statement of splitStatements(body.toString('utf8'))) await conn.query(statement);
      await conn.execute('INSERT INTO alphabot.schema_migrations (version, checksum, applied_at) VALUES (?, ?, UTC_TIMESTAMP(3))',
        [version, checksum]);
      log(`applied ${version}`);
    }
    log('ok');
    return 0;
  } catch (err) {
    log(`error ${current || 'setup'}: ${(err && err.code) || 'failed'}`);
    return 1;
  } finally {
    try { await conn.end(); } catch { /* already closed */ }
  }
}

async function main(env = process.env) {
  const missing = ['MIGRATE_USER', 'MIGRATE_PASSWORD', 'DB_HOST', 'DB_CA_FILE'].filter(k => !env[k]);
  if (missing.length) { console.log(`error: ${missing.join(', ')} must be set`); return 1; }
  let ca;
  try { ca = fs.readFileSync(env.DB_CA_FILE); } catch { console.log('error: DB_CA_FILE could not be read'); return 1; }
  return run({
    db: { host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.MIGRATE_USER, password: env.MIGRATE_PASSWORD },
    ssl: { ca, rejectUnauthorized: true, verifyIdentity: false },
  });
}

if (require.main === module) {
  main().then(code => { process.exitCode = code; }, () => { console.log('error: failed'); process.exitCode = 1; });
}

module.exports = { run, splitStatements, listMigrations, main };
