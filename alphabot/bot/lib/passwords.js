'use strict';
// Admin credentials (research R3; data-model.md admins.username, admins.password_hash).
// scrypt N=2^15, r=8, p=1; 16-byte salt; 64-byte key; stored as scrypt$15$8$1$<salt b64>$<key b64>.

const crypto = require('node:crypto');

const LOG_N = 15, R = 8, P = 1, KEY_LEN = 64, SALT_LEN = 16;
const MAXMEM = 64 * 1024 * 1024;
const MIN_LEN = 12, MAX_LEN = 128, MAX_VERIFY_INPUT = 1024;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

const KNOWN_DEFAULTS = Object.freeze([
  'admin', 'admin123', 'password', 'changeme', 'alphabot', 'password123', 'password1234',
  '123456789012', 'administrator', 'qwertyuiop123', 'letmein12345', 'welcome12345',
  'adminadmin123', 'changeme1234', 'alphabot1234', 'p@ssw0rd1234',
]);

const _stats = { scryptCalls: 0 };

function scrypt(password, salt, logN = LOG_N, r = R, p = P) {
  _stats.scryptCalls++;
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, KEY_LEN, { N: 2 ** logN, r, p, maxmem: MAXMEM },
      (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return null;
  const u = raw.toLowerCase();
  return USERNAME_RE.test(u) ? u : null;
}

// Returns null when the password is acceptable, otherwise a short reason code.
function policyError(password, { username } = {}) {
  if (typeof password !== 'string') return 'invalid';
  if (password.length < MIN_LEN) return 'too_short';
  if (password.length > MAX_LEN) return 'too_long';
  const lower = password.toLowerCase();
  if (username && lower === String(username).toLowerCase()) return 'is_username';
  if (KNOWN_DEFAULTS.includes(lower)) return 'common';
  return null;
}

async function hash(password) {
  const salt = crypto.randomBytes(SALT_LEN);
  const key = await scrypt(password, salt);
  return `scrypt$${LOG_N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

function parse(stored) {
  if (typeof stored !== 'string') return null;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [logN, r, p] = parts.slice(1, 4).map(Number);
  if (![logN, r, p].every(Number.isInteger) || logN < 10 || logN > 20 || r < 1 || r > 32 || p < 1 || p > 16) return null;
  const salt = Buffer.from(parts[4], 'base64');
  const key = Buffer.from(parts[5], 'base64');
  if (salt.length < 16 || key.length !== KEY_LEN) return null;
  return { logN, r, p, salt, key };
}

let dummy = null;
async function verifyDummy(password) {
  if (!dummy) dummy = parse(await hash('alphabot-dummy-password-for-timing'));
  const guess = typeof password === 'string' ? password.slice(0, MAX_VERIFY_INPUT) : '';
  await scrypt(guess, dummy.salt, dummy.logN, dummy.r, dummy.p);
  return false;
}

async function verify(password, stored) {
  const parsed = parse(stored);
  if (!parsed || typeof password !== 'string' || password.length > MAX_VERIFY_INPUT) {
    await verifyDummy(password);   // same cost either way, so timing doesn't reveal which check failed
    return false;
  }
  const key = await scrypt(password, parsed.salt, parsed.logN, parsed.r, parsed.p);
  return crypto.timingSafeEqual(key, parsed.key);
}

module.exports = { hash, verify, verifyDummy, policyError, normalizeUsername, KNOWN_DEFAULTS, _stats };
