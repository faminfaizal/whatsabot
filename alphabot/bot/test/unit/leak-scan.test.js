'use strict';
// Leak scan (constitution VII, FR-039, SC-007). Started in T005; every task that adds a stdout log line
// extends this file in the same task, and T078 completes it with the full HTTP flow.
const test = require('node:test');
const assert = require('node:assert/strict');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');

test('findLeaks itself detects each planted value and forbidden pattern', () => {
  for (const [name, value] of Object.entries(PLANTED)) {
    assert.ok(findLeaks(`x ${value} y`).includes(name), name);
  }
  assert.ok(findLeaks('hash scrypt$15$8$1$abc').length > 0);
  assert.ok(findLeaks('file /data/auth/creds.json').length > 0);
  assert.deepEqual(findLeaks('a clean line ref=A-7KQ2MX'), []);
});

test('http.js: CSRF refusals and unhandled errors log no planted value from the path, headers, body or error', async () => {
  const { createApp, wrap } = require('../../lib/http');
  const { listen, request, close } = require('../helpers/http');
  const { log, text } = captureLog();
  const app = createApp({ config: { adminOrigin: 'http://10.49.39.144:8061' }, log }, a => {
    a.post('/api/boom/:x', wrap(async () => { throw new Error(`${PLANTED.password} ${PLANTED.sessionToken} /app/x`); }));
  });
  const server = await listen(app);
  try {
    const p = `/api/boom/${encodeURIComponent(PLANTED.oneTimePassword)}?token=${PLANTED.sessionToken}`;
    await request(server, { method: 'POST', path: p, headers: { 'x-requested-with': PLANTED.totpCode }, body: { pw: PLANTED.password } });
    await request(server, { method: 'POST', path: p, body: { pw: PLANTED.password },
      headers: { 'x-requested-with': 'alphabot', origin: 'http://10.49.39.144:8061' } });
  } finally { await close(server); }
  assert.ok(text().includes('request refused'), 'the CSRF line was logged');
  assert.ok(text().includes('unhandled error'), 'the error line was logged');
  assert.deepEqual(findLeaks(text()), []);
});

test('migrate.js: output lines carry no credentials, host or path, even on errors', async () => {
  const { run } = require('../../migrate');
  const out = [];
  const connect = async () => { const e = new Error(`${PLANTED.password}@10.9.9.9 /app/migrations`); e.code = 'ER_ACCESS_DENIED_ERROR'; throw e; };
  await run({ db: { host: '10.9.9.9', port: 3306, user: 'alphabot_migrate', password: PLANTED.password }, ssl: {}, connect, log: l => out.push(l) });
  assert.deepEqual(out, ['error: could not connect (ER_ACCESS_DENIED_ERROR)']);
  assert.deepEqual(findLeaks(out.join('\n')), []);
});

test('authService.js: error-path log lines carry no planted value from inputs or error messages', async () => {
  const { createAuthService } = require('../../lib/authService');
  const { createSessionStore } = require('../../lib/sessions');
  const { createSecretBox } = require('../../lib/secretBox');
  const { log, text } = captureLog();
  const boom = async () => { throw new Error(`${PLANTED.password} ${PLANTED.sessionToken} /data/x`); };
  const store = { findByUsername: boom, findById: boom };
  const auth = createAuthService({ store, audit: {}, transaction: boom, sessions: createSessionStore(),
    secretBox: createSecretBox('s'.repeat(40)), log });
  const r = await auth.login({ username: 'owner', password: PLANTED.password, code: PLANTED.totpCode, ip: '10.0.0.5', ref: 'A-7KQ2MX' });
  assert.equal(r.code, 'unavailable');
  await auth.changeOwnPassword({ adminId: 1, currentPassword: PLANTED.password, newPassword: PLANTED.oneTimePassword, ref: 'A-7KQ2MX' });
  assert.ok(text().includes('sign-in failed'));
  assert.ok(text().includes('password change failed'));
  assert.deepEqual(findLeaks(text()), []);
});

test('log.js: planted values passed as objects or errors never reach the output', () => {
  const { log, text } = captureLog();
  log.error({ password: PLANTED.password, token: PLANTED.sessionToken });
  log.warn(new Error(PLANTED.oneTimePassword));
  log.info('sign-in failed', PLANTED.totpCode);   // not a ref, so it must be dropped
  assert.deepEqual(findLeaks(text()), []);
});

test('http.js auth middleware and server.js bootstrap: new log lines carry no planted value (T037, T039)', async () => {
  const { createApp, authMiddleware } = require('../../lib/http');
  const { listen, request, close } = require('../helpers/http');
  const { main } = require('../../server');
  const { createFakeEnv } = require('../helpers/fakeEnv');
  const { log, text } = captureLog();

  const boom = async () => { const e = new Error(`${PLANTED.password} ${PLANTED.sessionToken} /data/x`); e.code = 'ECONNREFUSED'; throw e; };
  const app = createApp({ config: { adminOrigin: 'http://10.49.39.144:8061' }, log }, a => {
    const mw = authMiddleware({ auth: { authenticate: boom }, sessions: { getPending: () => null }, log });
    a.get('/api/me', mw.session, (req, res) => res.json({}));
  });
  const server = await listen(app);
  try {
    const r = await request(server, { path: '/api/me', headers: { cookie: `ab_session=${PLANTED.sessionToken}` } });
    assert.equal(r.status, 503);
  } finally { await close(server); }
  assert.ok(text().includes('session check failed'));

  const env = { BOT_SECRET: 's'.repeat(40), ADMIN_ORIGIN: 'http://10.49.39.144:8061', DB_HOST: '10.49.39.144',
    DB_USER: 'alphabot_app', DB_PASSWORD: PLANTED.password, DB_CA_FILE: '/data/ca.pem',
    BOT_ADMIN_USER: 'owner', BOT_ADMIN_PASSWORD: PLANTED.oneTimePassword };
  const fake = createFakeEnv();
  fake.failAuditOnce('owner_bootstrapped');
  const pool = { end: async () => {} };
  const failed = await main({ env, log, listen: false, makePool: () => pool, store: fake.store, audit: fake.audit,
    makeTransaction: () => fake.transaction });
  assert.equal(failed.code, 1);
  const fresh = createFakeEnv();
  const weak = await main({ env: { ...env, BOT_ADMIN_PASSWORD: 'admin123' }, log, listen: false, makePool: () => pool,
    store: fresh.store, audit: fresh.audit, makeTransaction: () => fresh.transaction });
  assert.equal(weak.code, 1);
  const ok = await main({ env, log, listen: false, makePool: () => pool, store: fake.store, audit: fake.audit,
    makeTransaction: () => fake.transaction });
  assert.equal(ok.code, 0);
  assert.ok(text().includes('owner bootstrap failed'));
  assert.ok(text().includes('BOT_ADMIN_PASSWORD is too weak'));
  assert.ok(text().includes('owner account created'));
  assert.deepEqual(findLeaks(text()), []);
  assert.ok(!text().includes('admin123'));
});

test('audit.js dropped-key warnings and cli.js verify-audit errors carry no planted value (T050, T052)', async () => {
  const { createAudit } = require('../../lib/audit');
  const { run } = require('../../cli');
  const { log, text } = captureLog();
  const audit = createAudit({ log });
  const tx = { state: { auditLocked: true }, afterEnd: () => {}, execute: async sql => (sql.startsWith('INSERT') ? [{ insertId: 1 }] : [[]]) };
  await audit.append(tx, { request_id: 'A-7KQ2MX', actor_type: 'admin', actor_id: 'owner', event: 'admin_login', result: 'ok',
    detail: { password: PLANTED.password, [PLANTED.sessionToken]: PLANTED.totpCode } });
  const err = new Error(`${PLANTED.password} /data/x`); err.code = 'ECONNREFUSED';
  const out = [];
  await run(['verify-audit'], { env: { BOT_SECRET: 's'.repeat(40), ADMIN_ORIGIN: 'http://10.49.39.144:8061', DB_HOST: 'h',
    DB_USER: 'u', DB_PASSWORD: PLANTED.password, DB_CA_FILE: '/data/ca.pem' }, out: l => out.push(l), log,
  makePool: () => ({ execute: async () => { throw err; }, end: async () => {} }) });
  assert.ok(text().includes('dropped detail key password'));
  assert.ok(text().includes('dropped detail key (unprintable key)'), 'a key that looks like data is not printed');
  assert.ok(text().includes('verify-audit failed'));
  assert.deepEqual(findLeaks(text() + out.join('\n')), []);
});

test('authService.js: lockout-summary and sign-out failure log lines carry no planted value (T062, T063)', async () => {
  const { createAuthService } = require('../../lib/authService');
  const { createSessionStore } = require('../../lib/sessions');
  const { createSecretBox } = require('../../lib/secretBox');
  const { log, text } = captureLog();
  const boom = async () => { throw Object.assign(new Error(`${PLANTED.password} ${PLANTED.sessionToken} /data/x`), { code: 'ECONNREFUSED' }); };
  const auth = createAuthService({ store: {}, audit: {}, transaction: boom, sessions: createSessionStore(),
    secretBox: createSecretBox('s'.repeat(40)), log });
  await auth.recordLockoutEnded({ scope: 'ip', refused: 3 });
  await auth.logout({ token: PLANTED.sessionToken, admin: { username: 'owner' }, ip: '10.0.0.5', ref: 'A-7KQ2MX' });
  assert.ok(text().includes('lockout summary could not be audited'));
  assert.ok(text().includes('sign-out could not be audited'));
  assert.deepEqual(findLeaks(text()), []);
});

// T078 / SC-007 / FR-039: the whole flow (sign-in, enrolment, every admin action, lockout) with planted values in the
// inputs. Every response body and header, every log line and every audit record is scanned.
test('full flow: no password, code, secret, token, hash, path or phone number reaches a response, header, log line or record', async () => {
  const { runFullFlow } = require('../helpers/fullFlow');
  const totp = require('../../lib/totp');
  const f = await runFullFlow();
  const secretB32 = totp.base32Encode(f.secret);
  const secretGrouped = f.manual.json.manualKey;
  const typed = [PLANTED.password, PLANTED.oneTimePassword, PLANTED.totpCode, PLANTED.sessionToken, PLANTED.phone, '60123456789',
    f.planted.RESET_OTP, f.planted.NEW_PASSWORD, f.planted.SECOND_PASSWORD];
  const records = JSON.stringify(f.env.records);
  const logs = f.cap.text();

  // Bodies: the secret appears only in the one enrolment response (FR-004); nothing typed ever comes back.
  for (const r of f.responses) {
    const allowed = r === f.manual ? ['totpSecretBase32'] : [];
    assert.deepEqual(findLeaks(r.text, { allow: allowed }), [], r.text.slice(0, 60));
    for (const s of typed) assert.ok(!r.text.includes(s), 'a typed value came back in a body');
    if (r !== f.manual) assert.ok(!r.text.includes(secretB32) && !r.text.includes(secretGrouped), 'the TOTP secret is in one response only');
    for (const t of f.tokens) assert.ok(!r.text.includes(t), 'a token is only ever in a cookie');
  }
  assert.ok(f.manual.text.includes(secretGrouped), 'the enrolment response does carry the key');

  // Headers: everything except the cookies that legitimately carry tokens.
  for (const r of f.responses) {
    const headers = Object.entries(r.headers).filter(([k]) => k !== 'set-cookie').map(([k, v]) => `${k}: ${v}`).join('\n');
    assert.deepEqual(findLeaks(headers), [], 'a header leaks');
    for (const s of [...typed, secretB32, ...f.tokens]) assert.ok(!headers.includes(s), 'a header carries a secret');
    for (const c of r.headers['set-cookie'] || []) assert.doesNotMatch(c, /scrypt|password|\/app\/|\/data\//i);
  }

  // Logs and audit records.
  for (const [name, text] of [['log', logs], ['records', records]]) {
    assert.deepEqual(findLeaks(text), [], name);
    for (const s of [...typed, secretB32, secretGrouped, ...f.tokens]) assert.ok(!text.includes(s), `${name} holds a secret`);
    assert.doesNotMatch(text, /scrypt\$|\/app\/|\/data\//, name);
  }
});

test('health, purge scheduler, recover-owner and admin-list log lines carry no planted value (T071, T068, T072, T057)', async () => {
  const { createApp, registerAdminRoutes } = require('../../lib/http');
  const { createPurgeScheduler } = require('../../lib/purgeScheduler');
  const { createFakeStore } = require('../helpers/fakeStore');
  const { run } = require('../../cli');
  const { listen, request, close } = require('../helpers/http');
  const { log, text } = captureLog();
  const boom = Object.assign(new Error(`${PLANTED.password} ${PLANTED.sessionToken} /data/x 10.49.39.144`), { code: 'ECONNREFUSED' });

  const app = createApp({ config: { adminOrigin: 'http://10.49.39.144:8061' }, log, ping: async () => { throw boom; } }, a => {
    const mw = { session: (req, res, next) => { req.admin = { id: 1, username: 'owner', role: 'owner' }; next(); } };
    registerAdminRoutes(a, { admins: { list: async () => { throw boom; } }, mw, log });
  });
  const server = await listen(app);
  try {
    assert.equal((await request(server, { path: '/healthz' })).status, 503);
    assert.equal((await request(server, { path: '/api/admins' })).status, 503);
  } finally { await close(server); }

  const failing = createPurgeScheduler({ store: createFakeStore({ settings: {} }), reader: null, purge: async () => { throw boom; }, log });
  await failing.runOnce();
  await createPurgeScheduler({ store: createFakeStore({ settings: { audit_retention_days: PLANTED.password } }), reader: null,
    purge: async () => 0, log }).runOnce();
  await createPurgeScheduler({ store: createFakeStore({ settings: {} }), reader: null, purge: async () => 0, log }).runOnce();

  const out = [];
  await run(['recover-owner', '--username', 'owner', '--reset', '2fa'], { env: { BOT_SECRET: 's'.repeat(40),
    ADMIN_ORIGIN: 'http://10.49.39.144:8061', DB_HOST: 'h', DB_USER: 'u', DB_PASSWORD: PLANTED.password, DB_CA_FILE: '/data/ca.pem' },
  out: l => out.push(l), log, makePool: () => ({ end: async () => {} }), store: { findByUsername: async () => { throw boom; } },
  audit: {}, makeTransaction: () => async () => { throw boom; } });

  for (const line of ['health check failed', 'admin list failed', 'audit purge failed', 'audit purge skipped', 'audit purge done', 'recover-owner failed']) {
    assert.ok(text().includes(line), line);
  }
  assert.deepEqual(findLeaks(text() + out.join('\n')), []);
  assert.doesNotMatch(text() + out.join('\n'), /10\.49\.39\.144:8061|ECONNREFUSED.*10\.49/);
});
