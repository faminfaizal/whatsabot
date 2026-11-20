'use strict';
// T047 / FR-025: an action and its audit record commit together or not at all. Another connection holds the
// audit GET_LOCK, so the audit insert times out; the change must roll back.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const h = require('./harness');
const { adminStore } = require('../../lib/adminStore');
const { createAudit, LOCK_NAME, verifyAll } = require('../../lib/audit');
const { createAuthService } = require('../../lib/authService');
const { createSessionStore } = require('../../lib/sessions');
const { createSecretBox } = require('../../lib/secretBox');
const { createApp, authMiddleware, registerAuthRoutes } = require('../../lib/http');
const { withTransaction } = require('../../lib/db');
const { newRef, isRef } = require('../../lib/requestRef');
const passwords = require('../../lib/passwords');
const totp = require('../../lib/totp');
const { captureLog } = require('../helpers/captureLog');
const { findLeaks } = require('../helpers/planted');
const { listen, request, close } = require('../helpers/http');

const BOT_SECRET = 'db-test-bot-secret-that-is-long-enough-0002';
const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const PASSWORD = 'Db-Atomic-Password-0001';
const NEW_PASSWORD = 'Db-Atomic-Password-0002';

let pool;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
});
test.after(async () => { await pool.end(); });

function service() {
  const cap = captureLog();
  const sessions = createSessionStore();
  const auth = createAuthService({ store: adminStore, audit: createAudit({ lockTimeoutSec: 1, log: cap.log }),
    transaction: fn => withTransaction(pool, fn), reader: pool, sessions, secretBox: createSecretBox(BOT_SECRET), log: cap.log });
  return { auth, sessions, cap };
}

// Another session holds the audit lock until release() is called.
async function holdAuditLock() {
  const conn = await h.connect('app');
  const [[row]] = await conn.execute('SELECT GET_LOCK(?, 0) AS got', [LOCK_NAME]);
  assert.equal(Number(row.got), 1, 'the test took the audit lock');
  return async () => {
    await conn.execute('SELECT RELEASE_LOCK(?) AS released', [LOCK_NAME]);
    await conn.end();
  };
}

async function auditRows(where, param) {
  const [rows] = await pool.execute(`SELECT event, actor_id, target FROM alphabot_audit.audit_log WHERE ${where} ORDER BY id`, [param]);
  return rows;
}

test('bootstrap with a failing audit write creates no owner; once the lock is free it creates exactly one', async () => {
  // Bootstrap only runs on an empty admins table. This is the throwaway test database, so root empties it here;
  // the other test files create their own admins.
  const root = await h.connect('root');
  try { await root.execute('DELETE FROM alphabot.admins'); } finally { await root.end(); }

  const { auth } = service();
  const username = `boot${crypto.randomBytes(3).toString('hex')}`;
  const env = { BOT_ADMIN_USER: username, BOT_ADMIN_PASSWORD: 'Bootstrap-Db-Pass-0001' };

  const release = await holdAuditLock();
  try {
    await assert.rejects(auth.bootstrapIfEmpty(env, newRef()));
  } finally { await release(); }
  assert.equal(await adminStore.countAdmins(pool), 0, 'no owner without its audit record');
  assert.deepEqual(await auditRows('target = ?', username), []);

  assert.deepEqual((await auth.bootstrapIfEmpty(env, newRef())).created, true);
  assert.equal(await adminStore.countAdmins(pool), 1);
  assert.deepEqual((await auditRows('target = ?', username)).map(r => r.event), ['owner_bootstrapped']);
  assert.equal((await verifyAll(pool)).status, 'intact');
});

test('a password change whose audit insert times out: the API answers 503 with a ref and the row is unchanged', async () => {
  const username = `t047${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date();
  const id = await adminStore.insertAdmin(pool, { username, role: 'admin', password_hash: await passwords.hash(PASSWORD),
    must_change_password: false, otp_expires_at: null, created_by: 'owner' }, now);
  const secret = totp.generateSecret();
  await adminStore.updateAdmin(pool, id, { totp_secret_enc: createSecretBox(BOT_SECRET).encrypt(secret, String(id)) }, now);

  const { auth, sessions, cap } = service();
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log }, a => {
    registerAuthRoutes(a, { auth, mw: authMiddleware({ auth, sessions, log: cap.log }) });
  });
  const server = await listen(app);
  try {
    const login = await request(server, { method: 'POST', path: '/api/auth/login', headers: GOOD,
      body: { username, password: PASSWORD, code: totp.codeAt(secret, totp.stepAt(Date.now())) } });
    assert.equal(login.status, 200);
    const cookie = (login.headers['set-cookie'] || []).find(c => c.startsWith('ab_session=')).split(';')[0];
    const before = await adminStore.findById(pool, id);

    const release = await holdAuditLock();
    let r;
    try {
      r = await request(server, { method: 'POST', path: '/api/me/password', headers: { ...GOOD, cookie },
        body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } });
    } finally { await release(); }

    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'Couldn\'t save. Try again.');
    assert.ok(isRef(r.json.ref));
    assert.ok(cap.lines.some(l => l.endsWith(`ref=${r.json.ref}`)), 'the ref is in the log');
    assert.deepEqual(findLeaks(r.text + cap.text()), []);

    const after = await adminStore.findById(pool, id);
    assert.equal(after.password_hash, before.password_hash, 'FR-025: the password did not change');
    assert.equal(after.updated_at.getTime(), before.updated_at.getTime());
    assert.deepEqual((await auditRows('actor_id = ?', username)).map(r2 => r2.event), ['admin_login']);

    // With the lock free again the same request succeeds, and the session survived the failure.
    const ok = await request(server, { method: 'POST', path: '/api/me/password', headers: { ...GOOD, cookie },
      body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } });
    assert.equal(ok.status, 204);
    assert.deepEqual((await auditRows('actor_id = ?', username)).map(r2 => r2.event), ['admin_login', 'password_changed']);
    assert.equal((await verifyAll(pool)).status, 'intact');
  } finally { await close(server); }
});
