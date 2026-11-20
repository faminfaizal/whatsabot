'use strict';
// T046 / FR-026 / SC-006: the app account can add and read audit records, and nothing else. Each change attempt
// fails with a privilege error and leaves every row as it was.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { createAudit, verifyAll } = require('../../lib/audit');
const { withTransaction } = require('../../lib/db');
const { newRef } = require('../../lib/requestRef');

const PRIVILEGE_ERRORS = [1142, 1227];   // ER_TABLEACCESS_DENIED_ERROR, ER_SPECIFIC_ACCESS_DENIED_ERROR

async function snapshot(conn) {
  const [rows] = await conn.execute('SELECT id, hash FROM alphabot_audit.audit_log ORDER BY id');
  return rows;
}

test('as alphabot_app, UPDATE, DELETE, TRUNCATE, DROP and ALTER on audit_log are refused and change nothing', async () => {
  assert.equal(await h.migrateOnce(), 0);
  const pool = h.appPool();
  const app = await h.connect('app');
  try {
    const audit = createAudit();
    for (let i = 0; i < 3; i++) {
      await withTransaction(pool, tx => audit.append(tx, { request_id: newRef(), actor_type: 'system', actor_id: 'system',
        event: 'owner_bootstrapped', target: `priv${i}`, result: 'ok' }));
    }
    const before = await snapshot(app);
    const someId = before[0].id;

    // Plain query() on purpose: this is what any SQL from a compromised app could try, prepared or not.
    const attempts = [
      ['UPDATE', `UPDATE alphabot_audit.audit_log SET actor_id = 'mallory' WHERE id = ${someId}`],
      ['UPDATE all', 'UPDATE alphabot_audit.audit_log SET result = \'denied\''],
      ['DELETE', `DELETE FROM alphabot_audit.audit_log WHERE id = ${someId}`],
      ['DELETE all', 'DELETE FROM alphabot_audit.audit_log'],
      ['TRUNCATE', 'TRUNCATE TABLE alphabot_audit.audit_log'],
      ['DROP', 'DROP TABLE alphabot_audit.audit_log'],
      ['ALTER', 'ALTER TABLE alphabot_audit.audit_log ADD COLUMN x INT'],
      ['ALTER drop column', 'ALTER TABLE alphabot_audit.audit_log DROP COLUMN detail'],
    ];
    for (const [name, sql] of attempts) {
      await assert.rejects(app.query(sql), err => {
        assert.ok(PRIVILEGE_ERRORS.includes(err.errno), `${name}: expected a privilege error, got ${err.errno} ${err.code}`);
        return true;
      }, name);
    }

    assert.deepEqual(await snapshot(app), before, 'every row and hash is unchanged');
    assert.equal((await verifyAll(app)).status, 'intact');
  } finally {
    await app.end();
    await pool.end();
  }
});
