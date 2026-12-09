'use strict';
// T049: what goes into audit records (FR-024). The US1 flows run over HTTP with planted values; no record holds a
// password, code, secret or token, and every detail key is one the events table in data-model.md allows.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp, authMiddleware, registerAuthRoutes } = require('../../lib/http');
const { createAuthService } = require('../../lib/authService');
const { createSessionStore, hashToken } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { EVENTS } = require('../../lib/audit');
const totp = require('../../lib/totp');
const { fakeClock } = require('../helpers/clock');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const NEW_PW = 'Owners-Own-Pass-0002';

function cookieValue(r, name) {
  const line = (r.headers['set-cookie'] || []).find(c => c.startsWith(`${name}=`));
  return line ? line.split(';')[0].slice(name.length + 1) : null;
}

// Runs bootstrap, failures, first sign-in, enrolment, a code sign-in and a password change. Returns everything a
// record must not contain.
async function driveUs1() {
  const clock = fakeClock();
  const env = createFakeEnv();
  const sessions = createSessionStore({ now: clock.now });
  const cap = captureLog();
  const auth = createAuthService({ store: env.store, audit: env.audit, transaction: env.transaction, sessions,
    secretBox: createSecretBox('s'.repeat(40)), log: cap.log, now: clock.now });
  await auth.bootstrapIfEmpty({ BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: PLANTED.password }, 'A-BOOT01');
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir: __dirname }, a => {
    registerAuthRoutes(a, { auth, mw: authMiddleware({ auth, sessions, log: cap.log }) });
  });
  const server = await listen(app);
  const post = (path, body, cookie) => request(server, { method: 'POST', path, body,
    headers: cookie ? { ...GOOD, cookie } : GOOD });
  const secrets = [];
  try {
    // Failures first: wrong password, unknown user, a planted code.
    await post('/api/auth/login', { username: 'owner', password: PLANTED.oneTimePassword, code: PLANTED.totpCode });
    await post('/api/auth/login', { username: PLANTED.phone, password: PLANTED.password });

    const l = await post('/api/auth/login', { username: 'owner', password: PLANTED.password });
    const pending = cookieValue(l, 'ab_pending');
    await post('/api/auth/first-password', { newPassword: PLANTED.password }, `ab_pending=${pending}`);   // same: refused
    await post('/api/auth/first-password', { newPassword: NEW_PW }, `ab_pending=${pending}`);
    const start = await request(server, { path: '/api/auth/enrol', headers: { cookie: `ab_pending=${pending}` } });
    const secret = totp.base32Decode(start.json.manualKey.replace(/ /g, ''));
    const enrolCode = totp.codeAt(secret, totp.stepAt(clock.now()));
    const done = await post('/api/auth/enrol', { code: enrolCode }, `ab_pending=${pending}`);
    const session1 = cookieValue(done, 'ab_session');

    clock.advance(60_000);
    const code2 = totp.codeAt(secret, totp.stepAt(clock.now()));
    const again = await post('/api/auth/login', { username: 'owner', password: NEW_PW, code: code2 });
    const session2 = cookieValue(again, 'ab_session');
    await post('/api/auth/login', { username: 'owner', password: NEW_PW, code: code2 });   // reused
    await post('/api/me/password', { currentPassword: NEW_PW, newPassword: PLANTED.oneTimePassword }, `ab_session=${session2}`);

    secrets.push(NEW_PW, enrolCode, code2, start.json.manualKey, start.json.manualKey.replace(/ /g, ''),
      totp.base32Encode(secret), secret.toString('hex'), pending, session1, session2,
      hashToken(pending), hashToken(session1), hashToken(session2));
  } finally { await close(server); }
  return { env, secrets };
}

test('FR-024: no audit record holds a planted value, a code, the TOTP secret, a token or a token hash', async () => {
  const { env, secrets } = await driveUs1();
  assert.deepEqual(env.events(), ['owner_bootstrapped', 'admin_login_failed', 'admin_login_failed', 'password_changed',
    '2fa_enrolled', 'admin_login', 'admin_login', 'admin_login_failed', 'password_changed']);
  const text = JSON.stringify(env.records);
  assert.deepEqual(findLeaks(text), []);
  for (const s of secrets) assert.ok(!text.includes(s), `a record contains a secret (${s.length} chars)`);
});

test('FR-024: every detail key is in the events table, and the policy dropped nothing', async () => {
  const { env } = await driveUs1();
  assert.deepEqual(env.dropped, []);
  for (const rec of env.records) {
    const rule = EVENTS[rec.event];
    assert.ok(rule, `unknown event ${rec.event}`);
    assert.ok(rule.actors.includes(rec.actor_type), `${rec.event} actor_type ${rec.actor_type}`);
    assert.ok(rule.results.includes(rec.result), `${rec.event} result ${rec.result}`);
    for (const key of Object.keys(rec.detail || {})) {
      const allowed = rule.detail.includes(key) || (key === 'why' && rule.why && rule.whyOn.includes(rec.result));
      assert.ok(allowed, `${rec.event}.detail.${key}`);
    }
  }
  const reasons = env.records.filter(r => r.event === 'admin_login_failed').map(r => r.detail.reason);
  assert.deepEqual(reasons, ['credentials', 'credentials', 'code_reused']);
  for (const r of reasons) assert.ok(['credentials', 'code_reused', 'otp_expired', 'disabled'].includes(r));
});


// ---- T056 (feature 002; SC-007, FR-040): the US2, US4 and US5 flows with planted personal details. No audit record
// may contain a name, staff ID, department, reason or full number. ----
test('feature 002: audit records carry ids and refs only, never personal details', async t => {
  const { waHarness } = require('../helpers/waHarness');
  const { createRoleService } = require('../../lib/roleService');
  const P = { name: 'Planted Person Aishah', staffId: 'PLT-90210', department: 'Planted Dept Kualiti', reason: 'Planted reason 5150' };
  const NUMBERS = ['60123456789', '60198765432', '60199998888'];
  const form = (staffId = P.staffId) => ['DAFTAR', `Nama: ${P.name}`, `No. Staf: ${staffId}`, `Jabatan: ${P.department}`, `Sebab: ${P.reason}`].join('\n');

  const h = await waHarness(t, { approvers: [{ phone: NUMBERS[2], displayName: P.name }] });
  const admin = { username: 'siti', ref: 'A-AAAAAA' };
  // US2: register, approve in the group, register again and reject with a reason, a non-approver's command.
  await h.dm(NUMBERS[0], form());
  await h.group(NUMBERS[2], 'APPROVE 1');
  await h.dm(NUMBERS[1], form('PLT-2'));
  await h.group(NUMBERS[2], `REJECT 2 ${P.reason} ${P.name}`);
  await h.group('60100001111', 'APPROVE 2');
  // US4: LANG, role and state changes, expiry.
  await h.dm(NUMBERS[0], 'LANG EN');
  const u = await h.store.getUserByPhone(null, NUMBERS[0]);
  const roles = createRoleService({ store: h.store, audit: h.env.audit, transaction: h.transaction, now: h.clock.now, log: h.cap.log });
  const created = await roles.create(admin, { name: 'NOC', description: P.reason });
  await h.flows.users.changeRole(admin, u.id, created.id);
  await h.flows.users.setExpiry(admin, u.id, new Date(h.clock.now() + 86_400_000));
  await h.flows.users.suspend(admin, u.id);
  await h.flows.users.revoke(admin, u.id);
  // US5: an unresolvable sender, a stranger, and the daily summary.
  await h.dm('201111111111111@lid', `I am ${NUMBERS[0]}`);
  await h.dm('60155556666', `hello ${P.name}`);
  await h.flows.stop();

  const events = new Set(h.env.records.map(r => r.event));
  for (const e of ['join_requested', 'user_approved', 'user_rejected', 'auth_denied', 'user_lang_changed', 'role_changed',
    'user_expiry_changed', 'user_suspended', 'user_revoked', 'msg_summary']) assert.ok(events.has(e), `${e} was written`);
  const text = JSON.stringify(h.env.records);
  for (const v of [...Object.values(P), ...NUMBERS, 'Aishah', 'Kualiti']) assert.ok(!text.includes(v), `an audit record contains ${v}`);
  assert.deepEqual(findLeaks(text), []);
  assert.deepEqual(h.env.dropped, []);
});


// ---- T031 (feature 003; FR-027, SC-006): every team flow with planted names, staff IDs, numbers and message text. No audit
// record may hold any of them; every record follows its event's rule, including `why` on a failed delivery. ----
test('feature 003: audit records carry ids and counts only, never a team name, a member or the message text', async t => {
  const { driveTeams, P } = require('../helpers/teamsFlow');
  const { h } = await driveTeams(t);

  const events = new Set(h.env.records.map(r => r.event));
  for (const e of ['team_changed', 'user_teams_changed', 'team_message_sent', 'team_message_cancelled', 'team_message_ended',
    'team_message_delivered', 'team_opt_changed', 'team_sends_purged']) assert.ok(events.has(e), `${e} was written`);

  const text = JSON.stringify(h.env.records);
  for (const v of [...Object.values(P), 'Planted', 'Zebra', 'Otter', 'Aishah', 'Bilal', '8841']) assert.ok(!text.includes(v), `an audit record contains ${v}`);
  assert.deepEqual(findLeaks(text), []);
  assert.deepEqual(h.env.dropped, [], 'the policy dropped no detail key');

  for (const rec of h.env.records.filter(r => /^(team|user_teams)/.test(r.event))) {
    const rule = EVENTS[rec.event];
    assert.ok(rule.actors.includes(rec.actor_type), `${rec.event} actor ${rec.actor_type}`);
    assert.ok(rule.results.includes(rec.result), `${rec.event} result ${rec.result}`);
    if (rec.target) assert.match(rec.target, /^(T|U|TS)-\d+$/, `${rec.event} target is an id`);
    for (const [key, value] of Object.entries(rec.detail || {})) {
      assert.ok(rule.detail.includes(key) || (key === 'why' && rule.whyOn.includes(rec.result) && rule.why.includes(value)), `${rec.event}.detail.${key}`);
      assert.match(String(value), /^[A-Za-z0-9_,-]*$/, `${rec.event}.detail.${key} is ids, counts or a code`);
    }
  }
  // One record per delivery outcome (constitution V): every delivery that ended has one.
  const delivered = h.events('team_message_delivered');
  assert.ok(delivered.some(r => r.result === 'ok') && delivered.some(r => r.result === 'denied') && delivered.some(r => r.result === 'error'));
});

// T057 (feature 004, FR-033): no record holds a reply, an upstream body, a redacted value, a description, a name, a number
// or the message text; a staff command's params hold only the checked values; every detail key is an allowed one.
test('feature 004: gateway records hold ids, checked values, sizes and hashes only', async t => {
  const { runGatewayFlows } = require('../helpers/gatewayFlow');
  const { h, phone, planted, records } = await runGatewayFlows(t);
  assert.deepEqual(h.env.dropped, []);
  const events = new Set(records.map(r => r.event));
  for (const e of ['command_ok', 'command_denied', 'command_error', 'rate_limited', 'command_changed', 'upstream_changed', 'upstream_spec_read', 'command_test_run']) {
    assert.ok(events.has(e), `${e} was written`);
  }
  const all = JSON.stringify(records);
  for (const value of [planted.name, planted.secret, planted.upstreamText, planted.answer, planted.message, planted.description, phone, 'nope-nope', '10.49.39.144']) {
    assert.ok(!all.includes(value), `a record holds ${value}`);
  }
  for (const r of records.filter(x => x.params)) {
    for (const [k, v] of Object.entries(r.params)) {
      assert.equal(k, 'hostname');
      assert.equal(v, planted.device, 'only the checked, listed spelling');
    }
  }
});

// ---- Feature 005 (T044): what the monitor's own records hold ----

test('feature 005: audit_exported, audit_verified, health and retention records hold no planted value, only allowed keys', async t => {
  const { monitorSetup } = require('../helpers/monitorApp');
  const m = await monitorSetup(t);
  const phone = await m.addUser({ name: 'Ali Bakar' });
  await m.plant({ actor_id: await m.refOf(phone), event: 'command_ok', result: 'ok', command: 'OLT LIST' });
  m.h.fetch.on('/openapi.json', { json: { openapi: '3.1.0' } });

  const digits = PLANTED.phone.replace(/\D/g, '');
  await m.download('owner', { target: digits, actor: 'siti', event: 'command_ok', result: 'ok', from: '2026-11-01', to: '2026-11-30' });
  await m.download('owner', { target: `${digits}@s.whatsapp.net` });
  await m.download('carol', { ref: 'PURGE' });
  m.reader.count = async () => 50_001;
  await m.download('owner', {});                                   // too many: denied
  await m.post('owner', '/api/audit/verify');
  await m.monitor.audits.idle();
  await m.post('siti', '/api/settings/retention', { days: 200, confirm: true });
  await m.post('carol', '/api/settings/retention', { days: 100, confirm: true });   // refused for an auditor
  await m.get('owner', '/api/overview');
  await m.h.drain(100);
  await m.h.flows.health.idle();
  await m.h.flows.health.flush(m.h.flows.health.writeSummary);

  const events = ['audit_exported', 'audit_verified', 'upstream_health_changed', 'health_checks', 'setting_changed'];
  const records = m.h.env.records.filter(r => events.includes(r.event));
  assert.ok(records.length >= 8, `${records.length} records`);
  assert.ok(events.every(e => records.some(r => r.event === e)), 'every event was written at least once');
  for (const r of records) {
    const rule = EVENTS[r.event];
    const detail = r.detail || {};
    for (const key of Object.keys(detail)) assert.ok(key === 'why' ? Boolean(rule.why) : rule.detail.includes(key), `${r.event} holds an unlisted key ${key}`);
    const text = JSON.stringify(r);
    assert.deepEqual(findLeaks(text), [], r.event);
    for (const v of [digits, PLANTED.phone, 'Ali Bakar', '@s.whatsapp.net']) assert.ok(!text.includes(v), `${r.event} holds ${v}`);
  }
  const exported = records.filter(r => r.event === 'audit_exported');
  assert.deepEqual(exported.map(r => r.detail.target), ['other', 'other', undefined, undefined]);
  assert.deepEqual(m.h.env.dropped, [], 'no detail key was dropped by the policy');
  assert.ok(records.filter(r => r.event === 'audit_verified').every(r => r.actor_type === 'admin' && r.actor_id === 'owner'));
});
