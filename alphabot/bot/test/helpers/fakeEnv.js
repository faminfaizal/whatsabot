'use strict';
// Everything authService/adminService need, in memory: the fake store, transactions that roll the store back
// on error, and an audit whose records commit or roll back with their transaction (like the real ones).

const { createFakeStore } = require('./fakeStore');
const { AuditUnavailableError, applyPolicy, buildRow } = require('../../lib/audit');

// `now` stamps each committed record (`timeOf.get(record)`), so a fake store can count a day's records as MySQL would.
function createFakeEnv({ now = Date.now } = {}) {
  const store = createFakeStore();
  const records = [];            // committed audit records
  const dropped = [];            // { event, key } for every detail key the policy dropped (tests expect none)
  const timeOf = new WeakMap();
  let failNext = null;           // event name (or '*') whose next append throws, as a DB outage would

  const audit = {
    async append(tx, rec) {
      if (failNext && (failNext === '*' || failNext === rec.event)) { failNext = null; throw new AuditUnavailableError('audit lock not acquired'); }
      const clean = applyPolicy(rec, (event, key) => dropped.push({ event, key }));   // same rules as lib/audit.js
      buildRow(clean);
      tx.state.audit.push({ ...clean });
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
      for (const r of tx.state.audit) timeOf.set(r, now());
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
    store, audit, transaction, records, dropped, timeOf,
    failAuditOnce(event = '*') { failNext = event; },
    events: () => records.map(r => r.event),
  };
}

module.exports = { createFakeEnv };
