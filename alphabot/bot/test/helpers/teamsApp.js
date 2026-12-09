'use strict';
// The feature 003 functional tests' setup: the WhatsApp harness (with the in-memory team store) plus the admin HTTP app
// with the user, team and team-send routes, three signed-in people (owner, admin siti, auditor carol) and a helper to add
// users straight into the fake store.
//
//   const { h, call, addUser } = await teamsSetup(t);
//   const id = await addUser({ phone: '60111222333', name: 'Siti Aminah' });
//   const res = await call('siti', 'POST', '/api/teams', { name: 'NOC North' });

const { waHarness } = require('./waHarness');
const { createApp, authMiddleware, registerUserRoutes, registerTeamRoutes, registerTeamSendRoutes } = require('../../lib/http');
const { createSessionStore } = require('../../lib/sessions');
const { listen, request, close } = require('./http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const PEOPLE = { owner: 'owner', siti: 'admin', carol: 'auditor' };

async function teamsSetup(t, harnessOptions = {}) {
  const h = await waHarness(t, harnessOptions);
  const auth = { authenticate: async token => (PEOPLE[token]
    ? { admin: { id: 1, username: token, role: PEOPLE[token], status: 'active' } } : null) };
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: h.cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions: createSessionStore(), log: h.cap.log, audit: h.env.audit, transaction: h.transaction });
    registerUserRoutes(a, { users: h.flows.users, teams: h.flows.teams, mw, log: h.cap.log, now: h.clock.now });
    registerTeamRoutes(a, { teams: h.flows.teams, mw, log: h.cap.log });
    registerTeamSendRoutes(a, { sends: h.flows.teamSends, mw, log: h.cap.log });
  });
  const server = await listen(app);
  t.after(() => close(server));

  const call = (who, method, path, body) => request(server, { method, path, body,
    headers: { ...(method === 'GET' ? {} : GOOD), ...(who ? { cookie: `ab_session=${who}` } : {}) } });

  // A user in the fake store, in any state. role 1 is STAFF.
  async function addUser({ phone, name, lid = null, staffId = `S-${phone.slice(-4)}`, state = 'active', expiresAt = null }) {
    const reg = { id: null, phone, lid, name, staffId, department: 'NOC', lang: 'en' };
    const { id } = await h.store.insertOrRefreshUser(null, reg, 1, h.date());
    if (state !== 'active') await h.store.setUserState(null, id, state, h.date());
    if (expiresAt) await h.store.setUserExpiry(null, id, expiresAt, h.date());
    return id;
  }
  const addTeam = async name => (await call('siti', 'POST', '/api/teams', { name })).json.id;
  const putTeams = (userId, teamIds) => call('siti', 'PUT', `/api/users/${userId}/teams`, { teamIds });

  return { h, call, addUser, addTeam, putTeams };
}

// An audit record as [actor_type, actor_id, target, result, detail].
const rec = r => [r.actor_type, r.actor_id, r.target || null, r.result, r.detail ?? null];

module.exports = { teamsSetup, rec, ORIGIN, GOOD };
