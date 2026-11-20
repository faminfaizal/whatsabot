'use strict';
// T024: concurrent appends from two pools, each with its own audit instance (as two processes would be),
// keep one unbroken chain; rows read back from MySQL re-hash to the stored hashes (canonical v1 round trip).
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const chain = require('../../lib/auditChain');
const { createAudit } = require('../../lib/audit');
const { withTransaction } = require('../../lib/db');
const { newRef } = require('../../lib/requestRef');

async function allRows(conn) {
  const [rows] = await conn.execute('SELECT * FROM alphabot_audit.audit_log ORDER BY id');
  return rows;
}

test('50 concurrent appends from two pools keep the chain intact', async () => {
  assert.equal(await h.migrateOnce(), 0);
  const poolA = h.appPool(), poolB = h.appPool();
  const auditA = createAudit(), auditB = createAudit();
  const reader = await h.connect('app');
  try {
    const before = (await allRows(reader)).length;
    await Promise.all(Array.from({ length: 50 }, (_, i) => {
      const [pool, audit] = i % 2 ? [poolA, auditA] : [poolB, auditB];
      return withTransaction(pool, async tx => {
        await tx.execute('SELECT COUNT(*) AS n FROM alphabot.admins');   // a read before the lock (REPEATABLE READ trap)
        await audit.append(tx, {
          request_id: newRef(), actor_type: 'admin', actor_id: `tester${i}`, event: 'admin_role_changed',
          target: `t${i}`, result: 'ok', detail: { from: `été ${i}`, to: '✓ owner' },
        });
      });
    }));
    const rows = await allRows(reader);
    assert.equal(rows.length, before + 50);
    assert.deepEqual(chain.verify(rows), { status: 'intact', rows: rows.length });
  } finally {
    await reader.end();
    await poolA.end();
    await poolB.end();
  }
});

test('an append whose transaction rolls back leaves no row and the chain intact', async () => {
  const pool = h.appPool();
  const audit = createAudit();
  const reader = await h.connect('app');
  try {
    const before = (await allRows(reader)).length;
    await assert.rejects(withTransaction(pool, async tx => {
      await audit.append(tx, { request_id: newRef(), actor_type: 'system', actor_id: 'system', event: 'owner_bootstrapped', result: 'ok' });
      throw new Error('the action failed after its audit row');
    }));
    const rows = await allRows(reader);
    assert.equal(rows.length, before);
    assert.equal(chain.verify(rows).status, 'intact');
  } finally {
    await reader.end();
    await pool.end();
  }
});
