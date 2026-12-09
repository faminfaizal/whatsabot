'use strict';
// In-memory twin of lib/registrationStore.js (T011): the same functions and return shapes, the same unique keys
// (registrations.pending_phone, users.phone, users.lid, roles.name ignoring case, approvers per group), and the same
// conditional decide (first decision wins). `x` is ignored. snapshot()/restore() let a fake transaction roll back.

const { refOf, PAGE_MAX } = require('../../lib/registrationStore');

const dup = key => Object.assign(new Error(`Duplicate entry for key '${key}'`), { code: 'ER_DUP_ENTRY' });
const refErr = () => Object.assign(new Error('Cannot delete or update a parent row'), { code: 'ER_ROW_IS_REFERENCED_2' });
const clone = v => (v ? structuredClone(v) : null);

function createFakeRegistrationStore({ seedStaff = true } = {}) {
  let db = {
    roles: new Map(), users: new Map(), registrations: new Map(), approvers: new Map(),
    settings: { adminGroupJid: '', registrationExpiryHours: 72, defaultRoleId: null, teamSendsPerDay: 10 },
    next: { roles: 1, users: 1, registrations: 1, approvers: 1 },
  };
  const T0 = new Date('2026-12-01T00:00:00.000Z');
  if (seedStaff) {
    db.roles.set(1, { id: 1, name: 'STAFF', description: 'Default role for approved staff', enabled: true, groupGrantable: true, createdAt: T0, updatedAt: T0 });
    db.next.roles = 2;
    db.settings.defaultRoleId = 1;
  }

  const page = ({ page: p = 1, pageSize = PAGE_MAX } = {}) => {
    const size = Number.isSafeInteger(pageSize) && pageSize > 0 && pageSize <= PAGE_MAX ? pageSize : PAGE_MAX;
    const n = Number.isSafeInteger(p) && p > 0 ? p : 1;
    return [(n - 1) * size, n * size];
  };
  const roleName = id => db.roles.get(id)?.name;
  const withRole = u => (u ? { ...clone(u), roleName: roleName(u.roleId), roleEnabled: db.roles.get(u.roleId)?.enabled } : null);
  const withRegRole = r => (r ? { ...clone(r), roleName: r.roleId ? roleName(r.roleId) : null } : null);
  // Feature 003: the fake team store links itself here (fakeTeamStore.js) so the Users search can filter by team and the
  // revoked-user purge can remove memberships.
  let teamLink = null;
  const usersWithRole = id => [...db.users.values()].filter(u => u.roleId === id).length;

  function checkUserUnique(u, selfId = 0) {
    for (const o of db.users.values()) {
      if (o.id === selfId) continue;
      if (u.phone && o.phone === u.phone) throw dup('users.uq_users_phone');
      if (u.lid && o.lid === u.lid) throw dup('users.uq_users_lid');
    }
  }

  const store = {
    snapshot: () => structuredClone(db),
    restore: snap => { db = structuredClone(snap); },
    _db: () => db,
    linkTeams: (idsOf, removeAll) => { teamLink = { idsOf, removeAll }; },

    // ---- roles ----
    async listRoles() {
      return [...db.roles.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).map(r => ({ ...clone(r), userCount: usersWithRole(r.id) }));
    },
    async getRole(_x, id) { return clone(db.roles.get(Number(id))); },
    async getRoleByName(_x, name) {
      return clone([...db.roles.values()].find(r => r.name.toLowerCase() === String(name).toLowerCase()));
    },
    async insertRole(_x, { name, description = '', enabled = true, groupGrantable = false }, now) {
      if ([...db.roles.values()].some(r => r.name.toLowerCase() === name.toLowerCase())) throw dup('roles.uq_roles_name');
      const id = db.next.roles++;
      db.roles.set(id, { id, name, description, enabled: Boolean(enabled), groupGrantable: Boolean(groupGrantable), createdAt: now, updatedAt: now });
      return id;
    },
    async updateRole(_x, id, fields, now) {
      const r = db.roles.get(Number(id));
      if (!r) return 0;
      if (fields.name !== undefined && [...db.roles.values()].some(o => o.id !== r.id && o.name.toLowerCase() === fields.name.toLowerCase())) {
        throw dup('roles.uq_roles_name');
      }
      for (const k of ['name', 'description', 'enabled', 'groupGrantable']) if (fields[k] !== undefined) r[k] = fields[k];
      r.updatedAt = now;
      return 1;
    },
    async countUsersWithRole(_x, roleId) { return usersWithRole(Number(roleId)); },
    async countEnabledRoles() { return [...db.roles.values()].filter(r => r.enabled).length; },
    async deleteRoleIfUnused(_x, id) {
      if (!db.roles.has(Number(id))) return { deleted: false, users: 0, missing: true };
      const users = usersWithRole(Number(id));
      if (users > 0) return { deleted: false, users };
      db.roles.delete(Number(id));
      return { deleted: true, users: 0 };
    },

    // ---- users ----
    async getUserById(_x, id) { return withRole(db.users.get(Number(id))); },
    async getUserByPhone(_x, phone) { return withRole([...db.users.values()].find(u => u.phone === phone)); },
    async getUserByLid(_x, lid) { return withRole([...db.users.values()].find(u => u.lid === lid)); },
    async searchUsers(_x, { q = '', state = null, roleId = null, teamId = null, page: p, pageSize } = {}) {
      const needle = String(q).toLowerCase();
      const all = [...db.users.values()].filter(u => (!needle || [u.name, u.staffId, u.department, u.phone].some(v => v && v.toLowerCase().includes(needle)))
        && (!state || u.state === state) && (!roleId || u.roleId === roleId)
        && (!teamId || (teamLink && teamLink.idsOf(u.id).includes(Number(teamId))))).sort((a, b) => a.id - b.id);
      const [from, to] = page({ page: p, pageSize });
      return { rows: all.slice(from, to).map(withRole), total: all.length };
    },
    async insertOrRefreshUser(_x, reg, roleId, now) {
      if (!db.roles.has(roleId)) throw Object.assign(new Error('foreign key'), { code: 'ER_NO_REFERENCED_ROW_2' });
      const found = [...db.users.values()].find(u => u.phone === reg.phone);
      if (found) {
        Object.assign(found, { name: reg.name, staffId: reg.staffId, department: reg.department, lang: reg.lang, roleId,
          state: 'active', accessExpiresAt: null, revokedAt: null, registrationId: reg.id, lid: found.lid || reg.lid || null, updatedAt: now });
        return { id: found.id, created: false };
      }
      const u = { phone: reg.phone, lid: reg.lid || null };
      checkUserUnique(u);
      const id = db.next.users++;
      db.users.set(id, { id, phone: reg.phone, lid: reg.lid || null, name: reg.name, staffId: reg.staffId, department: reg.department,
        lang: reg.lang, roleId, state: 'active', accessExpiresAt: null, lastSeenAt: null, registrationId: reg.id,
        revokedAt: null, purgedAt: null, createdAt: now, updatedAt: now });
      return { id, created: true };
    },
    async setUserState(_x, id, state, now) {
      const u = db.users.get(Number(id));
      if (!u) return 0;
      u.state = state;
      if (state === 'revoked') u.revokedAt = now;
      u.updatedAt = now;
      return 1;
    },
    async setUserRole(_x, id, roleId, now) { const u = db.users.get(Number(id)); if (!u) return 0; u.roleId = roleId; u.updatedAt = now; return 1; },
    async setUserExpiry(_x, id, at, now) { const u = db.users.get(Number(id)); if (!u) return 0; u.accessExpiresAt = at; u.updatedAt = now; return 1; },
    async setUserLang(_x, id, lang, now) { const u = db.users.get(Number(id)); if (!u) return 0; u.lang = lang; u.updatedAt = now; return 1; },
    async setUserLid(_x, id, lid, now) {
      const u = db.users.get(Number(id));
      if (!u || u.lid) return 0;
      checkUserUnique({ lid }, u.id);
      u.lid = lid; u.updatedAt = now;
      return 1;
    },
    async touchLastSeen(_x, entries) {
      let n = 0;
      for (const [id, at] of entries) { const u = db.users.get(Number(id)); if (u) { u.lastSeenAt = at; n++; } }
      return n;
    },

    // ---- registrations ----
    async insertRegistration(_x, r, now) {
      if ([...db.registrations.values()].some(g => g.status === 'pending' && g.phone === r.phone)) {
        throw dup('registrations.uq_registrations_pending_phone');
      }
      const id = db.next.registrations++;
      const ref = refOf(id);
      db.registrations.set(id, { id, ref, phone: r.phone, lid: r.lid || null, name: r.name, staffId: r.staffId,
        department: r.department, reason: r.reason, lang: r.lang, status: 'pending', createdAt: now, expiresAt: r.expiresAt,
        decidedAt: null, decidedVia: null, decidedBy: null, roleId: null, rejectReason: null, userId: null,
        notifyState: null, groupPostedAt: null, groupMsgId: null });
      return { id, ref };
    },
    async getRegistrationByRef(_x, ref) { return withRegRole([...db.registrations.values()].find(g => g.ref === ref)); },
    async getPendingByPhone(_x, phone) {
      return withRegRole([...db.registrations.values()].find(g => g.status === 'pending' && g.phone === phone));
    },
    async listRegistrations(_x, { status = 'pending', page: p, pageSize } = {}) {
      const all = [...db.registrations.values()].filter(g => g.status === status).sort((a, b) => a.id - b.id);
      const [from, to] = page({ page: p, pageSize });
      return { rows: all.slice(from, to).map(withRegRole), total: all.length };
    },
    async staffIdInUse(_x, staffId, { exceptRegistrationId = 0 } = {}) {
      const s = String(staffId).toLowerCase();
      return [...db.registrations.values()].some(g => g.status === 'pending' && g.id !== exceptRegistrationId && g.staffId.toLowerCase() === s)
        || [...db.users.values()].some(u => u.staffId && u.staffId.toLowerCase() === s);
    },
    async decideRegistration(_x, id, d, now) {
      const g = db.registrations.get(Number(id));
      if (!g || g.status !== 'pending') return 0;
      Object.assign(g, { status: d.status, decidedAt: now, decidedVia: d.via, decidedBy: d.by, roleId: d.roleId || null,
        rejectReason: d.rejectReason || null, notifyState: 'pending' });
      return 1;
    },
    async setRegistrationUser(_x, id, userId) { const g = db.registrations.get(Number(id)); if (g) g.userId = userId; },
    async dueForExpiry(_x, now, limit = 100) {
      return [...db.registrations.values()].filter(g => g.status === 'pending' && g.expiresAt <= now)
        .sort((a, b) => a.id - b.id).slice(0, limit).map(withRegRole);
    },
    async notifyQueue(_x, since) {
      return [...db.registrations.values()].filter(g => g.notifyState === 'pending' && g.decidedAt >= since)
        .sort((a, b) => a.decidedAt - b.decidedAt || a.id - b.id).map(withRegRole);
    },
    async dropOldNotifications(_x, before) {
      let n = 0;
      for (const g of db.registrations.values()) {
        if (g.notifyState === 'pending' && g.decidedAt < before) { g.notifyState = 'dropped'; n++; }
      }
      return n;
    },
    async markNotified(_x, id, state = 'sent') {
      const g = db.registrations.get(Number(id));
      if (!g || g.notifyState !== 'pending') return 0;
      g.notifyState = state;
      return 1;
    },
    async markPosted(_x, id, now, msgId = null) {
      const g = db.registrations.get(Number(id));
      if (g && !g.groupPostedAt) { g.groupPostedAt = now; g.groupMsgId = msgId; }
    },
    async getRegistrationByGroupMsgId(_x, msgId) {
      return withRegRole([...db.registrations.values()].filter(g => g.groupMsgId === msgId).sort((a, b) => b.id - a.id)[0]);
    },
    async unpostedPending() {
      return [...db.registrations.values()].filter(g => g.status === 'pending' && !g.groupPostedAt).sort((a, b) => a.id - b.id).map(withRegRole);
    },

    // ---- retention ----
    async purgeDecidedRegistrations(_x, cutoff) {
      let n = 0;
      for (const [id, g] of db.registrations) {
        if ((g.status === 'rejected' || g.status === 'expired') && g.decidedAt < cutoff) { db.registrations.delete(id); n++; }
      }
      return n;
    },
    async purgeRevokedUsers(_x, cutoff, now) {
      let n = 0;
      for (const u of db.users.values()) {
        if (u.state !== 'revoked' || !u.revokedAt || !(u.revokedAt < cutoff) || u.purgedAt) continue;
        for (const [id, g] of db.registrations) if (g.status === 'approved' && g.userId === u.id) db.registrations.delete(id);
        if (teamLink) teamLink.removeAll(u.id);
        Object.assign(u, { phone: null, lid: null, name: null, staffId: null, department: null, purgedAt: now, updatedAt: now });
        n++;
      }
      return n;
    },

    // ---- approvers ----
    async listApprovers(_x, groupJid) { return [...db.approvers.values()].filter(a => a.groupJid === groupJid).map(clone); },
    async addApprover(_x, { groupJid, phone = null, lid = null, displayName, addedBy }, now) {
      if (!phone && !lid) throw Object.assign(new Error('check constraint'), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
      for (const a of db.approvers.values()) {
        if (a.groupJid !== groupJid) continue;
        if (phone && a.phone === phone) throw dup('approvers.uq_approvers_group_phone');
        if (lid && a.lid === lid) throw dup('approvers.uq_approvers_group_lid');
      }
      const id = db.next.approvers++;
      db.approvers.set(id, { id, groupJid, phone, lid, displayName, addedBy, createdAt: now });
      return id;
    },
    async deleteApprover(_x, id) { return db.approvers.delete(Number(id)) ? 1 : 0; },
    async deleteApproversForGroup(_x, groupJid) {
      let n = 0;
      for (const [id, a] of db.approvers) if (a.groupJid === groupJid) { db.approvers.delete(id); n++; }
      return n;
    },
    async deleteAllApprovers() { const n = db.approvers.size; db.approvers.clear(); return n; },
    async matchApprover(_x, groupJid, { phone = null, lid = null }) {
      const list = [...db.approvers.values()].filter(a => a.groupJid === groupJid);
      return clone((phone && list.find(a => a.phone === phone)) || (lid && list.find(a => a.lid === lid)) || null);
    },

    // ---- settings ----
    async getRegSettings() { return { ...db.settings }; },
    async setRegSetting(_x, key, value) {
      if (!(key in db.settings)) throw new TypeError('registrationStore: unknown setting');
      db.settings[key] = key === 'adminGroupJid' ? String(value) : Number(value);
    },
  };

  // A role in use can't be deleted outright (the FK), as in MySQL.
  store.deleteRoleRaw = id => { if (usersWithRole(Number(id))) throw refErr(); db.roles.delete(Number(id)); };
  return store;
}

module.exports = { createFakeRegistrationStore };
