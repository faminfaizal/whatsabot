'use strict';
// Everything authService/adminService need, in memory: the fake store, transactions that roll the store back
// on error, and an audit whose records commit or roll back with their transaction (like the real ones).

const { createFakeStore } = require('./fakeStore');
const { AuditUnavailableError } = require('../../lib/audit');

function createFakeEnv() {
  const store = createFakeStore();
  const records = [];            // committed audit records
  let failNext = null;           // event name (or '*') whose next append throws, as a DB outage would

  const audit = {
    async append(tx, rec) {
      if (failNext && (failNext === '*' || failNext === rec.event)) { failNext = null; throw new AuditUnavailableError('audit lock not acquired'); }
      tx.state.audit.push({ ...rec });
      return { id: records.length + tx.state.audit.length, hash: 'x' };
    },
  };

  function snapshot() {
    return { rows: new Map([...store._rows].map(([k, v]) => [k, { ...v }])) };
  }

  async function transaction(fn) {
    const before = snapshot();
    const hooks = [];
    const tx = { execute: async () => [[], []], afterEnd: cb => hooks.push(cb), state: { audit: [] } };
    let committed = false;
    try {
      const out = await fn(tx);
      records.push(...tx.state.audit);
      committed = true;
      return out;
    } catch (err) {
      store._rows.clear();
      for (const [k, v] of before.rows) store._rows.set(k, v);
      throw err;
    } finally {
      for (const cb of hooks) await cb({ committed });
    }
  }

  return {
    store, audit, transaction, records,
    failAuditOnce(event = '*') { failNext = event; },
    events: () => records.map(r => r.event),
  };
}

module.exports = { createFakeEnv };
