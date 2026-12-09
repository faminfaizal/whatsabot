'use strict';
// SQL store for roles, users, registrations, approvers and the registration settings rows
// (specs/002-whatsapp-registration/data-model.md). The only SQL for these tables. Prepared statements only
// (`execute`), fully qualified table names. Every function takes `x`, anything with execute(sql, params): the pool
// or a transaction's tx. test/helpers/fakeRegistrationStore.js implements the same interface in memory.
//
// Rows come back as camelCase objects. LIMIT/OFFSET values are checked integers built into the SQL text (as
// audit.js does), never user text: MySQL won't take them as prepared parameters from mysql2 reliably.

const crypto = require('node:crypto');

const PAGE_MAX = 200;
const SETTING_NAMES = Object.freeze({
  adminGroupJid: 'admin_group_jid',
  registrationExpiryHours: 'registration_expiry_hours',
  defaultRoleId: 'default_role_id',
  teamSendsPerDay: 'team_sends_per_day',
});

const bool = v => Boolean(Number(v));
const num = v => (v === null || v === undefined ? null : Number(v));
const lockClause = ({ forUpdate = false } = {}) => (forUpdate ? ' FOR UPDATE' : '');

function pageArgs({ page = 1, pageSize = PAGE_MAX } = {}) {
  const size = Number.isSafeInteger(pageSize) && pageSize > 0 && pageSize <= PAGE_MAX ? pageSize : PAGE_MAX;
  const p = Number.isSafeInteger(page) && page > 0 ? page : 1;
  return { limit: size, offset: (p - 1) * size };
}

// ---- mappers ----

function toRole(r) {
  if (!r) return null;
  const out = { id: Number(r.id), name: r.name, description: r.description, enabled: bool(r.enabled),
    groupGrantable: bool(r.group_grantable), createdAt: r.created_at, updatedAt: r.updated_at };
  if (r.user_count !== undefined) out.userCount = Number(r.user_count);
  return out;
}

function toUser(r) {
  if (!r) return null;
  return { id: Number(r.id), phone: r.phone, lid: r.lid, name: r.name, staffId: r.staff_id, department: r.department,
    lang: r.lang, roleId: Number(r.role_id), roleName: r.role_name, roleEnabled: r.role_enabled === undefined ? undefined : bool(r.role_enabled),
    state: r.state, accessExpiresAt: r.access_expires_at, lastSeenAt: r.last_seen_at,
    registrationId: num(r.registration_id), revokedAt: r.revoked_at, purgedAt: r.purged_at,
    createdAt: r.created_at, updatedAt: r.updated_at };
}

function toRegistration(r) {
  if (!r) return null;
  return { id: Number(r.id), ref: r.ref, phone: r.phone, lid: r.lid, name: r.name, staffId: r.staff_id,
    department: r.department, reason: r.reason, lang: r.lang, status: r.status, createdAt: r.created_at,
    expiresAt: r.expires_at, decidedAt: r.decided_at, decidedVia: r.decided_via, decidedBy: r.decided_by,
    roleId: num(r.role_id), roleName: r.role_name === undefined ? undefined : r.role_name,
    rejectReason: r.reject_reason, userId: num(r.user_id), notifyState: r.notify_state, groupPostedAt: r.group_posted_at,
    groupMsgId: r.group_msg_id === undefined ? null : r.group_msg_id };
}

function toApprover(r) {
  if (!r) return null;
  return { id: Number(r.id), groupJid: r.group_jid, phone: r.phone, lid: r.lid, displayName: r.display_name,
    addedBy: r.added_by, createdAt: r.created_at };
}

const refOf = id => `RG-${String(id).padStart(4, '0')}`;

// ---- SQL ----

const ROLE_COLS = 'r.id, r.name, r.description, r.enabled, r.group_grantable, r.created_at, r.updated_at';
const USER_SELECT = `SELECT u.id, u.phone, u.lid, u.name, u.staff_id, u.department, u.lang, u.role_id, r.name AS role_name,
  r.enabled AS role_enabled, u.state, u.access_expires_at, u.last_seen_at, u.registration_id, u.revoked_at, u.purged_at,
  u.created_at, u.updated_at FROM alphabot.users u JOIN alphabot.roles r ON r.id = u.role_id`;
const REG_SELECT = `SELECT g.id, g.ref, g.phone, g.lid, g.name, g.staff_id, g.department, g.reason, g.lang, g.status,
  g.created_at, g.expires_at, g.decided_at, g.decided_via, g.decided_by, g.role_id, r.name AS role_name, g.reject_reason,
  g.user_id, g.notify_state, g.group_posted_at, g.group_msg_id FROM alphabot.registrations g LEFT JOIN alphabot.roles r ON r.id = g.role_id`;
const APPROVER_SELECT = 'SELECT id, group_jid, phone, lid, display_name, added_by, created_at FROM alphabot.approvers';

const ROLE_FIELDS = { name: 'name', description: 'description', enabled: 'enabled', groupGrantable: 'group_grantable' };

const registrationStore = {
  // ---- roles ----
  async listRoles(x) {
    const [rows] = await x.execute(`SELECT ${ROLE_COLS}, (SELECT COUNT(*) FROM alphabot.users u WHERE u.role_id = r.id) AS user_count
      FROM alphabot.roles r ORDER BY r.name`);
    return rows.map(toRole);
  },

  async getRole(x, id, opts) {
    const [rows] = await x.execute(`SELECT ${ROLE_COLS} FROM alphabot.roles r WHERE r.id = ?${lockClause(opts)}`, [id]);
    return toRole(rows[0]);
  },

  async getRoleByName(x, name) {
    const [rows] = await x.execute(`SELECT ${ROLE_COLS} FROM alphabot.roles r WHERE r.name = ?`, [name]);
    return toRole(rows[0]);
  },

  async insertRole(x, { name, description = '', enabled = true, groupGrantable = false }, now) {
    const [res] = await x.execute(
      'INSERT INTO alphabot.roles (name, description, enabled, group_grantable, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [name, description, enabled ? 1 : 0, groupGrantable ? 1 : 0, now, now]);
    return Number(res.insertId);
  },

  // fields: any of name, description, enabled, groupGrantable
  async updateRole(x, id, fields, now) {
    const sets = [];
    const params = [];
    for (const [key, col] of Object.entries(ROLE_FIELDS)) {
      if (fields[key] === undefined) continue;
      sets.push(`${col} = ?`);
      params.push(typeof fields[key] === 'boolean' ? (fields[key] ? 1 : 0) : fields[key]);
    }
    if (!sets.length) return 0;
    const [res] = await x.execute(`UPDATE alphabot.roles SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, [...params, now, id]);
    return res.affectedRows;
  },

  async countUsersWithRole(x, roleId) {
    const [[r]] = await x.execute('SELECT COUNT(*) AS n FROM alphabot.users WHERE role_id = ? FOR UPDATE', [roleId]);
    return Number(r.n);
  },

  async countEnabledRoles(x) {
    const [[r]] = await x.execute('SELECT COUNT(*) AS n FROM alphabot.roles WHERE enabled = 1 FOR UPDATE');
    return Number(r.n);
  },

  // Locks the role, counts its users and deletes it only when none hold it. → { deleted, users }
  async deleteRoleIfUnused(x, id) {
    const [found] = await x.execute('SELECT id FROM alphabot.roles WHERE id = ? FOR UPDATE', [id]);
    if (!found.length) return { deleted: false, users: 0, missing: true };
    const users = await registrationStore.countUsersWithRole(x, id);
    if (users > 0) return { deleted: false, users };
    await x.execute('DELETE FROM alphabot.roles WHERE id = ?', [id]);
    return { deleted: true, users: 0 };
  },

  // ---- users ----
  async getUserById(x, id, opts) {
    const [rows] = await x.execute(`${USER_SELECT} WHERE u.id = ?${lockClause(opts)}`, [id]);
    return toUser(rows[0]);
  },

  async getUserByPhone(x, phone, opts) {
    const [rows] = await x.execute(`${USER_SELECT} WHERE u.phone = ?${lockClause(opts)}`, [phone]);
    return toUser(rows[0]);
  },

  async getUserByLid(x, lid) {
    const [rows] = await x.execute(`${USER_SELECT} WHERE u.lid = ?`, [lid]);
    return toUser(rows[0]);
  },

  // q matches name, staff ID, department or number (substring). → { rows, total }
  // teamId (feature 003): only members of that team.
  async searchUsers(x, { q = '', state = null, roleId = null, teamId = null, page, pageSize } = {}) {
    const where = [];
    const params = [];
    if (q) {
      where.push('(u.name LIKE ? OR u.staff_id LIKE ? OR u.department LIKE ? OR u.phone LIKE ?)');
      const like = `%${q.replace(/[\\%_]/g, c => `\\${c}`)}%`;
      params.push(like, like, like, like);
    }
    if (state) { where.push('u.state = ?'); params.push(state); }
    if (roleId) { where.push('u.role_id = ?'); params.push(roleId); }
    if (teamId) { where.push('EXISTS (SELECT 1 FROM alphabot.user_teams ut WHERE ut.user_id = u.id AND ut.team_id = ?)'); params.push(teamId); }
    const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const { limit, offset } = pageArgs({ page, pageSize });
    const [rows] = await x.execute(`${USER_SELECT}${clause} ORDER BY u.id LIMIT ${limit} OFFSET ${offset}`, params);
    const [[t]] = await x.execute(`SELECT COUNT(*) AS n FROM alphabot.users u${clause}`, params);
    return { rows: rows.map(toUser), total: Number(t.n) };
  },

  // Research W10: one user per number. A new number gets a new row; an existing (revoked or expired) user is
  // refreshed in place: active, the new role, name, staff ID, department and language, expiry and revoked_at
  // cleared, the LID kept (set from the registration only when the user has none). The caller has checked, in the
  // same transaction, that the user may register (FR-021). → { id, created }
  async insertOrRefreshUser(x, reg, roleId, now) {
    const [found] = await x.execute('SELECT id FROM alphabot.users WHERE phone = ? FOR UPDATE', [reg.phone]);
    if (found.length) {
      const id = Number(found[0].id);
      await x.execute(`UPDATE alphabot.users SET name = ?, staff_id = ?, department = ?, lang = ?, role_id = ?, state = 'active',
        access_expires_at = NULL, revoked_at = NULL, registration_id = ?, lid = COALESCE(lid, ?), updated_at = ? WHERE id = ?`,
        [reg.name, reg.staffId, reg.department, reg.lang, roleId, reg.id, reg.lid || null, now, id]);
      return { id, created: false };
    }
    const [res] = await x.execute(`INSERT INTO alphabot.users (phone, lid, name, staff_id, department, lang, role_id, state,
      registration_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      [reg.phone, reg.lid || null, reg.name, reg.staffId, reg.department, reg.lang, roleId, reg.id, now, now]);
    return { id: Number(res.insertId), created: true };
  },

  // state: 'active' | 'suspended' | 'revoked'. Revoking sets revoked_at.
  async setUserState(x, id, state, now) {
    const [res] = await x.execute(
      `UPDATE alphabot.users SET state = ?, revoked_at = ${state === 'revoked' ? '?' : 'revoked_at'}, updated_at = ? WHERE id = ?`,
      state === 'revoked' ? [state, now, now, id] : [state, now, id]);
    return res.affectedRows;
  },

  async setUserRole(x, id, roleId, now) {
    const [res] = await x.execute('UPDATE alphabot.users SET role_id = ?, updated_at = ? WHERE id = ?', [roleId, now, id]);
    return res.affectedRows;
  },

  async setUserExpiry(x, id, expiresAt, now) {
    const [res] = await x.execute('UPDATE alphabot.users SET access_expires_at = ?, updated_at = ? WHERE id = ?', [expiresAt, now, id]);
    return res.affectedRows;
  },

  async setUserLang(x, id, lang, now) {
    const [res] = await x.execute('UPDATE alphabot.users SET lang = ?, updated_at = ? WHERE id = ?', [lang, now, id]);
    return res.affectedRows;
  },

  // Saves a newly seen LID (FR-009). Never overwrites another LID.
  async setUserLid(x, id, lid, now) {
    const [res] = await x.execute('UPDATE alphabot.users SET lid = ?, updated_at = ? WHERE id = ? AND lid IS NULL', [lid, now, id]);
    return res.affectedRows;
  },

  // entries: [[userId, Date], ...]. One statement per 500 entries (research W18).
  async touchLastSeen(x, entries) {
    let written = 0;
    for (let i = 0; i < entries.length; i += 500) {
      const chunk = entries.slice(i, i + 500);
      const cases = chunk.map(() => 'WHEN ? THEN ?').join(' ');
      const ids = chunk.map(() => '?').join(', ');
      const params = [...chunk.flatMap(([id, at]) => [id, at]), ...chunk.map(([id]) => id)];
      const [res] = await x.execute(
        `UPDATE alphabot.users SET last_seen_at = CASE id ${cases} END WHERE id IN (${ids})`,
        params);
      written += res.affectedRows;
    }
    return written;
  },

  // ---- registrations ----

  // Inserts a pending registration and gives it its ref (RG- + id padded to 4; research W8). A second pending one for
  // the same number fails with ER_DUP_ENTRY on uq_registrations_pending_phone. → { id, ref }
  async insertRegistration(x, r, now) {
    const temp = `~${crypto.randomBytes(7).toString('hex')}`;
    const [res] = await x.execute(`INSERT INTO alphabot.registrations (ref, phone, lid, name, staff_id, department, reason, lang,
      status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [temp, r.phone, r.lid || null, r.name, r.staffId, r.department, r.reason, r.lang, now, r.expiresAt]);
    const id = Number(res.insertId);
    const ref = refOf(id);
    await x.execute('UPDATE alphabot.registrations SET ref = ? WHERE id = ?', [ref, id]);
    return { id, ref };
  },

  async getRegistrationByRef(x, ref, opts) {
    const [rows] = await x.execute(`${REG_SELECT} WHERE g.ref = ?${lockClause(opts)}`, [ref]);
    return toRegistration(rows[0]);
  },

  async getPendingByPhone(x, phone) {
    const [rows] = await x.execute(`${REG_SELECT} WHERE g.pending_phone = ?`, [phone]);
    return toRegistration(rows[0]);
  },

  // Oldest first. → { rows, total }
  async listRegistrations(x, { status = 'pending', page, pageSize } = {}) {
    const { limit, offset } = pageArgs({ page, pageSize });
    const [rows] = await x.execute(`${REG_SELECT} WHERE g.status = ? ORDER BY g.id LIMIT ${limit} OFFSET ${offset}`, [status]);
    const [[t]] = await x.execute('SELECT COUNT(*) AS n FROM alphabot.registrations WHERE status = ?', [status]);
    return { rows: rows.map(toRegistration), total: Number(t.n) };
  },

  // Whether another pending registration or a user already has this staff ID (FR-050).
  async staffIdInUse(x, staffId, { exceptRegistrationId = 0 } = {}) {
    const [[r]] = await x.execute(`SELECT
      (SELECT COUNT(*) FROM alphabot.registrations WHERE status = 'pending' AND staff_id = ? AND id <> ?)
      + (SELECT COUNT(*) FROM alphabot.users WHERE staff_id = ?) AS n`, [staffId, exceptRegistrationId, staffId]);
    return Number(r.n) > 0;
  },

  // First decision wins (research W9): changes the row only while it is still pending. → affected rows (0 or 1)
  // d: { status: 'approved' | 'rejected' | 'expired', via, by, roleId?, rejectReason? }
  async decideRegistration(x, id, d, now) {
    const [res] = await x.execute(`UPDATE alphabot.registrations SET status = ?, decided_at = ?, decided_via = ?, decided_by = ?,
      role_id = ?, reject_reason = ?, notify_state = 'pending' WHERE id = ? AND status = 'pending'`,
      [d.status, now, d.via, d.by, d.roleId || null, d.rejectReason || null, id]);
    return res.affectedRows;
  },

  async setRegistrationUser(x, id, userId) {
    await x.execute('UPDATE alphabot.registrations SET user_id = ? WHERE id = ?', [userId, id]);
  },

  async dueForExpiry(x, now, limit = 100) {
    const n = Number.isSafeInteger(limit) && limit > 0 && limit <= 1000 ? limit : 100;
    const [rows] = await x.execute(`${REG_SELECT} WHERE g.status = 'pending' AND g.expires_at <= ? ORDER BY g.id LIMIT ${n}`, [now]);
    return rows.map(toRegistration);
  },

  // Outcomes still to send that were decided at or after `since`.
  async notifyQueue(x, since) {
    const [rows] = await x.execute(`${REG_SELECT} WHERE g.notify_state = 'pending' AND g.decided_at >= ? ORDER BY g.decided_at, g.id`, [since]);
    return rows.map(toRegistration);
  },

  // Marks outcomes older than `before` dropped. → how many
  async dropOldNotifications(x, before) {
    const [res] = await x.execute(
      "UPDATE alphabot.registrations SET notify_state = 'dropped' WHERE notify_state = 'pending' AND decided_at < ?", [before]);
    return res.affectedRows;
  },

  async markNotified(x, id, state = 'sent') {
    const [res] = await x.execute(
      "UPDATE alphabot.registrations SET notify_state = ? WHERE id = ? AND notify_state = 'pending'", [state, id]);
    return res.affectedRows;
  },

  // msgId: the summary's WhatsApp message id, for decisions by reply (migration 005).
  async markPosted(x, id, now, msgId = null) {
    await x.execute('UPDATE alphabot.registrations SET group_posted_at = ?, group_msg_id = ? WHERE id = ? AND group_posted_at IS NULL',
      [now, msgId, id]);
  },

  // The registration whose summary is the message an approver replied to, or null.
  async getRegistrationByGroupMsgId(x, msgId) {
    const [rows] = await x.execute(`${REG_SELECT} WHERE g.group_msg_id = ? ORDER BY g.id DESC LIMIT 1`, [msgId]);
    return toRegistration(rows[0]);
  },

  async unpostedPending(x) {
    const [rows] = await x.execute(`${REG_SELECT} WHERE g.status = 'pending' AND g.group_posted_at IS NULL ORDER BY g.id LIMIT 100`);
    return rows.map(toRegistration);
  },

  // ---- retention (research W19; FR-039, FR-039a) ----

  // Rejected and expired registrations decided before `cutoff`. → rows deleted
  async purgeDecidedRegistrations(x, cutoff) {
    const [res] = await x.execute(
      "DELETE FROM alphabot.registrations WHERE status IN ('rejected', 'expired') AND decided_at < ?", [cutoff]);
    return res.affectedRows;
  },

  // Revoked users whose revocation is older than `cutoff` and who haven't registered again: their personal details
  // (and the approved registrations that hold the same details) are removed; the users row and its id stay, so audit
  // records still point somewhere. → users purged
  async purgeRevokedUsers(x, cutoff, now) {
    // Feature 003 (FR-009): their team memberships go with their details.
    await x.execute(`DELETE FROM alphabot.user_teams WHERE user_id IN (
      SELECT id FROM (SELECT id FROM alphabot.users WHERE state = 'revoked' AND revoked_at < ? AND purged_at IS NULL) AS due)`, [cutoff]);
    await x.execute(`DELETE FROM alphabot.registrations WHERE status = 'approved' AND user_id IN (
      SELECT id FROM (SELECT id FROM alphabot.users WHERE state = 'revoked' AND revoked_at < ? AND purged_at IS NULL) AS due)`, [cutoff]);
    const [res] = await x.execute(`UPDATE alphabot.users SET phone = NULL, lid = NULL, name = NULL, staff_id = NULL,
      department = NULL, purged_at = ?, updated_at = ? WHERE state = 'revoked' AND revoked_at < ? AND purged_at IS NULL`,
      [now, now, cutoff]);
    return res.affectedRows;
  },

  // ---- approvers ----
  async listApprovers(x, groupJid) {
    const [rows] = await x.execute(`${APPROVER_SELECT} WHERE group_jid = ? ORDER BY id`, [groupJid]);
    return rows.map(toApprover);
  },

  async addApprover(x, { groupJid, phone = null, lid = null, displayName, addedBy }, now) {
    const [res] = await x.execute(`INSERT INTO alphabot.approvers (group_jid, phone, lid, display_name, added_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, [groupJid, phone, lid, displayName, addedBy, now]);
    return Number(res.insertId);
  },

  async deleteApprover(x, id) {
    const [res] = await x.execute('DELETE FROM alphabot.approvers WHERE id = ?', [id]);
    return res.affectedRows;
  },

  async deleteApproversForGroup(x, groupJid) {
    const [res] = await x.execute('DELETE FROM alphabot.approvers WHERE group_jid = ?', [groupJid]);
    return res.affectedRows;
  },

  async deleteAllApprovers(x) {
    const [res] = await x.execute('DELETE FROM alphabot.approvers');
    return res.affectedRows;
  },

  // Matches by number first, then LID (research W14, parking-permit lesson 6).
  async matchApprover(x, groupJid, { phone = null, lid = null }) {
    if (phone) {
      const [rows] = await x.execute(`${APPROVER_SELECT} WHERE group_jid = ? AND phone = ?`, [groupJid, phone]);
      if (rows.length) return toApprover(rows[0]);
    }
    if (lid) {
      const [rows] = await x.execute(`${APPROVER_SELECT} WHERE group_jid = ? AND lid = ?`, [groupJid, lid]);
      if (rows.length) return toApprover(rows[0]);
    }
    return null;
  },

  // ---- settings ----
  async getRegSettings(x) {
    const names = Object.values(SETTING_NAMES);
    const [rows] = await x.execute(`SELECT name, value FROM alphabot.settings WHERE name IN (${names.map(() => '?').join(', ')})`, names);
    const v = Object.fromEntries(rows.map(r => [r.name, r.value]));
    return {
      adminGroupJid: v.admin_group_jid || '',
      registrationExpiryHours: Number(v.registration_expiry_hours || 72),
      defaultRoleId: v.default_role_id ? Number(v.default_role_id) : null,
      teamSendsPerDay: Number(v.team_sends_per_day || 10),
    };
  },

  // key: 'adminGroupJid' | 'registrationExpiryHours' | 'defaultRoleId' | 'teamSendsPerDay'
  async setRegSetting(x, key, value, now) {
    const name = SETTING_NAMES[key];
    if (!name) throw new TypeError('registrationStore: unknown setting');
    await x.execute(`INSERT INTO alphabot.settings (name, value, updated_at) VALUES (?, ?, ?) AS new
      ON DUPLICATE KEY UPDATE value = new.value, updated_at = new.updated_at`, [name, String(value), now]);
  },
};

module.exports = { registrationStore, refOf, PAGE_MAX, SETTING_NAMES };
