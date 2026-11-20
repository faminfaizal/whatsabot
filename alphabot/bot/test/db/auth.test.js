'use strict';
// T033: sign-in against real MySQL. Concurrent sign-ins with one code: exactly one wins (FR-007); a used
// code stays refused for a new service instance, because totp_last_step lives in the DB (FR-006).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const h = require('./harness');
const { adminStore } = require('../../lib/adminStore');
const { createAudit } = require('../../lib/audit');
const { createAuthService } = require('../../lib/authService');
const { createSessionStore } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { withTransaction } = require('../../lib/db');
const { newRef } = require('../../lib/requestRef');
const passwords = require('../../lib/passwords');
const totp = require('../../lib/totp');
const { captureLog } = require('../helpers/captureLog');

const BOT_SECRET = 'db-test-bot-secret-that-is-long-enough-0001';
const PASSWORD = 'Db-Test-Password-0001';
const pools = [];

test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
});
test.after(async () => { await Promise.all(pools.map(p => p.end())); });

// One service = one process's worth of state: its own pool, audit mutex and session store.
function service() {
  const pool = h.appPool();
  pools.push(pool);
  const cap = captureLog();
  const auth = createAuthService({ store: adminStore, audit: createAudit(), transaction: fn => withTransaction(pool, fn),
    reader: pool, sessions: createSessionStore(), secretBox: createSecretBox(BOT_SECRET), log: cap.log });
  return { auth, cap };
}

// An active, enrolled admin with a fresh TOTP secret and no step used yet.
async function enrolledAdmin() {
  const pool = h.appPool();
  pools.push(pool);
  const username = `t033${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date();
  const id = await adminStore.insertAdmin(pool, { username, role: 'admin', password_hash: await passwords.hash(PASSWORD),
    must_change_password: false, otp_expires_at: null, created_by: 'owner' }, now);
  const secret = totp.generateSecret();
  await adminStore.updateAdmin(pool, id, { totp_secret_enc: createSecretBox(BOT_SECRET).encrypt(secret, String(id)) }, now);
  return { id, username, secret };
}

async function auditFor(username) {
  const conn = await h.connect('app');
  try {
    const [rows] = await conn.execute(
      'SELECT event, result, detail FROM alphabot_audit.audit_log WHERE actor_id = ? ORDER BY id', [username]);
    return rows.map(r => ({ ...r, detail: typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail }));
  } finally { await conn.end(); }
}

test('FR-007: concurrent sign-ins with the same valid code, across two processes: exactly one succeeds', async () => {
  const { username, secret, id } = await enrolledAdmin();
  const a = service(), b = service();
  const step = totp.stepAt(Date.now());
  const code = totp.codeAt(secret, step);
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) =>
    (i % 2 ? a : b).auth.login({ username, password: PASSWORD, code, ip: '10.0.0.5', ref: newRef() })));

  const ok = results.filter(r => r.ok);
  assert.equal(ok.length, 1, JSON.stringify(results.map(r => r.ok ? 'ok' : r.code)));
  assert.equal(ok[0].next, 'done');
  assert.ok(results.filter(r => !r.ok).every(r => r.code === 'auth_failed'), 'the losers get the plain failure');

  const rows = await auditFor(username);
  assert.equal(rows.filter(r => r.event === 'admin_login').length, 1);
  const failed = rows.filter(r => r.event === 'admin_login_failed');
  assert.equal(failed.length, 5);
  assert.ok(failed.every(r => r.result === 'denied' && r.detail.reason === 'code_reused'));

  const row = await adminStore.findById(pools[0], id);
  assert.equal(row.totp_last_step, step, 'the stored step is the one the code was for');
});

test('FR-006: a used code stays refused by a new service instance (a restart), and an earlier one too', async () => {
  const { username, secret } = await enrolledAdmin();
  const first = service();
  const step = totp.stepAt(Date.now());
  const code = totp.codeAt(secret, step);
  const r1 = await first.auth.login({ username, password: PASSWORD, code, ip: '10.0.0.5', ref: newRef() });
  assert.equal(r1.ok, true);

  const restarted = service();
  const again = await restarted.auth.login({ username, password: PASSWORD, code, ip: '10.0.0.5', ref: newRef() });
  assert.deepEqual(again, { ok: false, code: 'auth_failed' });
  const earlier = await restarted.auth.login({ username, password: PASSWORD, code: totp.codeAt(secret, step - 1),
    ip: '10.0.0.5', ref: newRef() });
  assert.deepEqual(earlier, { ok: false, code: 'auth_failed' });

  const rows = await auditFor(username);
  assert.deepEqual(rows.map(r => r.event), ['admin_login', 'admin_login_failed', 'admin_login_failed']);
  assert.equal(rows[1].detail.reason, 'code_reused');
});
