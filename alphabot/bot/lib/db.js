'use strict';
// MySQL access (PLAN.md "MySQL design"; research R10, R15; constitution VII).
// Prepared statements only: callers get `execute`, never `query`. TLS with the server's CA pinned from
// DB_CA_FILE (hostname not checked: the auto-generated server certificate names no IP). Every transaction
// runs at READ COMMITTED so the audit append always reads the current chain tail after taking its lock.

const fs = require('node:fs');
const mysql = require('mysql2/promise');

class DbConfigError extends Error {}

function poolOptions(db, { ssl, readFile = fs.readFileSync } = {}) {
  let sslOption = ssl;
  if (!sslOption) {
    if (!db.caFile) throw new DbConfigError('DB_CA_FILE must be set');
    let ca;
    try { ca = readFile(db.caFile); } catch { throw new DbConfigError('DB_CA_FILE could not be read'); }
    sslOption = { ca, rejectUnauthorized: true, verifyIdentity: false };
  }
  return {
    host: db.host,
    port: db.port,
    user: db.user,
    password: db.password,
    ssl: sslOption,
    connectionLimit: 10,
    waitForConnections: true,
    queueLimit: 100,
    multipleStatements: false,
    timezone: 'Z',
    dateStrings: false,
    connectTimeout: 10_000,
  };
}

function createPool(db, opts) {
  return mysql.createPool(poolOptions(db, opts));
}

// Runs fn(tx) in one transaction on one connection. tx.execute runs a prepared statement; tx.afterEnd(cb)
// registers a hook that runs after COMMIT or ROLLBACK, before the connection goes back to the pool
// (the audit append uses it to RELEASE_LOCK on the same connection).
async function withTransaction(pool, fn) {
  const conn = await pool.getConnection();
  const hooks = [];
  const tx = {
    execute: (sql, params = []) => conn.execute(sql, params),
    afterEnd: cb => { hooks.push(cb); },
    state: {},
  };
  let committed = false;
  try {
    await conn.execute('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await conn.beginTransaction();
    try {
      const result = await fn(tx);
      await conn.commit();
      committed = true;
      return result;
    } catch (err) {
      try { await conn.rollback(); } catch { /* connection may be gone; the error below is what matters */ }
      throw err;
    }
  } finally {
    for (const cb of hooks) {
      try { await cb({ committed }); } catch { /* a hook must not mask the result */ }
    }
    conn.release();
  }
}

module.exports = { createPool, poolOptions, withTransaction, DbConfigError };
