'use strict';
// Functional test (feature 003 FR-021, changed 2026-12-09): the daily cap on team sends is a setting on the Settings tab,
// not a constant. Owners and admins change it (1 to 50), each change is audited, auditors can read it but not change it,
// and the send form obeys the new value at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const { teamsSetup } = require('../helpers/teamsApp');
const { createApp, authMiddleware, registerSettingsRoutes } = require('../../lib/http');
const { createSettingsService } = require('../../lib/settingsService');
const { createSessionStore } = require('../../lib/sessions');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const PEOPLE = { owner: 'owner', siti: 'admin', carol: 'auditor' };

async function setup(t) {
  const s = await teamsSetup(t);
  const { h } = s;
  const settings = createSettingsService({ store: h.store, audit: h.env.audit, transaction: h.transaction, reader: null,
    now: h.clock.now, log: h.cap.log, wa: h.wa, members: h.flows.members, registrations: h.flows.registrations });
  const auth = { authenticate: async token => (PEOPLE[token]
    ? { admin: { id: 1, username: token, role: PEOPLE[token], status: 'active' } } : null) };
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: h.cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions: createSessionStore(), log: h.cap.log, audit: h.env.audit, transaction: h.transaction });
    registerSettingsRoutes(a, { settings, mw, log: h.cap.log });
  });
  const server = await listen(app);
  t.after(() => close(server));
  const setting = (who, method, body) => request(server, { method, path: '/api/settings/registration', body,
    headers: { ...(method === 'GET' ? {} : GOOD), cookie: `ab_session=${who}` } });
  return { ...s, setting };
}

const settingRows = h => h.events('setting_changed').map(r => [r.actor_id, r.target, r.result, r.detail]);
const sendDenials = h => h.events('team_message_sent').filter(r => r.result === 'denied').map(r => r.detail.why);

test('the team send cap is read from the Settings tab: default 10, range 1 to 50, audited, effective at once', async t => {
  const { h, call, setting, addUser, addTeam, putTeams } = await setup(t);
  const team = await addTeam('NOC North');
  await putTeams(await addUser({ phone: '60111000001', name: 'Ali Bakar' }), [team]);
  const send = text => call('siti', 'POST', '/api/team-sends', { teamIds: [team], text });
  const limits = async () => (await call('siti', 'POST', '/api/team-sends/preview', { teamIds: [team], text: 'x' })).json.limits;

  // The default is 10, shown to everyone who can read settings and in the send preview.
  assert.equal((await setting('siti', 'GET')).json.teamSendsPerDay, 10);
  assert.equal((await setting('carol', 'GET')).json.teamSendsPerDay, 10);
  assert.deepEqual([(await limits()).sendsPerDay, (await limits()).sendsLeftToday], [10, 10]);

  // Out of range or not a whole number: refused, nothing changes, nothing audited as a change.
  for (const bad of [0, 51, -1, 1.5, '5', null]) {
    assert.equal((await setting('siti', 'POST', { teamSendsPerDay: bad })).status, 400, `refused: ${JSON.stringify(bad)}`);
  }
  assert.equal((await setting('siti', 'GET')).json.teamSendsPerDay, 10);
  assert.deepEqual(settingRows(h), []);

  // 2 a day: the third send is refused with the limit, audited without text, and the preview agrees.
  assert.equal((await setting('siti', 'POST', { teamSendsPerDay: 2 })).status, 200);
  assert.deepEqual(settingRows(h).at(-1), ['siti', 'team_sends_per_day', 'ok', { from: 10, to: 2 }]);
  assert.deepEqual([(await limits()).sendsPerDay, (await limits()).sendsLeftToday], [2, 2]);
  assert.equal((await send('One')).status, 201);
  assert.equal((await send('Two')).status, 201);
  const third = await send('Three');
  assert.deepEqual([third.status, third.json.error, third.json.limit], [429, 'Daily limit reached.', 2]);
  assert.deepEqual(sendDenials(h), ['daily_limit']);
  assert.equal(h.teamSends().length, 2);

  // Raised to 3: the next send goes through without a restart. Lowered below what was already sent: refused.
  assert.equal((await setting('owner', 'POST', { teamSendsPerDay: 3 })).status, 200);
  assert.equal((await send('Three')).status, 201);
  assert.equal((await send('Four')).status, 429);
  assert.equal((await setting('owner', 'POST', { teamSendsPerDay: 1 })).status, 200);
  assert.deepEqual([(await limits()).sendsPerDay, (await limits()).sendsLeftToday], [1, 0]);
  assert.equal((await send('Five')).status, 429);

  // Saving the same value again writes no record. An auditor can't change it, and the attempt is audited.
  const rows = settingRows(h).length;
  assert.equal((await setting('owner', 'POST', { teamSendsPerDay: 1 })).status, 200);
  assert.equal(settingRows(h).length, rows);
  assert.equal((await setting('carol', 'POST', { teamSendsPerDay: 50 })).status, 403);
  assert.deepEqual(settingRows(h).at(-1), ['carol', 'team_sends_per_day', 'denied', { why: 'not_allowed' }]);
  assert.equal((await setting('carol', 'GET')).json.teamSendsPerDay, 1);

  assert.ok(!JSON.stringify(h.env.records).includes('Three'), 'no message text in the audit');
  assert.deepEqual(h.env.dropped, []);
});
