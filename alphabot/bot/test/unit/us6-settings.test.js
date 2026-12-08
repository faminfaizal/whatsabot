'use strict';
// T049, US6 functional test (FR-022, FR-023, FR-025, FR-045a; research W14): choose the admin group and pick approvers
// from its members on the dashboard, change the group (approvers cleared), set the expiry period.
const test = require('node:test');
const assert = require('node:assert/strict');
const { waHarness } = require('../helpers/waHarness');
const { createApp, authMiddleware, registerWaRoutes, registerSettingsRoutes } = require('../../lib/http');
const { createSettingsService } = require('../../lib/settingsService');
const { createSessionStore } = require('../../lib/sessions');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const GROUP = '120363041234567890@g.us';
const G2 = '120363049999999999@g.us';
const AP = '60199998888';            // a member WhatsApp shows by number
const HIDDEN_LID = '201111111111111';  // a member shown by LID only, never seen writing
const LEARN_LID = '202222222222222';   // shown by LID; its number is learned from a message in the group
const LEARN_PHONE = '60177776666';
const A = '60111222333';
const HOUR = 3_600_000;

const formText = (name, staffId) => ['JOIN', `Name: ${name}`, `Staff ID: ${staffId}`, 'Department: NOC', 'Reason: Check OLT status'].join('\n');

async function setup(t) {
  const groups = {
    [GROUP]: { subject: 'NOC Admin', participants: [{ id: `${AP}@s.whatsapp.net` }, { id: `${HIDDEN_LID}@lid` }, { id: `${LEARN_LID}@lid` }] },
    [G2]: { subject: 'Other team', participants: [] },
  };
  const h = await waHarness(t, { group: '', groups });
  const settings = createSettingsService({ store: h.store, audit: h.env.audit, transaction: h.transaction, reader: null,
    now: h.clock.now, log: h.cap.log, wa: h.wa, members: h.flows.members, registrations: h.flows.registrations });
  const people = { owner: 'owner', siti: 'admin', carol: 'auditor' };
  const auth = { authenticate: async token => (people[token] ? { admin: { id: 1, username: token, role: people[token], status: 'active' } } : null) };
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: h.cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions: createSessionStore(), log: h.cap.log, audit: h.env.audit, transaction: h.transaction });
    registerWaRoutes(a, { wa: h.wa, settings, mw, log: h.cap.log });
    registerSettingsRoutes(a, { settings, mw, log: h.cap.log });
  });
  const server = await listen(app);
  t.after(() => close(server));
  const call = (who, method, path, body) =>
    request(server, { method, path, body, headers: { ...(method === 'GET' ? {} : GOOD), cookie: `ab_session=${who}` } });
  const inGroup = (jid, text, extra = {}) => h.deliverRaw(h.fb.textMessage({ from: GROUP, participant: jid, text, ts: h.clock.now(), ...extra }));
  const sentToGroup = () => h.fb.sent.filter(s => s.jid === GROUP).map(s => s.content.text);
  return { h, call, inGroup, sentToGroup };
}

const settingRows = h => h.events('setting_changed').map(r => [r.actor_id, r.target, r.result, r.detail]);

test('US6: pick the group and approvers, change the group, set the expiry period', async t => {
  const { h, call, inGroup, sentToGroup } = await setup(t);

  // A registration made before any group is chosen waits, unposted (FR-022).
  await h.dm(A, formText('Siti Aminah', 'S-1111'));
  assert.deepEqual(sentToGroup(), []);

  // Groups the bot is in; auditors can't list them.
  const groups = await call('siti', 'GET', '/api/wa/groups');
  assert.equal(groups.status, 200);
  assert.deepEqual(groups.json.groups, [{ jid: GROUP, subject: 'NOC Admin', size: 3 }, { jid: G2, subject: 'Other team', size: 0 }]);
  assert.equal((await call('carol', 'GET', '/api/wa/groups')).status, 403);

  // Choose the group: one setting_changed, and the waiting summary is posted at once.
  assert.equal((await call('siti', 'POST', '/api/settings/registration', { adminGroupJid: '120363000000000001@g.us' })).status, 409, 'not a group the bot is in');
  assert.equal((await call('siti', 'POST', '/api/settings/registration', { adminGroupJid: GROUP })).status, 200);
  assert.deepEqual(settingRows(h), [['siti', 'admin_group_jid', 'ok', { from: '', to: GROUP, approvers_cleared: 0 }]]);
  await h.drain();
  assert.match(sentToGroup()[0], /^New access request RG-0001\n/);

  // Members: by number, LID-only (hidden), and a LID whose number was learned from a message in the group.
  await inGroup(`${LEARN_LID}@lid`, 'hello team', { participantPn: `${LEARN_PHONE}@s.whatsapp.net`, pushName: 'Lina' });
  const members = (await call('siti', 'GET', `/api/wa/groups/${encodeURIComponent(GROUP)}/members`)).json.members;
  const by = Object.fromEntries(members.map(m => [m.number || m.name, m]));
  assert.equal(members.length, 3);
  assert.deepEqual([by['+60••••8888'].hidden, by['+60••••8888'].approver], [false, false]);
  assert.deepEqual([by['+60••••6666'].name, by['+60••••6666'].hidden], ['Lina', false]);
  const hidden = members.find(m => m.hidden);
  assert.equal(hidden.number, null);
  assert.ok(members.every(m => typeof m.key === 'string' && !m.key.includes(AP) && !m.key.includes(HIDDEN_LID)), 'keys are opaque');
  assert.ok(!JSON.stringify(members).includes(AP), 'numbers are masked in the member list');
  assert.equal((await call('carol', 'GET', `/api/wa/groups/${encodeURIComponent(GROUP)}/members`)).status, 403);

  // Pick two approvers: one by number, one known only by LID (allowed: the LID matches later).
  assert.equal((await call('siti', 'POST', '/api/settings/approvers', { key: by['+60••••8888'].key })).status, 201);
  assert.equal((await call('siti', 'POST', '/api/settings/approvers', { key: hidden.key })).status, 201);
  assert.equal((await call('siti', 'POST', '/api/settings/approvers', { key: 'no-such-key' })).status, 404);
  assert.equal(h.events('setting_changed').filter(r => r.target === 'approvers').length, 2);

  // Writers see full numbers; auditors see them masked (FR-045a).
  const full = (await call('siti', 'GET', '/api/settings/registration')).json;
  assert.deepEqual(full.adminGroup, { jid: GROUP, subject: 'NOC Admin' });
  assert.deepEqual(full.approvers.map(a => a.number).sort(), [`+${AP}`, null]);
  assert.deepEqual([full.expiryHours, typeof full.defaultRoleId], [72, 'number']);
  const masked = (await call('carol', 'GET', '/api/settings/registration')).json;
  assert.deepEqual(masked.approvers.map(a => a.number).sort(), ['+60••••8888', null]);

  // The picked approver's APPROVE now works in the group; the hidden one matches by LID.
  await inGroup(`${AP}@s.whatsapp.net`, 'APPROVE 1');
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0001')).status, 'approved');
  await h.dm('60122223333', formText('Hana Lim', 'S-2222'));
  await inGroup(`${HIDDEN_LID}@lid`, 'REJECT 2');
  assert.equal((await h.store.getRegistrationByRef(null, 'RG-0002')).status, 'rejected');

  // Removing an approver writes setting_changed (target approvers).
  const hiddenApprover = full.approvers.find(a => a.number === null);
  assert.equal((await call('siti', 'DELETE', `/api/settings/approvers/${hiddenApprover.id}`)).status, 200);
  assert.deepEqual(settingRows(h).at(-1), ['siti', 'approvers', 'ok', { from: `AP-${hiddenApprover.id}` }]);
  assert.equal((await call('siti', 'DELETE', `/api/settings/approvers/${hiddenApprover.id}`)).status, 404);

  // Expiry period: 23 and 721 refused, 48 saved and applied to new registrations only (FR-023).
  await h.dm('60133334444', formText('Ivy Ong', 'S-3333'));   // RG-0003, made with 72 h
  assert.equal((await call('siti', 'POST', '/api/settings/registration', { expiryHours: 23 })).status, 400);
  assert.equal((await call('siti', 'POST', '/api/settings/registration', { expiryHours: 721 })).status, 400);
  assert.equal((await call('siti', 'POST', '/api/settings/registration', { expiryHours: 48 })).status, 200);
  assert.deepEqual(settingRows(h).at(-1), ['siti', 'registration_expiry_hours', 'ok', { from: 72, to: 48 }]);
  await h.dm('60144445555', formText('Jay Tan', 'S-4444'));   // RG-0004, made with 48 h
  const r3 = await h.store.getRegistrationByRef(null, 'RG-0003');
  const r4 = await h.store.getRegistrationByRef(null, 'RG-0004');
  assert.equal(r3.expiresAt - r3.createdAt, 72 * HOUR);
  assert.equal(r4.expiresAt - r4.createdAt, 48 * HOUR);

  // Auditors can't change settings; the attempt is audited.
  assert.equal((await call('carol', 'POST', '/api/settings/registration', { expiryHours: 96 })).status, 403);
  assert.deepEqual(settingRows(h).at(-1), ['carol', 'registration_expiry_hours', 'denied', { why: 'not_allowed' }]);

  // Changing the group clears the approvers in the same change; the old approver can no longer decide.
  assert.equal((await call('siti', 'POST', '/api/settings/registration', { adminGroupJid: G2 })).status, 200);
  assert.deepEqual(settingRows(h).at(-1), ['siti', 'admin_group_jid', 'ok', { from: GROUP, to: G2, approvers_cleared: 1 }]);
  assert.deepEqual((await call('siti', 'GET', '/api/settings/registration')).json.approvers, []);

  // A member key from the old group can't be picked any more.
  const m2 = (await call('siti', 'GET', `/api/wa/groups/${encodeURIComponent(GROUP)}/members`)).json.members;
  assert.ok(m2.length === 3);
  assert.equal((await call('siti', 'POST', '/api/settings/approvers', { key: m2[0].key })).status, 409, 'not a member of the current group');

  assert.deepEqual(h.env.dropped, []);
  for (const s of [AP, LEARN_PHONE, HIDDEN_LID, 'Lina']) assert.ok(!h.cap.text().includes(s), `log contains ${s}`);
});
