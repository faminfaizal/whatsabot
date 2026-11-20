'use strict';
// Shared setup for test/db/*.test.js. Only ever runs inside run.sh's throwaway network, against its
// throwaway mysql:9.3 (constitution I). TLS is used but the CA is not verified here (research R15);
// pinned-CA verification is the [OPERATOR] check on the server.
const path = require('node:path');
const mysql = require('mysql2/promise');
const { run: runMigrate } = require('../../migrate');
const { createPool } = require('../../lib/db');

const HOST = process.env.TEST_DB_HOST;
if (!HOST) throw new Error('DB tests run only through bot/test/db/run.sh');

const SSL = { rejectUnauthorized: false };
const CREDS = {
  root: { user: 'root', password: process.env.TEST_DB_ROOT_PASSWORD },
  app: { user: 'alphabot_app', password: process.env.TEST_DB_APP_PASSWORD },
  migrate: { user: 'alphabot_migrate', password: process.env.TEST_DB_MIGRATE_PASSWORD },
};

function connect(who, { plain = false } = {}) {
  const ssl = plain ? undefined : SSL;
  return mysql.createConnection({ host: HOST, port: 3306, ...CREDS[who], ssl, timezone: 'Z', multipleStatements: false });
}

function appPool() {
  return createPool({ host: HOST, port: 3306, ...CREDS.app }, { ssl: SSL });
}

let migrated = null;
function migrateOnce(log = () => {}) {
  if (!migrated) {
    migrated = runMigrate({ db: { host: HOST, port: 3306, ...CREDS.migrate }, ssl: SSL,
      dir: path.join(__dirname, '../../migrations'), log });
  }
  return migrated;
}

function runMigrateAgain(log) {
  return runMigrate({ db: { host: HOST, port: 3306, ...CREDS.migrate }, ssl: SSL,
    dir: path.join(__dirname, '../../migrations'), log });
}

module.exports = { HOST, SSL, connect, appPool, migrateOnce, runMigrateAgain };
