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
