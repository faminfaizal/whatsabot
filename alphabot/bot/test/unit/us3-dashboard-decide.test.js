'use strict';
// T037, US3 functional test (FR-026, FR-027, FR-042a, FR-045a, FR-047, FR-049, FR-050, SC-005): owners and admins
// decide registrations on the dashboard with any enabled role; a group decision and a dashboard decision at the same
// moment give exactly one result; auditors can't open the list or decide; foreign-origin writes change nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { waHarness } = require('../helpers/waHarness');
const { createApp, authMiddleware, registerRegistrationRoutes, registerRoleRoutes } = require('../../lib/http');
const { createSessionStore } = require('../../lib/sessions');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const AP = '60199998888';
const [A, B, C] = ['60111222333', '60144445555', '60155556666'];

const formText = (name, staffId) => ['JOIN', `Name: ${name}`, `Staff ID: ${staffId}`, 'Department: NOC', 'Reason: Check OLT status'].join('\n');

async function setup(t) {
  const h = await waHarness(t, { approvers: [{ phone: AP, displayName: 'Ali' }] });
  const people = { owner: 'owner', siti: 'admin', carol: 'auditor' };
  const auth = { authenticate: async token => (people[token] ? { admin: { id: 1, username: token, role: people[token], status: 'active' } } : null) };
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: h.cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions: createSessionStore(), log: h.cap.log, audit: h.env.audit, transaction: h.transaction });
    registerRegistrationRoutes(a, { registrations: h.flows.registrations, store: h.store, reader: null, mw, log: h.cap.log });
    registerRoleRoutes(a, { store: h.store, reader: null, mw, log: h.cap.log });
  });
  const server = await listen(app);
  t.after(() => close(server));
  const call = (who, method, path, body, headers = GOOD) =>
    request(server, { method, path, body, headers: { ...(method === 'GET' ? {} : headers), cookie: `ab_session=${who}` } });
  return { h, call };
}

const recs = (h, target) => h.env.records.filter(r => r.target === target).map(r => [r.event, r.actor_id, r.result, r.detail]);

test('US3: list, decide with any enabled role, first decision wins, auditors refused', async t => {
  const { h, call } = await setup(t);
  await h.dm(A, formText('Siti Aminah', 'S-1111'));
  await h.dm(B, formText('Badrul Hisham', 'S-7777'));
  await h.dm(C, formText('Chong Wei', 'S-7777'));   // same staff ID as B (FR-050)
  const noc = await h.store.insertRole(null, { name: 'NOC', enabled: true, groupGrantable: false }, h.date());
  const old = await h.store.insertRole(null, { name: 'OLD', enabled: false, groupGrantable: true }, h.date());
  h.env.records.length = 0;

  // The pending list, oldest first, with the full number and the expiry (contracts/admin-api.md "Registrations").
  const list = await call('siti', 'GET', '/api/registrations?status=pending');
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.items.map(i => [i.ref, i.number, i.name, i.duplicateStaffId]), [
    ['RG-0001', `+${A}`, 'Siti Aminah', false],
    ['RG-0002', `+${B}`, 'Badrul Hisham', true],
    ['RG-0003', `+${C}`, 'Chong Wei', true],
  ]);
  const first = list.json.items[0];
  assert.equal(first.status, 'pending');
  assert.equal(first.expiresAt, new Date(new Date(first.createdAt).getTime() + 72 * 3600_000).toISOString());
  assert.equal(first.notified, null);
  assert.deepEqual([list.json.page, list.json.more], [1, false]);

  // Roles for the picker: any signed-in admin may read them.
  const roles = await call('carol', 'GET', '/api/roles');
  assert.equal(roles.status, 200);
  assert.deepEqual(roles.json.items.map(r => [r.name, r.enabled, r.groupGrantable, r.isDefault]),
    [['NOC', true, false, false], ['OLD', false, true, false], ['STAFF', true, true, true]]);

  // Auditors: 403 on the list and on both actions; the refused actions are audited (FR-045a, FR-042a).
  assert.equal((await call('carol', 'GET', '/api/registrations?status=pending')).status, 403);
  assert.equal((await call('carol', 'POST', '/api/registrations/RG-0001/approve', { roleId: noc })).status, 403);
  assert.equal((await call('carol', 'POST', '/api/registrations/RG-0001/reject', { reason: '' })).status, 403);
  assert.deepEqual(recs(h, 'RG-0001'), [
    ['user_approved', 'carol', 'denied', { why: 'not_allowed' }],
    ['user_rejected', 'carol', 'denied', { why: 'not_allowed' }],
  ]);
  h.env.records.length = 0;

  // The dashboard may give an enabled role the group can't (FR-026); a disabled one is refused and audited.
  assert.equal((await call('siti', 'POST', '/api/registrations/RG-0001/approve', { roleId: 'NOC' })).status, 400, 'not an id');
  const refused = await call('siti', 'POST', '/api/registrations/RG-0001/approve', { roleId: old });
  assert.equal(refused.status, 400);
  assert.equal(refused.json.error, 'Role not available.');
  const ok = await call('siti', 'POST', '/api/registrations/RG-0001/approve', { roleId: noc });
  assert.equal(ok.status, 200);
  const user = await h.store.getUserByPhone(null, A);
  assert.deepEqual(ok.json, { status: 'approved', userId: user.id });
  assert.equal(user.roleName, 'NOC');
  assert.deepEqual(recs(h, 'RG-0001'), [
    ['user_approved', 'siti', 'denied', { via: 'dashboard', why: 'role_refused' }],
    ['user_approved', 'siti', 'ok', { via: 'dashboard', role: 'NOC', user: `U-${user.id}` }],
  ]);
  await h.drain();
  assert.ok(h.toGroup().includes('✅ RG-0001 approved (NOC).'), 'the decision is confirmed in the group (FR-030)');

  // Deciding again: 409 with the stored outcome, audited as denied.
  const again = await call('owner', 'POST', '/api/registrations/RG-0001/reject', { reason: '' });
  assert.equal(again.status, 409);
  assert.equal(again.json.error, 'Already decided.');
  assert.equal(again.json.status, 'approved');
  assert.match(again.json.ref, /^A-/);

  // A group APPROVE and a dashboard REJECT at the same moment: one decision, one ok and one denied (SC-005).
  h.env.records.length = 0;
  const groupBefore = h.toGroup().length;
  const [, dash] = await Promise.all([
    h.group(AP, 'APPROVE 2'),
    call('siti', 'POST', '/api/registrations/RG-0002/reject', { reason: 'duplicate staff ID' }),
  ]);
  await h.drain();
  const r2 = recs(h, 'RG-0002');
  assert.equal(r2.filter(r => r[2] === 'ok').length, 1, JSON.stringify(r2));
  assert.equal(r2.filter(r => r[2] === 'denied').length, 1, JSON.stringify(r2));
  const status2 = (await h.store.getRegistrationByRef(null, 'RG-0002')).status;
  if (dash.status === 200) {
    assert.equal(status2, 'rejected');
    assert.ok(h.toGroup().slice(groupBefore).includes('RG-0002 was already rejected.'));
  } else {
    assert.equal(dash.status, 409);
    assert.equal(status2, 'approved');
  }

  // A write with a foreign Origin: 403 with an A- ref, nothing changed (FR-047, FR-049).
  h.env.records.length = 0;
  const foreign = await call('siti', 'POST', '/api/registrations/RG-0003/reject', { reason: 'x' },
    { 'x-requested-with': 'alphabot', origin: 'http://evil.example' });
  assert.equal(foreign.status, 403);
  assert.match(foreign.json.ref, /^A-[0-9A-HJKMNP-TV-Z]{6}$/);
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0003')).status, 'pending');
  assert.deepEqual(h.env.records, []);

  // Unknown or malformed refs; a reason over 300 characters.
  assert.equal((await call('siti', 'POST', '/api/registrations/RG-0099/reject', {})).status, 404);
  assert.equal((await call('siti', 'POST', '/api/registrations/nonsense/reject', {})).status, 404);
  assert.equal((await call('siti', 'POST', '/api/registrations/RG-0003/reject', { reason: 'r'.repeat(301) })).status, 400);

  // Other status filters; a bad one is refused.
  const approved = await call('siti', 'GET', '/api/registrations?status=approved');
  assert.ok(approved.json.items.some(i => i.ref === 'RG-0001' && i.role === 'NOC' && i.decidedBy === 'siti' && i.decidedVia === 'dashboard'));
  assert.equal((await call('siti', 'GET', '/api/registrations?status=everything')).status, 400);
  assert.deepEqual(h.env.dropped, []);
});
