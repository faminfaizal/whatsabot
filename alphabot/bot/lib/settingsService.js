'use strict';
// Registration settings and the daily team-send cap (feature 002 US6; feature 003 FR-021; FR-022, FR-023, FR-025, FR-045a; research W14). Each change commits with
// one setting_changed record (target: the setting name, or 'approvers'; detail values are never personal data).
//
//   get(role)                              → { adminGroup, approvers, defaultRoleId, expiryHours, teamSendsPerDay }; auditors see numbers masked
//   set(actor, { adminGroupJid?, defaultRoleId?, expiryHours?, teamSendsPerDay? })
//       adminGroupJid: '' (group approvals off) or a group the bot is in; changing it deletes every approver in the
//       same transaction, then posts each still-pending summary (FR-022)
//   members(jid)                           → the approver picker list (groupMembers.js)
//   addApprover(actor, key) / removeApprover(actor, id)
//
// actor: { username, ref }. Results: { ok: true, id? } or { ok: false, code: 'invalid' | 'not_group' | 'not_connected'
// | 'role_unavailable' | 'not_found' | 'stale' | 'hidden' | 'taken' | 'unavailable' }.

const { maskPhone } = require('./log');

const SENDS_PER_DAY_MIN = 1;
const SENDS_PER_DAY_MAX = 50;
const GROUP_JID = /^[0-9]{5,30}(-[0-9]{1,20})?@g\.us$/;
const fail = code => ({ ok: false, code });

// Thrown inside a transaction so a refusal rolls back any change the same request already made.
class Refusal extends Error { constructor(code) { super(code); this.code = code; } }
const errCode = err => (err && (err.code || err.name)) || 'unknown';

function createSettingsService({ store, audit, transaction, reader, now = Date.now, log, wa, members, registrations }) {
  const date = () => new Date(now());
  const record = (tx, actor, target, detail) => audit.append(tx, { request_id: actor.ref, actor_type: 'admin',
    actor_id: actor.username, event: 'setting_changed', target, result: 'ok', detail });

  async function guarded(actor, fn) {
    try {
      return await transaction(tx => fn(tx));
    } catch (err) {
      if (err instanceof Refusal) return fail(err.code);
      if (err && err.code === 'ER_DUP_ENTRY') return fail('taken');
      log.error(`settings change failed (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
  }

  async function groupList() {
    try { return (await wa.groups()) || null; } catch { return null; }
  }

  async function get(role) {
    const s = await store.getRegSettings(reader);
    let adminGroup = null;
    if (s.adminGroupJid) {
      const groups = await groupList();
      const g = groups && groups.find(x => x.jid === s.adminGroupJid);
      adminGroup = { jid: s.adminGroupJid, subject: g ? g.subject : '' };
    }
    const rows = s.adminGroupJid ? await store.listApprovers(reader, s.adminGroupJid) : [];
    const writer = role === 'owner' || role === 'admin';
    return {
      adminGroup,
      approvers: rows.map(a => ({ id: a.id, name: a.displayName,
        number: a.phone ? (writer ? `+${a.phone}` : maskPhone(`+${a.phone}`)) : null })),
      defaultRoleId: s.defaultRoleId,
      expiryHours: s.registrationExpiryHours,
      teamSendsPerDay: s.teamSendsPerDay,
    };
  }

  async function set(actor, { adminGroupJid, defaultRoleId, expiryHours, teamSendsPerDay }) {
    if (adminGroupJid !== undefined && (typeof adminGroupJid !== 'string' || (adminGroupJid !== '' && !GROUP_JID.test(adminGroupJid)))) return fail('invalid');
    if (defaultRoleId !== undefined && (!Number.isSafeInteger(defaultRoleId) || defaultRoleId < 1)) return fail('invalid');
    if (expiryHours !== undefined && (!Number.isSafeInteger(expiryHours) || expiryHours < 24 || expiryHours > 720)) return fail('invalid');
    if (teamSendsPerDay !== undefined && (!Number.isSafeInteger(teamSendsPerDay) || teamSendsPerDay < SENDS_PER_DAY_MIN || teamSendsPerDay > SENDS_PER_DAY_MAX)) return fail('invalid');
    if (adminGroupJid) {
      const groups = await groupList();
      if (!groups) return fail('not_connected');
      if (!groups.some(g => g.jid === adminGroupJid)) return fail('not_group');
    }
    let groupChanged = false;
    const out = await guarded(actor, async tx => {
      const s = await store.getRegSettings(tx);
      if (adminGroupJid !== undefined && adminGroupJid !== s.adminGroupJid) {
        const cleared = await store.deleteAllApprovers(tx);
        await store.setRegSetting(tx, 'adminGroupJid', adminGroupJid, date());
        await record(tx, actor, 'admin_group_jid', { from: s.adminGroupJid, to: adminGroupJid, approvers_cleared: cleared });
        groupChanged = true;
      }
      if (defaultRoleId !== undefined && defaultRoleId !== s.defaultRoleId) {
        const role = await store.getRole(tx, defaultRoleId, { forUpdate: true });
        if (!role || !role.enabled) throw new Refusal('role_unavailable');
        const old = s.defaultRoleId ? await store.getRole(tx, s.defaultRoleId) : null;
        await store.setRegSetting(tx, 'defaultRoleId', role.id, date());
        await record(tx, actor, 'default_role_id', { from: old ? old.name : null, to: role.name });
      }
      if (expiryHours !== undefined && expiryHours !== s.registrationExpiryHours) {
        await store.setRegSetting(tx, 'registrationExpiryHours', expiryHours, date());
        await record(tx, actor, 'registration_expiry_hours', { from: s.registrationExpiryHours, to: expiryHours });
      }
      if (teamSendsPerDay !== undefined && teamSendsPerDay !== s.teamSendsPerDay) {
        await store.setRegSetting(tx, 'teamSendsPerDay', teamSendsPerDay, date());
        await record(tx, actor, 'team_sends_per_day', { from: s.teamSendsPerDay, to: teamSendsPerDay });
      }
      return { ok: true };
    });
    if (out.ok && groupChanged) {
      await wa.refreshSettings();
      registrations.postUnposted().catch(() => log.error('posting registration summaries failed', actor.ref));
    }
    return out;
  }

  async function memberList(jid) {
    if (typeof jid !== 'string' || !GROUP_JID.test(jid)) return fail('invalid');
    let metadata;
    try { metadata = await wa.groupMetadata(jid); } catch { return fail('not_group'); }
    if (!metadata) return fail('not_connected');
    const approvers = await store.listApprovers(reader, jid);
    return { ok: true, members: members.members(jid, metadata, approvers) };
  }

  async function addApprover(actor, key) {
    const m = members.resolve(key);
    if (!m) return fail('not_found');
    if (!m.phone && !m.lid) return fail('hidden');
    return guarded(actor, async tx => {
      const s = await store.getRegSettings(tx);
      if (!s.adminGroupJid || m.groupJid !== s.adminGroupJid) return fail('stale');
      const id = await store.addApprover(tx, { groupJid: m.groupJid, phone: m.phone, lid: m.lid,
        displayName: (m.name || 'Approver').slice(0, 80), addedBy: actor.username }, date());
      await record(tx, actor, 'approvers', { to: `AP-${id}` });
      return { ok: true, id };
    });
  }

  async function removeApprover(actor, id) {
    return guarded(actor, async tx => {
      const n = await store.deleteApprover(tx, id);
      if (!n) return fail('not_found');
      await record(tx, actor, 'approvers', { from: `AP-${id}` });
      return { ok: true };
    });
  }

  return { get, set, members: memberList, addApprover, removeApprover };
}

module.exports = { createSettingsService, GROUP_JID, SENDS_PER_DAY_MIN, SENDS_PER_DAY_MAX };
