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
