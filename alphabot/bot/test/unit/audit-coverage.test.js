'use strict';
// T077 / SC-003 / FR-022, FR-023: every audited action, driven once through HTTP, writes exactly the records the spec
// lists, with the right event, actor, target and result, and the caller's IP on the sign-in events.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runFullFlow } = require('../helpers/fullFlow');
const { isRef } = require('../../lib/requestRef');

const row = r => [r.event, r.actor_type, r.actor_id, r.target || null, r.result];

test('each action writes exactly its FR-022 records', async () => {
  const { steps } = await runFullFlow();
  const by = Object.fromEntries(steps.map(s => [s.name, s.records.map(row)]));
  assert.deepEqual(by, {
    'bootstrap': [['owner_bootstrapped', 'system', 'system', 'owner', 'ok']],
    'failed sign-in': [['admin_login_failed', 'admin', 'owner', null, 'denied']],
    'sign-in with the bootstrap password': [],
    'first password': [['password_changed', 'admin', 'owner', 'owner', 'ok']],
    'enrolment': [['2fa_enrolled', 'admin', 'owner', 'owner', 'ok'], ['admin_login', 'admin', 'owner', null, 'ok']],
    'add admin': [['admin_added', 'admin', 'owner', 'siti', 'ok']],
    'change role': [['admin_role_changed', 'admin', 'owner', 'siti', 'ok']],
    'disable': [['admin_disabled', 'admin', 'owner', 'siti', 'ok']],
    'enable': [['admin_enabled', 'admin', 'owner', 'siti', 'ok']],
    'reset 2fa': [['2fa_reset', 'admin', 'owner', 'siti', 'ok']],
    'reset password': [['password_reset', 'admin', 'owner', 'siti', 'ok']],
    'revoke sessions': [['admin_session_revoked', 'admin', 'owner', 'siti', 'ok']],
    'logout': [['admin_logout', 'admin', 'owner', null, 'ok']],
    'sign-in with a code': [['admin_login', 'admin', 'owner', null, 'ok']],
    'change own password': [['password_changed', 'admin', 'owner', 'owner', 'ok']],
    'five failures by an unknown username': [
      ...Array.from({ length: 4 }, () => ['admin_login_failed', 'admin', 'unknown', null, 'denied']),
      ['admin_login_failed', 'admin', 'unknown', null, 'denied'],
      ['admin_lockout', 'admin', 'unknown', null, 'rate_limited'],
      ['admin_lockout', 'admin', 'unknown', null, 'rate_limited'],
    ],
    'a refused attempt (counted, not recorded)': [],
    'the lockout ends': [
      ['admin_lockout_ended', 'system', 'system', null, 'rate_limited'],
      ['admin_lockout_ended', 'system', 'system', null, 'rate_limited'],
    ],
  });
});

test('FR-023: sign-in events carry the caller\'s IP, every record has a ref, and an unknown user is never named', async () => {
  const { env, steps } = await runFullFlow();
  for (const r of env.records) {
    assert.ok(isRef(r.request_id), `${r.event} has a request ref`);
    if (['admin_login', 'admin_login_failed', 'admin_lockout'].includes(r.event)) {
      assert.equal(r.client_ip, '127.0.0.1', `${r.event} records the client IP`);
    }
  }
  const lockouts = env.records.filter(r => r.event === 'admin_lockout').map(r => r.detail.scope).sort();
  assert.deepEqual(lockouts, ['ip', 'username']);
  const ended = env.records.filter(r => r.event === 'admin_lockout_ended').map(r => [r.detail.scope, r.detail.refused]).sort();
  assert.deepEqual(ended, [['ip', 1], ['username', 1]], 'the one refused attempt is counted in each summary');
  assert.ok(!JSON.stringify(env.records).includes('+6012'), 'the submitted text is not recorded');
  assert.equal(steps.reduce((n, s) => n + s.records.length, 0), env.records.length, 'no record outside a step');
});

// T009 (feature 002; data-model.md "Audit events added by this feature"; research W11). `why` is allowed only with
// result `denied`, and only with these values; `not_allowed` is the dashboard's writer refusal (FR-042a, T021).
const { EVENTS } = require('../../lib/audit');
const NA = ['not_allowed'];
const FEATURE_002 = {
  join_requested: [['user'], ['ok'], true, ['lang'], null],
  user_approved: [['approver', 'admin'], ['ok', 'denied', 'error'], true, ['via', 'role', 'user'],
    ['not_found', 'role_refused', 'already_decided', 'not_allowed']],
  user_rejected: [['approver', 'admin'], ['ok', 'denied', 'error'], true, ['via'], ['not_found', 'already_decided', 'not_allowed']],
  registration_expired: [['system'], ['ok'], true, [], null],
  user_suspended: [['admin'], ['ok', 'denied'], true, [], NA],
  user_reactivated: [['admin'], ['ok', 'denied'], true, [], NA],
  user_revoked: [['admin'], ['ok', 'denied'], true, [], NA],
  user_expiry_changed: [['admin'], ['ok', 'denied'], true, ['from', 'to'], NA],
  role_changed: [['admin'], ['ok', 'denied'], true, ['change', 'from', 'to', 'commands', 'upstream'], NA],   // 004 adds the last two
  user_lang_changed: [['user'], ['ok'], true, ['from', 'to'], null],
  wa_link_started: [['admin'], ['ok', 'denied'], true, [], NA],
  wa_linked: [['admin', 'system'], ['ok'], true, [], null],
  wa_unlinked: [['admin', 'system'], ['ok', 'denied'], true, ['reason'], NA],
  setting_changed: [['admin', 'system'], ['ok', 'denied'], true, ['from', 'to', 'approvers_cleared'], NA],   // 004 adds system
  auth_denied: [['user', 'approver'], ['denied'], true, [], ['unresolved', 'not_approver']],
  msg_summary: [['system'], ['ok'], false, ['kind', 'count', 'since'], null],
  registrations_purged: [['system'], ['ok'], false, ['count'], null],
  users_purged: [['system'], ['ok'], false, ['count'], null],
  outcomes_dropped: [['system'], ['ok'], false, ['count'], null],
};

test('feature 002: the 19 new events have exactly the rules in data-model.md', () => {
  assert.equal(Object.keys(FEATURE_002).length, 19);
  assert.ok(EVENTS.wa_link_started, 'wa_link_started is present');
  for (const [event, [actors, results, target, detail, why]] of Object.entries(FEATURE_002)) {
    const r = EVENTS[event];
    assert.ok(r, `${event} is in EVENTS`);
    assert.deepEqual([...r.actors].sort(), [...actors].sort(), `${event} actors`);
    assert.deepEqual([...r.results].sort(), [...results].sort(), `${event} results`);
    assert.equal(r.target, target, `${event} target rule`);
    assert.deepEqual([...r.detail].sort(), [...detail].sort(), `${event} detail keys`);
    assert.deepEqual(r.why ? [...r.why].sort() : null, why ? [...why].sort() : null, `${event} why values`);
  }
});

// T003 (feature 003; data-model.md "Audit events added by this feature"; research T7). Same shape as above. `why` is kept
// on `denied` records, and on `error` too for a delivery (the reason it failed).
const { applyPolicy } = require('../../lib/audit');
const FEATURE_003 = {
  team_changed: [['admin'], ['ok', 'denied'], true, ['change', 'members'], NA],
  user_teams_changed: [['admin'], ['ok', 'denied'], true, ['added', 'removed'], NA],
  team_message_sent: [['admin'], ['ok', 'denied'], true, ['teams', 'recipients', 'skipped'],
    ['not_allowed', 'too_long', 'too_many', 'daily_limit', 'no_recipients']],
  team_message_cancelled: [['admin'], ['ok', 'denied'], true, ['sent', 'waiting'], ['not_allowed', 'not_running']],
  team_message_ended: [['system'], ['ok'], true, ['status', 'sent', 'failed', 'skipped'], null],
  team_message_delivered: [['system'], ['ok', 'error', 'denied'], true, ['send'],
    ['send_failed', 'interrupted', 'expired', 'no_access', 'opted_out']],
  team_opt_changed: [['user'], ['ok'], true, ['change'], null],
  team_sends_purged: [['system'], ['ok'], false, ['count'], null],
};

test('feature 003: the 8 new events have exactly the rules in data-model.md', () => {
  assert.equal(Object.keys(FEATURE_003).length, 8);
  for (const [event, [actors, results, target, detail, why]] of Object.entries(FEATURE_003)) {
    const r = EVENTS[event];
    assert.ok(r, `${event} is in EVENTS`);
    assert.deepEqual([...r.actors].sort(), [...actors].sort(), `${event} actors`);
    assert.deepEqual([...r.results].sort(), [...results].sort(), `${event} results`);
    assert.equal(r.target, target, `${event} target rule`);
    assert.deepEqual([...r.detail].sort(), [...detail].sort(), `${event} detail keys`);
    assert.deepEqual(r.why ? [...r.why].sort() : null, why ? [...why].sort() : null, `${event} why values`);
  }
});

test('feature 003: why is kept on denied, and on error only for a delivery; other keys and values are dropped', () => {
  const rec = (event, actor_type, result, detail, target = 'TS-1') => ({ request_id: 'A-AAAAAA', actor_type, actor_id: 'x', event, target, result, detail });
  const drops = [];
  const run = (...args) => applyPolicy(rec(...args), (event, key) => drops.push([event, key])).detail;

  assert.deepEqual(run('team_message_sent', 'admin', 'denied', { why: 'daily_limit', teams: 'T-1,T-2' }), { why: 'daily_limit', teams: 'T-1,T-2' });
  assert.deepEqual(run('team_message_delivered', 'system', 'error', { send: 'TS-1', why: 'interrupted' }, 'U-3'), { send: 'TS-1', why: 'interrupted' });
  assert.deepEqual(run('team_message_delivered', 'system', 'denied', { send: 'TS-1', why: 'opted_out' }, 'U-3'), { send: 'TS-1', why: 'opted_out' });
  assert.deepEqual(drops, []);

  assert.equal(run('team_message_delivered', 'system', 'ok', { send: 'TS-1', why: 'no_access' }, 'U-3').send, 'TS-1');
  assert.equal(run('team_message_sent', 'admin', 'ok', { recipients: 3, why: 'too_many' }).why, undefined, 'why is not kept on ok');
  assert.equal(run('team_message_sent', 'admin', 'denied', { why: 'because' }), null, 'an unlisted why value is dropped');
  assert.equal(run('team_changed', 'admin', 'ok', { change: 'renamed', name: 'NOC North' }, 'T-1').name, undefined, 'no team name');
  assert.deepEqual(drops.map(d => d[1]), ['why', 'why', 'why', 'name']);
  assert.throws(() => applyPolicy(rec('team_message_ended', 'admin', 'ok', null)), /actor_type/);
  assert.throws(() => applyPolicy(rec('team_sends_purged', 'system', 'ok', { count: 1 }, 'TS-1')), /no target/);
});

// T005 (feature 004; data-model.md "Audit events added by this feature"; research G12). Same shape as above.
const FEATURE_004 = {
  command_ok: [['user'], ['ok'], true, ['bytes', 'ms', 'status', 'sha256', 'cached'], null],
  command_error: [['user'], ['error'], true, ['ms', 'status'], ['timeout', 'upstream', 'too_large', 'bad_data', 'attachment', 'audit']],
  command_denied: [['user'], ['denied'], true, [],
    ['not_allowed', 'disabled', 'upstream_off', 'usage', 'bad_value', 'unknown_value', 'blocked_path', 'device_busy', 'busy']],
  rate_limited: [['user'], ['rate_limited'], false, ['scope'], null],
  command_changed: [['admin', 'system'], ['ok', 'denied'], true, ['change', 'from', 'to', 'added', 'removed', 'count'],
    ['not_allowed', 'blocked_path', 'taken', 'invalid', 'iface_off']],
  upstream_changed: [['admin'], ['ok', 'denied'], true, ['change', 'from', 'to'], ['not_allowed', 'invalid', 'forbidden_port']],
  upstream_spec_read: [['admin'], ['ok', 'error', 'denied'], true, ['endpoints', 'hidden'], NA],
  command_test_run: [['admin'], ['ok', 'error', 'denied'], true, ['bytes', 'ms', 'status', 'sha256'],
    ['not_allowed', 'usage', 'bad_value', 'unknown_value', 'blocked_path', 'device_busy', 'busy', 'timeout', 'upstream', 'too_large', 'bad_data']],
};

test('feature 004: the 8 new events have exactly the rules in data-model.md', () => {
  assert.equal(Object.keys(FEATURE_004).length, 8);
  for (const [event, [actors, results, target, detail, why]] of Object.entries(FEATURE_004)) {
    const r = EVENTS[event];
    assert.ok(r, `${event} is in EVENTS`);
    assert.deepEqual([...r.actors].sort(), [...actors].sort(), `${event} actors`);
    assert.deepEqual([...r.results].sort(), [...results].sort(), `${event} results`);
    assert.equal(r.target, target, `${event} target rule`);
    assert.deepEqual([...r.detail].sort(), [...detail].sort(), `${event} detail keys`);
    assert.deepEqual(r.why ? [...r.why].sort() : null, why ? [...why].sort() : null, `${event} why values`);
  }
});

test('feature 004: existing events gain only what the feature says', () => {
  assert.deepEqual([...EVENTS.role_changed.detail].sort(), ['change', 'commands', 'from', 'to', 'upstream']);
  assert.deepEqual([...EVENTS.setting_changed.actors].sort(), ['admin', 'system']);
  assert.deepEqual([...EVENTS.role_changed.actors], ['admin']);
});

test('feature 004: why is kept where the rules say, other keys and values are dropped, and nothing leaks', () => {
  const rec = (event, actor_type, result, detail, target = 'C-1') => ({ request_id: 'Q-ABCDEF', actor_type, actor_id: 'U-1', event, target, result, detail });
  const drops = [];
  const run = (...args) => applyPolicy(rec(...args), (event, key) => drops.push([event, key])).detail;

  assert.deepEqual(run('command_ok', 'user', 'ok', { bytes: 120, ms: 80, status: 200, sha256: 'ab', cached: true }),
    { bytes: 120, ms: 80, status: 200, sha256: 'ab', cached: true });
  assert.deepEqual(run('command_error', 'user', 'error', { ms: 15000, why: 'timeout' }), { ms: 15000, why: 'timeout' }, 'why kept on error');
  assert.deepEqual(run('command_denied', 'user', 'denied', { why: 'device_busy' }), { why: 'device_busy' });
  assert.deepEqual(run('command_test_run', 'admin', 'error', { why: 'upstream' }, 'C-1'), { why: 'upstream' });
  assert.deepEqual(run('command_test_run', 'admin', 'denied', { why: 'blocked_path' }, 'C-1'), { why: 'blocked_path' });
  assert.deepEqual(run('rate_limited', 'user', 'rate_limited', { scope: 'day' }, null), { scope: 'day' });
  assert.deepEqual(run('command_changed', 'system', 'ok', { change: 'seeded', count: 26 }, null), { change: 'seeded', count: 26 });
  assert.deepEqual(run('role_changed', 'admin', 'ok', { change: 'commands', commands: 3, upstream: 1 }, 'R-1'), { change: 'commands', commands: 3, upstream: 1 });
  assert.deepEqual(drops, []);

  assert.equal(run('command_ok', 'user', 'ok', { bytes: 1, why: 'usage' }).why, undefined, 'why is not kept on ok');
  assert.equal(run('command_denied', 'user', 'denied', { why: 'because' }), null, 'an unlisted why is dropped');
  assert.equal(run('command_ok', 'user', 'ok', { reply: 'secret text', body: '{}', phone: '+60111' }), null, 'no reply, body or phone');
  assert.deepEqual(drops.map(d => d[1]), ['why', 'why', 'reply', 'body', 'phone']);
  assert.throws(() => applyPolicy(rec('command_ok', 'admin', 'ok', null)), /actor_type/);
  assert.throws(() => applyPolicy(rec('command_ok', 'user', 'denied', null)), /result/);
  assert.throws(() => applyPolicy(rec('rate_limited', 'user', 'rate_limited', { scope: 'day' }, 'C-1')), /no target/);
  assert.throws(() => applyPolicy(rec('command_changed', 'user', 'ok', null)), /actor_type/);
});

// T002 (feature 005; data-model.md "Audit events added by this feature"; research M6, M7, M10; constitution v1.3.0).
const FEATURE_005 = {
  audit_exported: [['admin'], ['ok', 'denied', 'error'], false, ['rows', 'from', 'to', 'actor', 'event', 'result', 'target', 'ref'],
    ['too_many', 'busy', 'unavailable']],
  audit_verified: [['admin'], ['ok', 'error'], false, ['rows', 'status', 'first_bad_id', 'reason'], ['unavailable']],
  upstream_health_changed: [['system'], ['ok'], true, ['from', 'to'], null],
  health_checks: [['system'], ['ok'], true, ['count', 'failed', 'since'], null],
};

test('feature 005: the 4 new events have exactly the rules in data-model.md', () => {
  assert.equal(Object.keys(FEATURE_005).length, 4);
  for (const [event, [actors, results, target, detail, why]] of Object.entries(FEATURE_005)) {
    const r = EVENTS[event];
    assert.ok(r, `${event} is in EVENTS`);
    assert.deepEqual([...r.actors].sort(), [...actors].sort(), `${event} actors`);
    assert.deepEqual([...r.results].sort(), [...results].sort(), `${event} results`);
    assert.equal(r.target, target, `${event} target rule`);
    assert.deepEqual([...r.detail].sort(), [...detail].sort(), `${event} detail keys`);
    assert.deepEqual(r.why ? [...r.why].sort() : null, why ? [...why].sort() : null, `${event} why values`);
  }
});

test('feature 005: each event keeps what its rule allows and nothing else', () => {
  const rec = (event, actor_type, result, detail, target = null) => ({ request_id: 'A-AAAAAA', actor_type, actor_id: 'owner', event, target, result, detail });
  const drops = [];
  const run = (...args) => applyPolicy(rec(...args), (event, key) => drops.push([event, key])).detail;

  assert.deepEqual(run('audit_exported', 'admin', 'ok', { rows: 120, from: '2026-12-01', to: '2026-12-02', actor: 'U-12', event: 'command_ok', result: 'ok', target: 'other', ref: 'Q-ABCDEF' }),
    { rows: 120, from: '2026-12-01', to: '2026-12-02', actor: 'U-12', event: 'command_ok', result: 'ok', target: 'other', ref: 'Q-ABCDEF' });
  assert.deepEqual(run('audit_exported', 'admin', 'denied', { rows: 50001, why: 'too_many' }), { rows: 50001, why: 'too_many' });
  assert.deepEqual(run('audit_exported', 'admin', 'denied', { why: 'busy' }), { why: 'busy' });
  assert.deepEqual(run('audit_exported', 'admin', 'error', { why: 'unavailable' }), { why: 'unavailable' });
  assert.deepEqual(run('audit_verified', 'admin', 'ok', { rows: 900, status: 'intact' }), { rows: 900, status: 'intact' });
  assert.deepEqual(run('audit_verified', 'admin', 'error', { rows: 400, status: 'broken', first_bad_id: 7, reason: 'hash' }), { rows: 400, status: 'broken', first_bad_id: 7, reason: 'hash' });
  assert.deepEqual(run('audit_verified', 'admin', 'error', { rows: 400, status: 'changed' }), { rows: 400, status: 'changed' });
  assert.deepEqual(run('audit_verified', 'admin', 'error', { status: 'unavailable', why: 'unavailable' }), { status: 'unavailable', why: 'unavailable' });
  assert.deepEqual(run('upstream_health_changed', 'system', 'ok', { from: 'healthy', to: 'unreachable' }, 'UP-1'), { from: 'healthy', to: 'unreachable' });
  assert.deepEqual(run('health_checks', 'system', 'ok', { count: 1440, failed: 3, since: '2026-12-09T00:00:00.000Z' }, 'UP-1'), { count: 1440, failed: 3, since: '2026-12-09T00:00:00.000Z' });
  assert.deepEqual(drops, [], 'nothing is dropped for a record built from each event\'s allowed detail');

  assert.equal(run('audit_exported', 'admin', 'ok', { rows: 1, why: 'busy' }).why, undefined, 'why is not kept on ok');
  assert.equal(run('audit_exported', 'admin', 'denied', { why: 'because' }), null, 'an unlisted why is dropped');
  assert.equal(run('audit_exported', 'admin', 'ok', { rows: 1, name: 'Siti', phone: '+60111', file: 'a,b' }).name, undefined, 'no name, phone or file content');
  assert.equal(run('upstream_health_changed', 'system', 'ok', { from: 'healthy', to: 'unreachable', url: 'http://10.0.0.1:5505' }, 'UP-1').url, undefined, 'no base URL');
  assert.deepEqual(drops.map(d => d[1]), ['why', 'why', 'name', 'phone', 'file', 'url']);
  assert.throws(() => applyPolicy(rec('audit_exported', 'user', 'ok', null)), /actor_type/);
  assert.throws(() => applyPolicy(rec('audit_exported', 'admin', 'ok', null, 'U-1')), /no target/);
  assert.throws(() => applyPolicy(rec('audit_verified', 'admin', 'denied', null)), /result/);
  assert.throws(() => applyPolicy(rec('health_checks', 'admin', 'ok', null, 'UP-1')), /actor_type/);
});

test('feature 005: setting_changed for audit_retention_days passes unchanged', () => {
  const drops = [];
  const out = applyPolicy({ request_id: 'A-AAAAAA', actor_type: 'admin', actor_id: 'owner', event: 'setting_changed', target: 'audit_retention_days', result: 'ok', detail: { from: 365, to: 180 } },
    (event, key) => drops.push([event, key]));
  assert.deepEqual(out.detail, { from: 365, to: 180 });
  assert.deepEqual(drops, []);
  const denied = applyPolicy({ request_id: 'A-AAAAAA', actor_type: 'admin', actor_id: 'amy', event: 'setting_changed', target: 'audit_retention_days', result: 'denied', detail: { why: 'not_allowed' } });
  assert.deepEqual(denied.detail, { why: 'not_allowed' });
});
