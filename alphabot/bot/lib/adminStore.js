'use strict';
// SQL store for admins and settings (data-model.md admins, settings). Prepared statements only, fully qualified
// table names. Every method takes `x`, anything with execute(sql, params): the pool or a transaction's tx.
// test/helpers/fakeStore.js implements the same interface in memory; test/helpers/storeContract.js keeps them equal.

const COLUMNS = ['id', 'username', 'role', 'status', 'password_hash', 'must_change_password', 'otp_expires_at',
  'totp_secret_enc', 'totp_last_step', 'session_version', 'last_login_at', 'created_at', 'updated_at', 'created_by'];
const SELECT = `SELECT ${COLUMNS.join(', ')} FROM alphabot.admins`;
const UPDATABLE = new Set(['role', 'status', 'password_hash', 'must_change_password', 'otp_expires_at',
  'totp_secret_enc', 'totp_last_step', 'last_login_at']);

function toAdmin(r) {
  if (!r) return null;
  return {
    ...r,
    id: Number(r.id),
    must_change_password: Boolean(r.must_change_password),
    totp_last_step: r.totp_last_step === null ? null : Number(r.totp_last_step),
    session_version: Number(r.session_version),
  };
}

function toParam(key, value) {
  if (key === 'must_change_password') return value ? 1 : 0;
  return value === undefined ? null : value;
}

const adminStore = {
  async countAdmins(x) {
    const [[r]] = await x.execute('SELECT COUNT(*) AS n FROM alphabot.admins');
    return Number(r.n);
  },

  async findByUsername(x, username) {
    const [rows] = await x.execute(`${SELECT} WHERE username = ?`, [username]);
    return toAdmin(rows[0]);
  },

  async findById(x, id) {
    const [rows] = await x.execute(`${SELECT} WHERE id = ?`, [id]);
    return toAdmin(rows[0]);
  },

  async listAdmins(x) {
    const [rows] = await x.execute(`${SELECT} ORDER BY username`);
    return rows.map(toAdmin);
  },

  // a: { username, role, password_hash, must_change_password, otp_expires_at, created_by }
  async insertAdmin(x, a, now) {
    const [res] = await x.execute(
      'INSERT INTO alphabot.admins (username, role, status, password_hash, must_change_password, otp_expires_at, '
      + 'session_version, created_at, updated_at, created_by) VALUES (?, ?, \'active\', ?, ?, ?, 0, ?, ?, ?)',
      [a.username, a.role, a.password_hash, toParam('must_change_password', a.must_change_password),
        a.otp_expires_at || null, now, now, a.created_by || null]);
    return Number(res.insertId);
  },

  async updateAdmin(x, id, fields, now) {
    const keys = Object.keys(fields);
    if (keys.length === 0) throw new TypeError('adminStore.updateAdmin: nothing to update');
    for (const k of keys) if (!UPDATABLE.has(k)) throw new TypeError(`adminStore.updateAdmin: ${k} is not updatable`);
    const [res] = await x.execute(
      `UPDATE alphabot.admins SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      [...keys.map(k => toParam(k, fields[k])), now, id]);
    return res.affectedRows;
  },

  // Locks every active owner row until the transaction ends (last-owner rule, FR-019).
  async lockActiveOwners(x) {
    const [rows] = await x.execute("SELECT id FROM alphabot.admins WHERE role = 'owner' AND status = 'active' ORDER BY id FOR UPDATE");
    return rows.map(r => Number(r.id));
  },

  // Accepts a TOTP step only if it is later than every step accepted before (research R4, FR-006, FR-007).
  async consumeTotpStep(x, id, step) {
    const [res] = await x.execute(
      'UPDATE alphabot.admins SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)',
      [step, id, step]);
    return res.affectedRows === 1;
  },

  async bumpSessionVersion(x, id, now) {
    const [res] = await x.execute(
      'UPDATE alphabot.admins SET session_version = session_version + 1, updated_at = ? WHERE id = ?', [now, id]);
    return res.affectedRows === 1;
  },

  async getSetting(x, name) {
    const [rows] = await x.execute('SELECT value FROM alphabot.settings WHERE name = ?', [name]);
    return rows.length ? rows[0].value : null;
  },

  // Feature 005 (research M11): the audit retention period is the one setting this store may write.
  async setSetting(x, name, value, now) {
    if (name !== 'audit_retention_days') throw new TypeError('adminStore: unknown setting');
    await x.execute(`INSERT INTO alphabot.settings (name, value, updated_at) VALUES (?, ?, ?) AS new
      ON DUPLICATE KEY UPDATE value = new.value, updated_at = new.updated_at`, [name, String(value), now]);
  },
};

module.exports = { adminStore, UPDATABLE };
