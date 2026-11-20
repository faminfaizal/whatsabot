'use strict';
// T048 / FR-028 / SC-004: an edit made with root rights (which bypasses the app account's grants) is reported at
// the edited row, whether it is the first, a middle or the last one. The untouched log reports intact.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const { createAudit, verifyAll } = require('../../lib/audit');
const { withTransaction } = require('../../lib/db');
const { newRef } = require('../../lib/requestRef');

test('a root edit of the first, a middle and the last row is reported at that id', async () => {
  assert.equal(await h.migrateOnce(), 0);
  const pool = h.appPool();
  const app = await h.connect('app');
  const root = await h.connect('root');
  try {
    const audit = createAudit();
    for (let i = 0; i < 5; i++) {
      await withTransaction(pool, tx => audit.append(tx, { request_id: newRef(), actor_type: 'admin', actor_id: 'owner',
        event: 'admin_login', client_ip: '10.0.0.5', result: 'ok', detail: { replaced_session: i % 2 === 0 } }));
    }
    const intact = await verifyAll(app);
    assert.equal(intact.status, 'intact');

    const [ids] = await app.execute('SELECT id FROM alphabot_audit.audit_log ORDER BY id');
    const all = ids.map(r => r.id);
    const targets = { first: all[0], middle: all[Math.floor(all.length / 2)], last: all[all.length - 1] };
    assert.equal(new Set(Object.values(targets)).size, 3);

    for (const [where, id] of Object.entries(targets)) {
      const [[orig]] = await root.execute('SELECT actor_id FROM alphabot_audit.audit_log WHERE id = ?', [id]);
      await root.execute('UPDATE alphabot_audit.audit_log SET actor_id = ? WHERE id = ?', ['mallory', id]);
      try {
        assert.deepEqual(await verifyAll(app), { status: 'broken', firstBadId: id, reason: 'hash' }, where);
        assert.deepEqual(await verifyAll(app, { pageSize: 2 }), { status: 'broken', firstBadId: id, reason: 'hash' },
          `${where}, in small pages`);
      } finally {
        await root.execute('UPDATE alphabot_audit.audit_log SET actor_id = ? WHERE id = ?', [orig.actor_id, id]);
      }
      assert.deepEqual(await verifyAll(app), intact, `restoring the ${where} row makes it intact again`);
    }

    // A deleted middle row is reported as a broken link at the row after it.
    const victim = targets.middle;
    const [[row]] = await root.execute('SELECT * FROM alphabot_audit.audit_log WHERE id = ?', [victim]);
    await root.execute('DELETE FROM alphabot_audit.audit_log WHERE id = ?', [victim]);
    try {
      const after = all[all.indexOf(victim) + 1];
      assert.deepEqual(await verifyAll(app), { status: 'broken', firstBadId: after, reason: 'link' });
    } finally {
      const cols = Object.keys(row);
      await root.execute(`INSERT INTO alphabot_audit.audit_log (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        cols.map(c => row[c]));
    }
    assert.deepEqual(await verifyAll(app), intact);
  } finally {
    await root.end();
    await app.end();
    await pool.end();
  }
});
