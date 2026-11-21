'use strict';
// AlphaBot entry point:  node server.js
// Order: config (fails closed) -> MySQL pool -> owner bootstrap (FR-001, FR-002) -> HTTP on 5200. The purge and
// lockout timers (T062, T068) are added by later tasks. One instance only (constitution IV).

const { loadConfig, ConfigError } = require('./lib/config');
const { createPool, withTransaction, DbConfigError } = require('./lib/db');
const { createApp, authMiddleware, registerAuthRoutes, registerAdminRoutes } = require('./lib/http');
const { createLogger } = require('./lib/log');
const { adminStore } = require('./lib/adminStore');
const { createAudit, purge } = require('./lib/audit');
const { createPurgeScheduler } = require('./lib/purgeScheduler');
const { createAuthService } = require('./lib/authService');
const { createAdminService } = require('./lib/adminService');
const { createLockout } = require('./lib/lockout');
const { createSessionStore } = require('./lib/sessions');
const { createSecretBox } = require('./lib/secretBox');
const { newRef } = require('./lib/requestRef');

// store, audit and makeTransaction are injectable so unit tests can start the app on the in-memory fakes.
async function main({ env = process.env, log = createLogger(), makePool = createPool, listen = true,
  store = adminStore, audit = createAudit({ log }), makeTransaction = pool => fn => withTransaction(pool, fn) } = {}) {
  let config;
  try {
    config = loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) { log.error(`refusing to start: ${err.message}`); return { code: 1 }; }
    throw err;
  }

  let pool;
  try {
    pool = makePool(config.db);
  } catch (err) {
    if (err instanceof DbConfigError) { log.error(`refusing to start: ${err.message}`); return { code: 1 }; }
    throw err;
  }

  const sessions = createSessionStore();
  const transaction = makeTransaction(pool);
  let auth;
  const lockout = createLockout({ onEnded: info => auth.recordLockoutEnded(info) });   // R9: one summary record per lockout
  auth = createAuthService({ store, audit, transaction, reader: pool, sessions, lockout,
    secretBox: createSecretBox(config.botSecret), log });
  const scheduler = createPurgeScheduler({ store, reader: pool, purge, log });
  const admins = createAdminService({ store, audit, transaction, reader: pool, sessions, log });

  // FR-001/FR-002: creates the owner only when no admin exists. Weak or missing settings, or a failed audit
  // write, create nothing and stop the start (spec Edge Cases). The log names the setting, never its value.
  try {
    const { created } = await auth.bootstrapIfEmpty(env, newRef());
    if (created) log.info('owner account created from the bootstrap settings');
  } catch (err) {
    if (err instanceof ConfigError) log.error(`refusing to start: ${err.message}`);
    else log.error(`refusing to start: owner bootstrap failed (${err.code || err.name})`);
    await Promise.resolve(pool.end()).catch(() => {});
    return { code: 1 };
  }

  const app = createApp({ config, log, ping: () => pool.execute('SELECT 1') }, a => {
    const mw = authMiddleware({ auth, sessions, log });
    registerAuthRoutes(a, { auth, mw });
    registerAdminRoutes(a, { admins, mw, log });
  });
  if (!listen) return { code: 0, app, pool, config, auth, sessions, lockout, scheduler };

  sessions.start();
  lockout.start();
  scheduler.start();   // first purge 5 min after start, then every 24 h (FR-032)

  const server = await new Promise(resolve => {
    const s = app.listen(config.port, () => resolve(s));
  });
  log.info(`admin page listening on container port ${config.port}`);

  let stopping = false;
  const shutdown = signal => {
    if (stopping) return;
    stopping = true;
    log.info(`${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    sessions.stop();
    lockout.stop();
    scheduler.stop();
    server.close(() => {
      Promise.resolve(pool.end()).catch(() => {}).finally(() => process.exit(0));
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  return { code: 0, app, pool, config, server };
}

if (require.main === module) {
  main().then(({ code }) => { if (code) process.exitCode = code; }, () => {
    console.error('[alphabot] ERROR refusing to start: unexpected error');
    process.exitCode = 1;
  });
}

module.exports = { main };
