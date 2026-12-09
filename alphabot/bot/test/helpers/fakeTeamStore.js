'use strict';
// In-memory twin of lib/teamStore.js (T006): the same functions and return shapes, the same unique keys (teams.name
// ignoring case, one membership per user and team, one delivery per person per send) and cascades (deleting a team removes
// its memberships; deleting a send removes its chosen teams and deliveries). `x` is ignored. snapshot()/restore() let a
// fake transaction roll back.
//
// Users come from the fake registration store (`regStore._db().users`), as the real store joins `users`. The fake
// registration store's team filter (searchUsers with teamId) is linked to this store's memberships.

const { PAGE_MAX } = require('../../lib/teamStore');

const dup = key => Object.assign(new Error(`Duplicate entry for key '${key}'`), { code: 'ER_DUP_ENTRY' });
const noParent = () => Object.assign(new Error('Cannot add or update a child row'), { code: 'ER_NO_REFERENCED_ROW_2' });
const lower = s => String(s).toLowerCase();
const byName = (a, b) => (lower(a.name) < lower(b.name) ? -1 : lower(a.name) > lower(b.name) ? 1 : a.id - b.id);
const ENDING = ['finished', 'cancelled', 'incomplete'];

function createFakeTeamStore(regStore) {
  let db = {
    teams: new Map(), userTeams: new Map(), sends: new Map(), sendTeams: [], deliveries: new Map(),
    next: { teams: 1, sends: 1 },
  };
  const users = () => regStore._db().users;
  const ut = (u, t) => `${u}:${t}`;
  const dk = (s, u) => `${s}:${u}`;

  const memberCount = teamId => [...db.userTeams.values()].filter(m => m.teamId === teamId).length;
  const teamOut = t => ({ id: t.id, name: t.name, members: memberCount(t.id) });
  const deliveriesOf = sendId => [...db.deliveries.values()].filter(d => d.sendId === sendId);
  const countsOf = sendId => {
    const c = { waiting: 0, sending: 0, sent: 0, failed: 0, skipped: 0 };
    for (const d of deliveriesOf(sendId)) c[d.status] += 1;
    return c;
  };
  const sendOut = s => {
    const c = countsOf(s.id);
    return { ...s, teams: db.sendTeams.filter(t => t.sendId === s.id).sort((a, b) => a.teamId - b.teamId).map(t => t.teamName),
      counts: { sent: c.sent, waiting: c.waiting + c.sending, failed: c.failed, skipped: c.skipped } };
  };
  const rawSend = s => (s ? { ...s } : null);
  const sendRaw = id => db.sends.get(Number(id));

  const store = {
    snapshot: () => structuredClone(db),
    restore: snap => { db = structuredClone(snap); },
    _db: () => db,

    // ---- teams ----
    async listTeams() { return [...db.teams.values()].sort(byName).map(teamOut); },
    async getTeam(_x, id) { const t = db.teams.get(Number(id)); return t ? { id: t.id, name: t.name, members: undefined } : null; },
    async getTeamsByIds(_x, list) {
      return list.map(Number).filter(id => db.teams.has(id)).map(id => ({ id, name: db.teams.get(id).name, members: undefined }));
    },
    async insertTeam(_x, name, now) {
      if ([...db.teams.values()].some(t => lower(t.name) === lower(name))) throw dup('teams.uq_teams_name');
      const id = db.next.teams++;
      db.teams.set(id, { id, name, createdAt: now, updatedAt: now });
      return id;
    },
    async renameTeam(_x, id, name, now) {
      const t = db.teams.get(Number(id));
      if (!t) return 0;
      if ([...db.teams.values()].some(o => o.id !== t.id && lower(o.name) === lower(name))) throw dup('teams.uq_teams_name');
      t.name = name;
      t.updatedAt = now;
      return 1;
    },
    async deleteTeam(_x, id) {
      const teamId = Number(id);
      if (!db.teams.has(teamId)) return { deleted: false, members: 0 };
      const members = memberCount(teamId);
      db.teams.delete(teamId);
      for (const [k, m] of db.userTeams) if (m.teamId === teamId) db.userTeams.delete(k);
      return { deleted: true, members };
    },

    // ---- memberships ----
    async teamsOfUser(_x, userId) {
      return [...db.userTeams.values()].filter(m => m.userId === Number(userId))
        .map(m => ({ teamId: m.teamId, name: db.teams.get(m.teamId).name, optedOut: Boolean(m.optedOutAt) }))
        .sort((a, b) => byName({ name: a.name, id: a.teamId }, { name: b.name, id: b.teamId }));
    },
    async teamsOfUsers(_x, userIds) {
      const wanted = new Set(userIds.map(Number));
      return [...db.userTeams.values()].filter(m => wanted.has(m.userId))
        .map(m => ({ userId: m.userId, teamId: m.teamId, name: db.teams.get(m.teamId).name, optedOut: Boolean(m.optedOutAt) }))
        .sort((a, b) => byName({ name: a.name, id: a.teamId }, { name: b.name, id: b.teamId }));
    },
    async membersOfTeam(_x, teamId) {
      return [...db.userTeams.values()].filter(m => m.teamId === Number(teamId)).map(m => {
        const u = users().get(m.userId);
        return { userId: m.userId, name: u.name, phone: u.phone, state: u.state, accessExpiresAt: u.accessExpiresAt, optedOut: Boolean(m.optedOutAt) };
      }).sort((a, b) => (lower(a.name || '') < lower(b.name || '') ? -1 : lower(a.name || '') > lower(b.name || '') ? 1 : a.userId - b.userId));
    },
    async setUserTeams(_x, userId, teamIds, now) {
      const uid = Number(userId);
      const have = new Set([...db.userTeams.values()].filter(m => m.userId === uid).map(m => m.teamId));
      const want = new Set(teamIds.map(Number));
      const added = [...want].filter(id => !have.has(id)).sort((a, b) => a - b);
      const removed = [...have].filter(id => !want.has(id)).sort((a, b) => a - b);
      for (const teamId of added) {
        if (!db.teams.has(teamId) || !users().has(uid)) throw noParent();
        db.userTeams.set(ut(uid, teamId), { userId: uid, teamId, optedOutAt: null, createdAt: now });
      }
      for (const teamId of removed) db.userTeams.delete(ut(uid, teamId));
      return { added, removed };
    },
    async setOptOut(_x, userId, teamId, optedOut, now) {
      const m = db.userTeams.get(ut(Number(userId), Number(teamId)));
      if (!m || Boolean(m.optedOutAt) === Boolean(optedOut)) return 0;
      m.optedOutAt = optedOut ? now : null;
      return 1;
    },
    async deleteUserMemberships(_x, userId) {
      let n = 0;
      for (const [k, m] of db.userTeams) if (m.userId === Number(userId)) { db.userTeams.delete(k); n++; }
      return n;
    },

    // ---- sends ----
    async recipientRows(_x, teamIds) {
      const wanted = new Set(teamIds.map(Number));
      return [...db.userTeams.values()].filter(m => wanted.has(m.teamId) && users().has(m.userId))
        .sort((a, b) => a.userId - b.userId || a.teamId - b.teamId).map(m => {
          const u = users().get(m.userId);
          return { userId: m.userId, teamId: m.teamId, optedOut: Boolean(m.optedOutAt), phone: u.phone, state: u.state,
            accessExpiresAt: u.accessExpiresAt };
        });
    },
    async insertSend(_x, s) {
      const id = db.next.sends++;
      db.sends.set(id, { id, sentBy: s.sentBy, text: s.text, status: 'waiting', recipients: s.recipients, skippedAtStart: s.skippedAtStart,
        createdAt: s.createdAt, startedAt: null, endedAt: null, expiresAt: s.expiresAt });
      for (const t of s.teams) db.sendTeams.push({ sendId: id, teamId: t.id, teamName: t.name });
      for (const d of s.deliveries) {
        if (db.deliveries.has(dk(id, d.userId))) throw dup('team_deliveries.PRIMARY');
        db.deliveries.set(dk(id, d.userId), { sendId: id, userId: d.userId, teamNames: d.teamNames, status: d.status,
          reason: d.reason || null, updatedAt: s.createdAt });
      }
      return id;
    },
    async getSend(_x, id) { const s = sendRaw(id); return s ? sendOut(s) : null; },
    async listSends(_x, { page = 1, pageSize = PAGE_MAX } = {}) {
      const size = Number.isSafeInteger(pageSize) && pageSize > 0 && pageSize <= PAGE_MAX ? pageSize : PAGE_MAX;
      const p = Number.isSafeInteger(page) && page > 0 ? page : 1;
      const all = [...db.sends.values()].sort((a, b) => b.id - a.id);
      return { rows: all.slice((p - 1) * size, p * size).map(sendOut), total: all.length };
    },
    async chosenTeams(_x, sendId) {
      return db.sendTeams.filter(t => t.sendId === Number(sendId)).sort((a, b) => a.teamId - b.teamId)
        .map(t => ({ teamId: t.teamId, teamName: t.teamName }));
    },
    async getSendLimit() { return regStore._db().settings.teamSendsPerDay; },
    async countSendsSince(_x, since) { return [...db.sends.values()].filter(s => s.createdAt >= since).length; },
    async lockGuard() {},
    async setSendStatus(_x, id, to, from, now) {
      const s = sendRaw(id);
      if (!s || !from.includes(s.status)) return 0;
      s.status = to;
      if (to === 'running' && !s.startedAt) s.startedAt = now;
      if (ENDING.includes(to)) s.endedAt = now;
      return 1;
    },
    async oldestActiveSend(_x, except = []) {
      const skip = new Set(except.map(Number));
      return rawSend([...db.sends.values()].filter(s => (s.status === 'waiting' || s.status === 'running') && !skip.has(s.id))
        .sort((a, b) => a.id - b.id)[0]);
    },
    async expiredSends(_x, now) {
      return [...db.sends.values()].filter(s => (s.status === 'waiting' || s.status === 'running') && s.expiresAt <= now)
        .sort((a, b) => a.id - b.id).slice(0, 100).map(rawSend);
    },

    // ---- deliveries ----
    async claimNextDelivery(_x, sendId, now) {
      const d = deliveriesOf(Number(sendId)).filter(r => r.status === 'waiting').sort((a, b) => a.userId - b.userId)[0];
      if (!d) return null;
      d.status = 'sending';
      d.updatedAt = now;
      return { userId: d.userId, teamNames: d.teamNames };
    },
    async setDelivery(_x, sendId, userId, { to, reason = null, from = 'sending' }, now) {
      const d = db.deliveries.get(dk(Number(sendId), Number(userId)));
      if (!d || d.status !== from) return 0;
      d.status = to;
      d.reason = reason;
      d.updatedAt = now;
      return 1;
    },
    async sendingDeliveries() {
      return [...db.deliveries.values()].filter(d => d.status === 'sending').sort((a, b) => a.sendId - b.sendId || a.userId - b.userId)
        .map(d => ({ sendId: d.sendId, userId: d.userId }));
    },
    async waitingDeliveries(_x, sendId) {
      return deliveriesOf(Number(sendId)).filter(d => d.status === 'waiting').sort((a, b) => a.userId - b.userId).map(d => ({ userId: d.userId }));
    },
    async skipWaiting(_x, sendId, reason, now) {
      let n = 0;
      for (const d of deliveriesOf(Number(sendId))) if (d.status === 'waiting') { Object.assign(d, { status: 'skipped', reason, updatedAt: now }); n++; }
      return n;
    },
    async deliveryCounts(_x, sendId) { return countsOf(Number(sendId)); },
    async deliveriesOfSend(_x, sendId) {
      return deliveriesOf(Number(sendId)).map(d => {
        const u = users().get(d.userId);
        return { userId: d.userId, name: u ? u.name : null, phone: u ? u.phone : null, teamNames: d.teamNames, status: d.status, reason: d.reason };
      }).sort((a, b) => (lower(a.name || '') < lower(b.name || '') ? -1 : lower(a.name || '') > lower(b.name || '') ? 1 : a.userId - b.userId));
    },

    // ---- retention ----
    async purgeDeliveries(_x, cutoff) {
      let n = 0;
      for (const [k, d] of db.deliveries) {
        const s = sendRaw(d.sendId);
        if (s && s.endedAt && s.endedAt < cutoff) { db.deliveries.delete(k); n++; }
      }
      return n;
    },
    async purgeSends(_x, cutoff) {
      let n = 0;
      for (const [id, s] of db.sends) {
        if (!s.endedAt || !(s.endedAt < cutoff)) continue;
        db.sends.delete(id);
        db.sendTeams = db.sendTeams.filter(t => t.sendId !== id);
        for (const [k, d] of db.deliveries) if (d.sendId === id) db.deliveries.delete(k);
        n++;
      }
      return n;
    },
  };

  // Feature 003: the Users search by team reads this store's memberships.
  if (regStore && typeof regStore.linkTeams === 'function') {
    regStore.linkTeams(userId => [...db.userTeams.values()].filter(m => m.userId === Number(userId)).map(m => m.teamId),
      userId => store.deleteUserMemberships(null, userId));
  }
  return store;
}

module.exports = { createFakeTeamStore };
