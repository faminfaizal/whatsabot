'use strict';
// Environment parsing (data-model.md "Env"; spec FR-002). Error messages name the setting, never its value.
// loadConfig() runs on every start. bootstrapSettings() runs only when the admins table is empty.

const path = require('node:path');
const { policyError, normalizeUsername } = require('./passwords');
const upstreamUrl = require('./gateway/upstreamUrl');

class ConfigError extends Error {}

function required(env, name) {
  const v = env[name];
  if (typeof v !== 'string' || v.trim() === '') throw new ConfigError(`${name} must be set`);
  return v;
}

function parseOrigin(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new ConfigError('ADMIN_ORIGIN must be an http(s) origin such as http://host:port'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== raw) {
    throw new ConfigError('ADMIN_ORIGIN must be an http(s) origin such as http://host:port, with no path or trailing slash');
  }
  return url.origin;
}

function loadConfig(env = process.env) {
  const botSecret = required(env, 'BOT_SECRET');
  if (Buffer.byteLength(botSecret, 'utf8') < 32) throw new ConfigError('BOT_SECRET must be at least 32 bytes');

  const adminOrigin = parseOrigin(required(env, 'ADMIN_ORIGIN'));

  const portRaw = env.DB_PORT === undefined || env.DB_PORT === '' ? '3306' : env.DB_PORT;
  const dbPort = Number(portRaw);
  if (!Number.isInteger(dbPort) || dbPort < 1 || dbPort > 65535) throw new ConfigError('DB_PORT must be a port number');

  // Feature 002: the WhatsApp login folder (volume alphabot_data). Deleted only inside its parent (lesson 5).
  const authDir = env.WA_AUTH_DIR === undefined || env.WA_AUTH_DIR === '' ? '/data/auth' : env.WA_AUTH_DIR;
  if (!path.isAbsolute(authDir) || path.resolve(authDir) === path.parse(authDir).root || path.dirname(path.resolve(authDir)) === path.parse(authDir).root) {
    throw new ConfigError('WA_AUTH_DIR must be an absolute folder at least two levels deep, such as /data/auth');
  }

  // Feature 004: the host the seeded upstreams use (their ports are fixed). A private IPv4 address only.
  const upstreamHost = env.UPSTREAM_HOST === undefined || env.UPSTREAM_HOST === '' ? '10.49.39.144' : env.UPSTREAM_HOST;
  if (!upstreamUrl.parse(`http://${upstreamHost}:5505`).ok) throw new ConfigError('UPSTREAM_HOST must be a private IPv4 address');

  return {
    port: 5200,
    upstreamHost,
    wa: { authDir: path.resolve(authDir), authRoot: path.dirname(path.resolve(authDir)) },
    botSecret,
    adminOrigin,
    db: {
      host: required(env, 'DB_HOST'),
      port: dbPort,
      user: required(env, 'DB_USER'),
      password: required(env, 'DB_PASSWORD'),
      caFile: required(env, 'DB_CA_FILE'),
    },
  };
}

function bootstrapSettings(env = process.env) {
  const username = normalizeUsername(env.BOT_ADMIN_USER);
  if (!username) throw new ConfigError('BOT_ADMIN_USER must be set: 3 to 32 characters, letters, digits, dot, dash or underscore');
  const password = env.BOT_ADMIN_PASSWORD;
  const problem = policyError(password, { username });
  if (problem) {
    throw new ConfigError(problem === 'invalid'
      ? 'BOT_ADMIN_PASSWORD must be set'
      : 'BOT_ADMIN_PASSWORD is too weak: 12 to 128 characters, not the username, not a common default');
  }
  return { username, password };
}

module.exports = { loadConfig, bootstrapSettings, ConfigError };
