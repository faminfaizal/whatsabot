'use strict';
// In-memory twin of lib/adminStore.js. storeContract.js runs the same checks against both.

const { UPDATABLE } = require('../../lib/adminStore');

function createFakeStore({ settings = { audit_retention_days: '365' } } = {}) {
  const rows = new Map();
  let nextId = 1;
  const clone = r => (r ? { ...r } : null);

  return {
    _rows: rows,
    async countAdmins() { return rows.size; },
    async findByUsername(_x, username) { return clone([...rows.values()].find(r => r.username === username)); },
    async findById(_x, id) { return clone(rows.get(Number(id))); },
    async listAdmins() { return [...rows.values()].sort((a, b) => (a.username < b.username ? -1 : 1)).map(clone); },
    async insertAdmin(_x, a, now) {
      if ([...rows.values()].some(r => r.username === a.username)) {
        const e = new Error('Duplicate entry'); e.code = 'ER_DUP_ENTRY'; throw e;
      }
      const id = nextId++;
      rows.set(id, {
        id, username: a.username, role: a.role, status: 'active', password_hash: a.password_hash,
        must_change_password: Boolean(a.must_change_password), otp_expires_at: a.otp_expires_at || null,
        totp_secret_enc: null, totp_last_step: null, session_version: 0, last_login_at: null,
        created_at: now, updated_at: now, created_by: a.created_by || null,
      });
      return id;
    },
    async updateAdmin(_x, id, fields, now) {
      const keys = Object.keys(fields);
      if (keys.length === 0) throw new TypeError('adminStore.updateAdmin: nothing to update');
      for (const k of keys) if (!UPDATABLE.has(k)) throw new TypeError(`adminStore.updateAdmin: ${k} is not updatable`);
      const r = rows.get(Number(id));
      if (!r) return 0;
      for (const k of keys) r[k] = k === 'must_change_password' ? Boolean(fields[k]) : (fields[k] === undefined ? null : fields[k]);
      r.updated_at = now;
      return 1;
    },
    async lockActiveOwners() {
      return [...rows.values()].filter(r => r.role === 'owner' && r.status === 'active').map(r => r.id).sort((a, b) => a - b);
    },
    async consumeTotpStep(_x, id, step) {
      const r = rows.get(Number(id));
      if (!r || (r.totp_last_step !== null && r.totp_last_step >= step)) return false;
      r.totp_last_step = step;
      return true;
    },
    async bumpSessionVersion(_x, id, now) {
      const r = rows.get(Number(id));
      if (!r) return false;
      r.session_version += 1;
      r.updated_at = now;
      return true;
    },
    async getSetting(_x, name) { return Object.prototype.hasOwnProperty.call(settings, name) ? settings[name] : null; },
    async setSetting(_x, name, value) {
      if (name !== 'audit_retention_days') throw new TypeError('adminStore: unknown setting');
      settings[name] = String(value);
    },
  };
}

module.exports = { createFakeStore };
