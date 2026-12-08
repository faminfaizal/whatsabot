'use strict';
// Request refs (research R12): "A-" + 6 Crockford base32 characters from a CSPRNG (30 bits).
// Shown in admin error messages, written to audit_log.request_id, and logged instead of content.
// "W-" refs mark WhatsApp work (feature 002, research W12): registration, approvals, link events. "Q-" refs belong to
// WhatsApp queries (constitution II) in a later feature.

const crypto = require('node:crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // Crockford: no I, L, O, U
const ADMIN_REF_RE = /^A-[0-9A-HJKMNP-TV-Z]{6}$/;
const ANY_REF_RE = /^[AQW]-[0-9A-HJKMNP-TV-Z]{6}$/;
const PREFIXES = new Set(['A', 'Q', 'W']);

function newRef(prefix = 'A') {
  if (!PREFIXES.has(prefix)) throw new TypeError('newRef: unknown prefix');
  let s = '';
  for (let i = 0; i < 6; i++) s += ALPHABET[crypto.randomInt(32)];
  return `${prefix}-${s}`;
}

function isRef(value) {
  return typeof value === 'string' && ADMIN_REF_RE.test(value);
}

// Any ref this app issues: A- (dashboard), W- (WhatsApp), Q- (queries, later).
function isAnyRef(value) {
  return typeof value === 'string' && ANY_REF_RE.test(value);
}

module.exports = { newRef, isRef, isAnyRef };
