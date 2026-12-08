'use strict';
// T040, US4 functional test (FR-009, FR-021, FR-031 to FR-037, SC-010): user states, expiry, idle, LANG and the role
// rules, through HTTP and the WhatsApp router with the fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { waHarness } = require('../helpers/waHarness');
const { createApp, authMiddleware, registerUserRoutes, registerRoleRoutes } = require('../../lib/http');
const { createRoleService } = require('../../lib/roleService');
const { createSessionStore } = require('../../lib/sessions');
const { listen, request, close } = require('../helpers/http');
const messages = require('../../lib/wa/messages');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const AP = '60199998888';
const A = '60111222333';
const B = '60144445555';
const A_LID = '209876543210987';
const DAY = 24 * 60 * 60_000;
const STRANGER = messages.staff('stranger', 'en');

const formText = (name, staffId) => ['JOIN', `Name: ${name}`, `Staff ID: ${staffId}`, 'Department: NOC', 'Reason: Check OLT status'].join('\n');

async function setup(t) {
  const h = await waHarness(t, { approvers: [{ phone: AP, displayName: 'Ali' }] });
  const roles = createRoleService({ store: h.store, audit: h.env.audit, transaction: h.transaction, reader: null, now: h.clock.now, log: h.cap.log });
  const people = { owner: 'owner', siti: 'admin', carol: 'auditor' };
  const auth = { authenticate: async token => (people[token] ? { admin: { id: 1, username: token, role: people[token], status: 'active' } } : null) };
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: h.cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions: createSessionStore(), log: h.cap.log, audit: h.env.audit, transaction: h.transaction });
    registerUserRoutes(a, { users: h.flows.users, mw, log: h.cap.log, now: h.clock.now });
    registerRoleRoutes(a, { store: h.store, reader: null, roles, mw, log: h.cap.log });
  });
  const server = await listen(app);
  t.after(() => close(server));
  const call = (who, method, path, body) =>
    request(server, { method, path, body, headers: { ...(method === 'GET' ? {} : GOOD), cookie: `ab_session=${who}` } });
  return { h, call };
}

const last = (h, event) => h.events(event).map(r => [r.actor_type, r.actor_id, r.target, r.result, r.detail ?? null]).at(-1);
const user = async (h, phone) => h.store.getUserByPhone(null, phone);

test('US4: user states, expiry, idle, LANG and role rules', async t => {
  const { h, call } = await setup(t);
  await h.dm(A, formText('Siti Aminah', 'S-1111'));
  await h.dm(B, formText('Badrul Hisham', 'S-2222'));
  await h.group(AP, 'APPROVE 1');
  await h.group(AP, 'APPROVE 2');
  const u = await user(h, A);
  const v = await user(h, B);
  const sentA = () => h.to(A).slice(2);   // after the pending reply and the welcome

  // An active user: one fixed reply per 24 h (FR-034); the LID WhatsApp gives with the number is saved (FR-009).
  await h.dm(`${A_LID}@lid`, 'hello', { senderPn: `${A}@s.whatsapp.net` });
  await h.dm(A, 'what can you do?');
  assert.equal(h.fb.sent.filter(s => s.jid === `${A_LID}@lid`).map(s => s.content.text)[0],
    messages.staff('userNotice', 'en', { name: 'Siti Aminah', role: 'STAFF' }));
  assert.deepEqual(sentA(), [], 'the second message in 24 h gets no reply');
  assert.equal((await user(h, A)).lid, A_LID);

  // LANG BM: changes the language and writes user_lang_changed; LANG BM again is only counted (FR-034).
  await h.dm(A, 'lang bm');
  assert.deepEqual(sentA(), [messages.staff('langSet', 'ms')]);
  assert.deepEqual(last(h, 'user_lang_changed'), ['user', `U-${u.id}`, `U-${u.id}`, 'ok', { from: 'en', to: 'ms' }]);
  await h.dm(A, 'LANG BM');
  assert.equal(h.events('user_lang_changed').length, 1);
  assert.equal(sentA().length, 1);
  assert.equal(h.flows.counter.peek().lang_same, 1);

  // Suspend: the next message gets the stranger reply, and JOIN never the template (FR-021, FR-033).
  assert.equal((await call('siti', 'POST', `/api/users/${u.id}/suspend`)).status, 200);
  assert.deepEqual(last(h, 'user_suspended'), ['admin', 'siti', `U-${u.id}`, 'ok', null]);
  assert.equal((await call('siti', 'POST', `/api/users/${u.id}/suspend`)).status, 409, 'already suspended');
  await h.dm(A, 'hello?');
  await h.dm(A, 'JOIN');
  assert.deepEqual(sentA().slice(1), [STRANGER]);
  assert.ok(!h.to(A).includes(messages.staff('template', 'en')));

  // Reactivate: access again, replies in the user's language once the 24 h notice window has passed.
  assert.equal((await call('siti', 'POST', `/api/users/${u.id}/reactivate`)).status, 200);
  assert.deepEqual(last(h, 'user_reactivated'), ['admin', 'siti', `U-${u.id}`, 'ok', null]);
  h.clock.advance(DAY + 60_000);
  await h.dm(A, 'hi again');
  assert.equal(sentA().at(-1), messages.staff('userNotice', 'ms', { name: 'Siti Aminah', role: 'STAFF' }));

  // Revoke: JOIN gives the template again (FR-021).
  assert.equal((await call('siti', 'POST', `/api/users/${u.id}/revoke`)).status, 200);
  assert.deepEqual(last(h, 'user_revoked'), ['admin', 'siti', `U-${u.id}`, 'ok', null]);
  assert.ok((await user(h, A)).revokedAt);
  await h.dm(A, 'JOIN');
  assert.equal(sentA().at(-1), messages.staff('template', 'en'));

  // An expiry 1 minute in the past: no access on the next message; the list says expired (SC-010).
  const past = new Date(h.clock.now() - 60_000).toISOString();
  assert.equal((await call('siti', 'POST', `/api/users/${v.id}/expiry`, { expiresAt: past })).status, 200);
  assert.deepEqual(last(h, 'user_expiry_changed'), ['admin', 'siti', `U-${v.id}`, 'ok', { from: 'none', to: past }]);
  await h.dm(B, 'status please');
  assert.equal(h.to(B).at(-1), STRANGER);
  assert.equal((await call('siti', 'POST', `/api/users/${v.id}/expiry`, { expiresAt: 'tomorrow' })).status, 400);
  let list = await call('siti', 'GET', '/api/users');
  assert.equal(list.status, 200);
  const rowB = list.json.items.find(i => i.id === v.id);
  assert.deepEqual([rowB.expired, rowB.state, rowB.number, rowB.role, rowB.roleEnabled], [true, 'active', `+${B}`, 'STAFF', true]);
  assert.deepEqual(list.json.items.find(i => i.id === u.id).state, 'revoked');
  assert.deepEqual((await call('siti', 'GET', '/api/users?q=badrul')).json.items.map(i => i.id), [v.id]);
  assert.deepEqual((await call('siti', 'GET', '/api/users?state=revoked')).json.items.map(i => i.id), [u.id]);
  assert.equal((await call('siti', 'GET', '/api/users?state=nonsense')).status, 400);

  // Idle: not seen for more than 90 days (FR-035). Last seen is flushed within a minute (W18).
  assert.equal((await call('siti', 'POST', `/api/users/${v.id}/expiry`, { expiresAt: null })).status, 200);
  h.clock.advance(91 * DAY);
  await h.dm(B, 'still here');
  await h.drain(70_000);
  list = await call('siti', 'GET', '/api/users');
  assert.equal(list.json.items.find(i => i.id === v.id).idle, false, 'seen just now');
  assert.equal(list.json.items.find(i => i.id === u.id).idle, true, 'not seen for 91 days');

  // Roles: a new role starts not group-grantable; a role in use can't be deleted; the default can't be disabled (FR-036, FR-037).
  const created = await call('siti', 'POST', '/api/roles', { name: 'noc', description: 'Network operations' });
  assert.equal(created.status, 201);
  const nocId = created.json.id;
  assert.equal((await call('siti', 'POST', '/api/roles', { name: 'NOC' })).status, 409, 'unique ignoring case');
  assert.equal((await call('siti', 'POST', '/api/roles', { name: 'no spaces' })).status, 400);
  const roles = (await call('siti', 'GET', '/api/roles')).json.items;
  const noc = roles.find(r => r.id === nocId);
  assert.deepEqual([noc.name, noc.groupGrantable, noc.enabled], ['NOC', false, true]);
  assert.deepEqual(last(h, 'role_changed'), ['admin', 'siti', `R-${nocId}`, 'ok', { change: 'created', to: 'NOC' }]);

  assert.equal((await call('siti', 'POST', `/api/users/${v.id}/role`, { roleId: nocId })).status, 200);
  assert.deepEqual(last(h, 'role_changed'), ['admin', 'siti', `U-${v.id}`, 'ok', { change: 'user_role', from: 'STAFF', to: 'NOC' }]);
  const del = await call('siti', 'DELETE', `/api/roles/${nocId}`);
  assert.equal(del.status, 409);
  assert.deepEqual([del.json.error, del.json.users], ['Role is in use.', 1]);
  const staff = roles.find(r => r.isDefault);
  assert.equal((await call('siti', 'POST', `/api/roles/${staff.id}`, { enabled: false })).status, 409, 'the default role');
  assert.equal((await call('siti', 'DELETE', `/api/roles/${staff.id}`)).status, 409);

  // Renaming and marking group-grantable write one role_changed each.
  const before = h.events('role_changed').length;
  assert.equal((await call('siti', 'POST', `/api/roles/${nocId}`, { name: 'NOC-OPS', groupGrantable: true })).status, 200);
  assert.deepEqual(h.events('role_changed').slice(before).map(r => r.detail),
    [{ change: 'renamed', from: 'NOC', to: 'NOC-OPS' }, { change: 'grantable', to: 'on' }]);

  // A disabled role is flagged on its users (FR-050); then it may become the default only when enabled.
  assert.equal((await call('siti', 'POST', `/api/roles/${nocId}`, { enabled: false })).status, 200);
  assert.equal((await call('siti', 'GET', '/api/users')).json.items.find(i => i.id === v.id).roleEnabled, false);
  assert.equal((await call('siti', 'POST', `/api/roles/${nocId}/default`)).status, 409);
  assert.equal((await call('siti', 'POST', `/api/users/${u.id}/role`, { roleId: nocId })).status, 400, 'a disabled role can\'t be given');

  // Auditors: no users list, no user or role changes (audited as denied), but they may read roles (FR-045a).
  assert.equal((await call('carol', 'GET', '/api/users')).status, 403);
  assert.equal((await call('carol', 'POST', `/api/users/${v.id}/suspend`)).status, 403);
  assert.equal((await call('carol', 'POST', '/api/roles', { name: 'HACK' })).status, 403);
  assert.equal((await call('carol', 'GET', '/api/roles')).status, 200);
  assert.deepEqual(last(h, 'user_suspended'), ['admin', 'carol', `U-${v.id}`, 'denied', { why: 'not_allowed' }]);
  assert.deepEqual(last(h, 'role_changed'), ['admin', 'carol', null, 'denied', { why: 'not_allowed' }]);

  // Nothing personal in the logs; no detail key dropped.
  for (const s of [A, B, 'Siti Aminah', 'Badrul']) assert.ok(!h.cap.text().includes(s), `log contains ${s}`);
  assert.deepEqual(h.env.dropped, []);
});
