'use strict';
// Operator commands, run inside the running container with its app-account environment (contracts/operator.md §4):
//
//   sudo docker compose exec alphabot node cli.js verify-audit                                   [OPERATOR]
//   sudo docker compose exec alphabot node cli.js recover-owner --username <u> --reset 2fa|password   [OPERATOR]
//   sudo docker compose exec alphabot node cli.js set-flag allow_iface 0|1                       [OPERATOR]
//   sudo docker compose exec alphabot node cli.js db-tls                                         [OPERATOR]
//
// verify-audit walks the whole audit chain (FR-036). recover-owner is the way back in when the only owner loses
// their authenticator or password (FR-040). set-flag turns the interface-name commands on or off (feature 004, FR-015a,
// constitution v1.2.0): the dashboard has no switch, and the running bot sees the change within 60 s. Output is only the lines in the contract, or a generic error with a
// ref; never a credential, host, path or secret.

const { loadConfig, ConfigError } = require('./lib/config');
const { createPool, withTransaction, DbConfigError } = require('./lib/db');
const { verifyAll, createAudit } = require('./lib/audit');
const { adminStore } = require('./lib/adminStore');
const { catalogStore } = require('./lib/gateway/catalogStore');
const passwords = require('./lib/passwords');
const { OTP_TTL_MS } = require('./lib/adminService');
const { newRef } = require('./lib/requestRef');
const { createLogger } = require('./lib/log');

const USAGE = 'usage: node cli.js verify-audit | recover-owner --username <name> --reset 2fa|password | set-flag allow_iface 0|1 | db-tls';

async function verifyAudit({ env, out, log, makePool }) {
  let pool;
  try {
    pool = makePool(loadConfig(env).db);
  } catch (err) {
    if (err instanceof ConfigError || err instanceof DbConfigError) { out(`error: ${err.message}`); return 1; }
    throw err;
  }
  try {
    const result = await verifyAll(pool);
    if (result.status === 'intact') {
      out(`intact (${result.rows} records)`);
      return 0;
    }
    out(`broken at record ${result.firstBadId} (${result.reason})`);
    return 1;
  } catch (err) {
    const ref = newRef();
    log.error(`verify-audit failed (${err.code || err.name})`, ref);
    out(`error: could not read the audit log (ref ${ref})`);
    return 1;
  } finally {
    await Promise.resolve(pool.end()).catch(() => {});
  }
}

// Reads one line with the terminal's echo off. Needs a real terminal: a pipe would leave the secret in shell history
// or process lists, so it is refused.
function readHidden(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve, reject) => {
    if (!input.isTTY || typeof input.setRawMode !== 'function') { reject(new Error('no terminal')); return; }
    output.write(question);
    let value = '';
    const done = fn => { input.setRawMode(false); input.pause(); input.removeListener('data', onData); output.write('\n'); fn(); };
    const onData = chunk => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done(() => resolve(value));
        if (ch === '\u0003') return done(() => reject(new Error('cancelled')));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}

// --username <u> --reset 2fa|password, in that order or the reverse; anything else is a usage error.
function parseRecoverArgs(args) {
  const out = {};
  if (args.length !== 4) return null;
  for (let i = 0; i < 4; i += 2) {
    if (args[i] === '--username' && out.username === undefined) out.username = args[i + 1];
    else if (args[i] === '--reset' && out.reset === undefined) out.reset = args[i + 1];
    else return null;
  }
  return ['2fa', 'password'].includes(out.reset) && out.username ? out : null;
}

async function recoverOwner({ args, env, out, log, makePool, store, audit, makeTransaction, prompt, now }) {
  const parsed = parseRecoverArgs(args);
  if (!parsed) { out(USAGE); return 1; }
  let pool;
  try {
    pool = makePool(loadConfig(env).db);
  } catch (err) {
    if (err instanceof ConfigError || err instanceof DbConfigError) { out(`error: ${err.message}`); return 1; }
    throw err;
  }
  const ref = newRef();
  const transaction = makeTransaction(pool);
  const record = (tx, event, target, result) => audit.append(tx, { request_id: ref, actor_type: 'system', actor_id: 'system',
    event, target, result, detail: { via: 'cli' } });
  const event = parsed.reset === '2fa' ? '2fa_reset' : 'password_reset';
  try {
    const uname = passwords.normalizeUsername(parsed.username);
    const admin = uname ? await store.findByUsername(pool, uname) : null;
    if (!admin || admin.role !== 'owner' || admin.status !== 'active') {
      try { await transaction(tx => record(tx, event, uname, 'denied')); } catch { /* the refusal itself still stands */ }
      out('refused: not an active owner');
      return 1;
    }

    let fields;
    if (parsed.reset === '2fa') {
      fields = { totp_secret_enc: null, totp_last_step: null };
    } else {
      const first = await prompt('New one-time password: ');
      const second = await prompt('Type it again: ');
      if (first !== second) { out('refused: the two entries differ'); return 1; }
      if (passwords.policyError(first, { username: admin.username })) {
        out('refused: the password must be 12 to 128 characters, not the username, not a common default');
        return 1;
      }
      fields = { password_hash: await passwords.hash(first), must_change_password: true, otp_expires_at: new Date(now() + OTP_TTL_MS) };
    }

    const changed = await transaction(async tx => {
      const fresh = await store.findById(tx, admin.id);
      if (!fresh || fresh.role !== 'owner' || fresh.status !== 'active') return false;
      await store.updateAdmin(tx, admin.id, fields, new Date(now()));
      await store.bumpSessionVersion(tx, admin.id, new Date(now()));   // their dashboard sessions end on the next request
      await record(tx, event, admin.username, 'ok');
      return true;
    });
    if (!changed) { out('refused: not an active owner'); return 1; }
    out(parsed.reset === '2fa'
      ? `done: ${admin.username} must enrol a new authenticator at next sign-in`
      : `done: give ${admin.username} the one-time password you typed; it expires in 72 h`);
    return 0;
  } catch (err) {
    if (err && (err.message === 'no terminal' || err.message === 'cancelled')) {
      out(err.message === 'no terminal' ? 'error: run this in a terminal (docker compose exec without -T)' : 'cancelled');
      return 1;
    }
    log.error(`recover-owner failed (${(err && (err.code || err.name)) || 'unknown'})`, ref);
    out(`error: could not recover the owner (ref ${ref})`);
    return 1;
  } finally {
    await Promise.resolve(pool.end()).catch(() => {});
  }
}

// The only setting this command can change, and only to 0 or 1. One system setting_changed record.
async function setFlag({ args, env, out, log, makePool, commandStore, audit, makeTransaction, now }) {
  if (args.length !== 2 || args[0] !== 'allow_iface' || !['0', '1'].includes(args[1])) { out(USAGE); return 1; }
  let pool;
  try {
    pool = makePool(loadConfig(env).db);
  } catch (err) {
    if (err instanceof ConfigError || err instanceof DbConfigError) { out(`error: ${err.message}`); return 1; }
    throw err;
  }
  const ref = newRef();
  const value = args[1] === '1';
  try {
    const changed = await makeTransaction(pool)(async tx => {
      const current = (await commandStore.getSettings(tx, { forUpdate: true })).allowIface;
      if (current === value) return false;
      await commandStore.setSetting(tx, 'allowIface', value, new Date(now()));
      await audit.append(tx, { request_id: ref, actor_type: 'system', actor_id: 'system', event: 'setting_changed', target: 'allow_iface',
        result: 'ok', detail: { from: current ? '1' : '0', to: value ? '1' : '0' } });
      return true;
    });
    out(changed ? `done: allow_iface is ${args[1]} (the running bot sees it within 60 s)` : `no change: allow_iface is already ${args[1]}`);
    return 0;
  } catch (err) {
    log.error(`set-flag failed (${(err && (err.code || err.name)) || 'unknown'})`, ref);
    out(`error: could not change the flag (ref ${ref})`);
    return 1;
  } finally {
    await Promise.resolve(pool.end()).catch(() => {});
  }
}

// Feature 005 (research M15): whether the app account's own connection to MySQL is encrypted. Reads one status value and
// writes nothing. Prints only the cipher name, or "not encrypted" (exit 1): never a host, user or address.
async function dbTls({ env, out, log, makePool }) {
  let pool;
  try {
    pool = makePool(loadConfig(env).db);
  } catch (err) {
    if (err instanceof ConfigError || err instanceof DbConfigError) { out(`error: ${err.message}`); return 1; }
    throw err;
  }
  try {
    const [rows] = await pool.execute("SHOW STATUS LIKE 'Ssl_cipher'");
    const cipher = rows && rows[0] ? String(rows[0].Value || rows[0].value || '') : '';
    if (/^[A-Za-z0-9_-]{1,64}$/.test(cipher)) { out(`encrypted (${cipher})`); return 0; }
    out('not encrypted');
    return 1;
  } catch (err) {
    const ref = newRef();
    log.error(`db-tls failed (${(err && (err.code || err.name)) || 'unknown'})`, ref);
    out(`error: could not read the connection status (ref ${ref})`);
    return 1;
  } finally {
    await Promise.resolve(pool.end()).catch(() => {});
  }
}

async function run(argv, { env = process.env, out = line => console.log(line), log = createLogger(), makePool = createPool,
  store = adminStore, audit = createAudit({ log }), makeTransaction = pool => fn => withTransaction(pool, fn),
  prompt = readHidden, now = Date.now, commandStore = catalogStore } = {}) {
  const [command, ...rest] = argv;
  if (command === 'verify-audit' && rest.length === 0) return verifyAudit({ env, out, log, makePool });
  if (command === 'recover-owner') return recoverOwner({ args: rest, env, out, log, makePool, store, audit, makeTransaction, prompt, now });
  if (command === 'db-tls' && rest.length === 0) return dbTls({ env, out, log, makePool });
  if (command === 'set-flag') return setFlag({ args: rest, env, out, log, makePool, commandStore, audit, makeTransaction, now });
  out(USAGE);
  return 1;
}

if (require.main === module) {
  run(process.argv.slice(2)).then(code => { process.exitCode = code; },
    () => { console.log('error: failed'); process.exitCode = 1; });
}

module.exports = { run };
