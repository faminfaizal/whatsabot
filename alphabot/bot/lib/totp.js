'use strict';
// RFC 6238 TOTP with node:crypto (research R4): HMAC-SHA1, 6 digits, 30 s steps, T0 = 0.
// A code is accepted for steps t-1, t and t+1, and only if the step is later than the admin's last accepted
// step (stored on admins.totp_last_step, so a used code stays refused after a restart).

const crypto = require('node:crypto');

const STEP_SECONDS = 30;
const DIGITS = 6;
const ISSUER = 'AlphaBot';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[\s=]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error('base32: invalid character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function generateSecret() { return crypto.randomBytes(20); }

function stepAt(nowMs) { return Math.floor(nowMs / 1000 / STEP_SECONDS); }

function codeAt(secret, step, digits = DIGITS) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

// Returns the earliest accepted step greater than lastStep, or null.
function match(secret, code, nowMs, lastStep) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const t = stepAt(nowMs);
  const given = Buffer.from(code);
  let found = null;
  for (const s of [t - 1, t, t + 1]) {
    // compare every candidate, so timing doesn't depend on which step matched
    const ok = crypto.timingSafeEqual(Buffer.from(codeAt(secret, s)), given);
    if (ok && found === null && (lastStep === null || lastStep === undefined || s > lastStep)) found = s;
  }
  return found;
}

function groupKey(b32) { return b32.replace(/(.{4})(?=.)/g, '$1 '); }

function otpauthUri({ account, secret }) {
  return `otpauth://totp/${ISSUER}:${encodeURIComponent(account)}?secret=${base32Encode(secret)}`
    + `&issuer=${ISSUER}&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

module.exports = { base32Encode, base32Decode, generateSecret, stepAt, codeAt, match, groupKey, otpauthUri, ISSUER };
