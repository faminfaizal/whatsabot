'use strict';
// Teams and memberships (feature 003 US1, US2, US4; FR-001 to FR-009, FR-024; research T1, T6, T7). Every admin change
// commits with its audit record. Targets are ids (T-<id>, U-<id>); no team name, number or staff ID goes in a record.
//
//   create(actor, name) / rename(actor, id, name) / remove(actor, id)    team_changed (change created | renamed | deleted)
//   setUserTeams(actor, userId, teamIds)     the user's complete set; user_teams_changed only when something changed
//   setOptOut(user, teamName, stop, ref)     STOP / START <team> from WhatsApp; team_opt_changed only on a change
//   list() / members(id) / teamsOfUsers(ids) / teamsOfUser(user)     reads
//
// actor: { username, ref }. Results: { ok: true, ... } or { ok: false, code: 'invalid' | 'not_found' | 'taken' | 'unavailable' }.

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} -]{0,39}$/u;
const MAX_TEAMS_PER_USER = 50;
const fail = (code, extra = {}) => ({ ok: false, code, ...extra });
const errCode = err => (err && (err.code || err.name)) || 'unknown';

// Trimmed, inner runs of spaces collapsed (data-model.md teams.name). null when it isn't a valid name (2 to 40 characters).
function cleanName(name) {
  if (typeof name !== 'string') return null;
  const clean = name.trim().replace(/\s+/g, ' ');
  return clean.length >= 2 && clean.length <= 40 && NAME_RE.test(clean) ? clean : null;
}

// How a team name typed by a user is compared with the stored one: ignoring case and runs of spaces.
const matchKey = name => String(name).trim().replace(/\s+/g, ' ').toLowerCase();

const idList = ids => ids.map(id => `T-${id}`).join(',');

function createTeamService({ store, userStore, audit, transaction, reader, now = Date.now, log }) {
  const date = () => new Date(now());
  const record = (tx, actor, event, target, detail = null) => audit.append(tx, { request_id: actor.ref, actor_type: 'admin',
    actor_id: actor.username, event, target, result: 'ok', detail });

  async function run(actor, what, fn) {
    try {
      return await transaction(tx => fn(tx));
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') return fail('taken');
      if (err && err.code === 'ER_NO_REFERENCED_ROW_2') return fail('invalid');
      log.error(`${what} failed (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
  }

  async function create(actor, name) {
    const clean = cleanName(name);
    if (!clean) return fail('invalid');
    return run(actor, 'team change', async tx => {
      const id = await store.insertTeam(tx, clean, date());
      await record(tx, actor, 'team_changed', `T-${id}`, { change: 'created' });
      return { ok: true, id };
    });
  }

  async function rename(actor, id, name) {
    const clean = cleanName(name);
    if (!clean) return fail('invalid');
    return run(actor, 'team change', async tx => {
      const team = await store.getTeam(tx, id, { forUpdate: true });
      if (!team) return fail('not_found');
      if (team.name === clean) return { ok: true };
      await store.renameTeam(tx, id, clean, date());
      await record(tx, actor, 'team_changed', `T-${id}`, { change: 'renamed' });
      return { ok: true };
    });
  }

  // Memberships go with the team (FR-002); the users stay untouched.
  async function remove(actor, id) {
    return run(actor, 'team change', async tx => {
      const out = await store.deleteTeam(tx, id);
      if (!out.deleted) return fail('not_found');
      await record(tx, actor, 'team_changed', `T-${id}`, { change: 'deleted', members: out.members });
      return { ok: true, membersRemoved: out.members };
    });
  }

  // teamIds: 0 to 50 distinct positive integers. Every team must exist; the user may be in any state except purged (FR-007).
  async function setUserTeams(actor, userId, teamIds) {
    if (!Array.isArray(teamIds) || teamIds.length > MAX_TEAMS_PER_USER
      || !teamIds.every(t => Number.isSafeInteger(t) && t > 0)) return fail('invalid');
    const wanted = [...new Set(teamIds)];
    return run(actor, 'membership change', async tx => {
      const user = await userStore.getUserById(tx, userId, { forUpdate: true });
      if (!user || user.purgedAt) return fail('not_found');
      if (wanted.length && (await store.getTeamsByIds(tx, wanted)).length !== wanted.length) return fail('invalid');
      const { added, removed } = await store.setUserTeams(tx, userId, wanted, date());
      if (added.length || removed.length) {
        const detail = {};
        if (added.length) detail.added = idList(added);
        if (removed.length) detail.removed = idList(removed);
        await record(tx, actor, 'user_teams_changed', `U-${userId}`, detail);
      }
      return { ok: true, added, removed };
    });
  }

  // STOP / START <team> (FR-024, research T6): matches the user's own teams only. → { ok: true, result: 'changed' | 'same' |
  // 'unknown' | 'none', team? } or { ok: false, code: 'unavailable' }
  async function setOptOut(user, teamName, stop, ref) {
    try {
      const mine = await store.teamsOfUser(reader, user.id);
      if (!mine.length) return { ok: true, result: 'none' };
      const wanted = matchKey(teamName);
      const team = mine.find(t => matchKey(t.name) === wanted);
      if (!team) return { ok: true, result: 'unknown' };
      if (team.optedOut === stop) return { ok: true, result: 'same', team: team.name };
      return await transaction(async tx => {
        if (!await store.setOptOut(tx, user.id, team.teamId, stop, date())) return { ok: true, result: 'same', team: team.name };
        await audit.append(tx, { request_id: ref, actor_type: 'user', actor_id: `U-${user.id}`, event: 'team_opt_changed',
          target: `T-${team.teamId}`, result: 'ok', detail: { change: stop ? 'stop' : 'start' } });
        return { ok: true, result: 'changed', team: team.name };
      });
    } catch (err) {
      log.error(`team opt-out failed (${errCode(err)})`, ref);
      return fail('unavailable');
    }
  }

  return {
    create, rename, remove, setUserTeams, setOptOut,
    list: () => store.listTeams(reader),
    // → the team's members, or null when there is no such team
    async members(id) {
      if (!await store.getTeam(reader, id)) return null;
      return store.membersOfTeam(reader, id);
    },
    // → Map userId → [{ id, name, optedOut }]
    async teamsOfUsers(userIds) {
      const out = new Map();
      for (const r of await store.teamsOfUsers(reader, userIds)) {
        if (!out.has(r.userId)) out.set(r.userId, []);
        out.get(r.userId).push({ id: r.teamId, name: r.name, optedOut: r.optedOut });
      }
      return out;
    },
    teamsOfUser: user => store.teamsOfUser(reader, user.id),
  };
}

module.exports = { createTeamService, cleanName, matchKey, MAX_TEAMS_PER_USER };
