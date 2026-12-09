'use strict';
// AlphaBot entry point:  node server.js
// Order: config (fails closed) -> MySQL pool -> owner bootstrap (FR-001, FR-002) -> HTTP on 5200 -> timers and the
// WhatsApp service (feature 002: reconnects when already linked). Shutdown stops WhatsApp before the pool closes.
// One instance only (constitution IV).

const { loadConfig, ConfigError } = require('./lib/config');
const { createPool, withTransaction, DbConfigError } = require('./lib/db');
const QRCode = require('qrcode');
const { createApp, authMiddleware, registerAuthRoutes, registerAdminRoutes, registerWaRoutes, registerRegistrationRoutes,
  registerRoleRoutes, registerUserRoutes, registerSettingsRoutes, registerTeamRoutes, registerTeamSendRoutes,
  registerCommandRoutes, registerMonitorRoutes } = require('./lib/http');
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
const { registrationStore } = require('./lib/registrationStore');
const { teamStore } = require('./lib/teamStore');
const { catalogStore } = require('./lib/gateway/catalogStore');
const { createWaService } = require('./lib/waService');
const { attachRegistrationFlows } = require('./lib/wa/flows');
const { createRoleService } = require('./lib/roleService');
const { createSettingsService } = require('./lib/settingsService');
const { createRetention } = require('./lib/retention');
const { createMonitor } = require('./lib/monitor');
const seedCommands = require('./seed/commands.json');

// Loaded only when not injected, so unit tests can run on the fake Baileys module.
const loadBaileys = () => require('@whiskeysockets/baileys');
const silentLogger = () => require('pino')({ level: 'silent' });

// store, audit and makeTransaction are injectable so unit tests can start the app on the in-memory fakes.
async function main({ env = process.env, log = createLogger(), makePool = createPool, listen = true,
  store = adminStore, audit = createAudit({ log }), makeTransaction = pool => fn => withTransaction(pool, fn),
  regStore = registrationStore, teamsStore = teamStore, commandStore = catalogStore, baileys = null, waLogger = null } = {}) {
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
  const retention = createRetention({ store: regStore, teamStore: teamsStore, audit, transaction, newRef });
  const scheduler = createPurgeScheduler({ store, reader: pool, purge, log, jobs: retention.jobs });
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

  const wa = createWaService({ authDir: config.wa.authDir, authRoot: config.wa.authRoot, baileys: baileys || loadBaileys(),
    qrcode: QRCode, logger: waLogger || silentLogger(), log, audit, transaction, store: regStore, reader: pool });
  const flows = attachRegistrationFlows({ wa, store: regStore, audit, transaction, reader: pool, log, teamStore: teamsStore,
    catalogStore: commandStore });
  const roles = createRoleService({ store: regStore, audit, transaction, reader: pool, log });
  const settings = createSettingsService({ store: regStore, audit, transaction, reader: pool, log, wa,
    members: flows.members, registrations: flows.registrations });

  // Feature 005: Activity, Audit, Overview and retention. Reads only the audit, through the monitor's one query module.
  const monitor = flows.health ? createMonitor({ reader: pool, view: flows.view, audit, transaction, wa, health: flows.health,
    scheduler, store, teamStore: teamsStore, catalogStore: commandStore, log }) : null;

  const app = createApp({ config, log, ping: () => pool.execute('SELECT 1') }, a => {
    const mw = authMiddleware({ auth, sessions, log, audit, transaction });
    registerAuthRoutes(a, { auth, mw });
    registerAdminRoutes(a, { admins, mw, log });
    registerWaRoutes(a, { wa, settings, mw, log });
    registerRegistrationRoutes(a, { registrations: flows.registrations, store: regStore, reader: pool, mw, log });
    registerRoleRoutes(a, { store: regStore, reader: pool, roles, mw, log });
    registerUserRoutes(a, { users: flows.users, teams: flows.teams, mw, log });
    registerTeamRoutes(a, { teams: flows.teams, mw, log });
    registerTeamSendRoutes(a, { sends: flows.teamSends, mw, log });
    registerSettingsRoutes(a, { settings, mw, log });
    if (flows.catalog) registerCommandRoutes(a, { catalog: flows.catalog, gateway: flows.gateway, mw, log });
    if (monitor) registerMonitorRoutes(a, { monitor, mw, log });
  });
  if (!listen) return { code: 0, app, pool, config, auth, sessions, lockout, scheduler, wa, flows };

  // Feature 004: the starting catalog, once per seed version. It grants nothing; an admin does that on the dashboard.
  if (flows.catalog) await flows.catalog.seed(seedCommands, { upstreamHost: config.upstreamHost });

  sessions.start();
  lockout.start();
  scheduler.start();   // first purge 5 min after start, then every 24 h (FR-032)

  const server = await new Promise(resolve => {
    const s = app.listen(config.port, () => resolve(s));
  });
  log.info(`admin page listening on container port ${config.port}`);
  wa.start();
  flows.start();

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
    Promise.resolve().then(() => flows.stop()).then(() => wa.stop()).then(() => flows.idle()).catch(() => {}).finally(() => {
      server.close(() => {
        Promise.resolve(pool.end()).catch(() => {}).finally(() => process.exit(0));
      });
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  return { code: 0, app, pool, config, server, wa };
}

if (require.main === module) {
  main().then(({ code }) => { if (code) process.exitCode = code; }, () => {
    console.error('[alphabot] ERROR refusing to start: unexpected error');
    process.exitCode = 1;
  });
}

module.exports = { main };
