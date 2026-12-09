'use strict';
// Filter parsing for Activity, Audit and export (feature 005; contracts/admin-api.md "Filters"). Every value is checked
// against a strict pattern or list here, so nothing unchecked ever reaches SQL. parseFilters returns { ok: true, filters }
// or { ok: false } (the route answers 400).

const { EVENTS } = require('../audit');
const { normalizeUsername } = require('../passwords');
const { isAnyRef } = require('../requestRef');
const { dayStart } = require('../gateway/ratelimit');

const DAY_MS = 24 * 60 * 60_000;
const MALAYSIA_NOON_UTC_HOUR = 4;   // 12:00 Malaysia (UTC+8) is 04:00 UTC, always inside that Malaysia day
const RESULTS = new Set(['ok', 'denied', 'error', 'rate_limited']);
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ACTOR_REF_RES = [/^U-\d{1,9}$/, /^RG-\d{4,9}$/, /^AP-\d{1,9}$/];
const TARGET_RE = /^[A-Za-z0-9._:@-]{1,64}$/;
const COMMAND_RE = /^[A-Z0-9 _-]{1,64}$/;
const BEFORE_RE = /^[1-9][0-9]{0,18}$/;
// The safe forms a target filter may take in an export's audit record (research M6, data-model.md audit_exported).
const SAFE_TARGET_REF_RE = /^(U|RG|AP|T|C|UP)-\d{1,9}$/;
const SAFE_TARGET_KEY_RE = /^[a-z_]{1,40}$/;

// A Malaysia calendar date to the UTC millisecond its Malaysia day starts at, or null when it isn't a real date.
function malaysiaDayStart(text) {
  const m = DATE_RE.exec(text);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const noon = Date.UTC(y, mo - 1, d, MALAYSIA_NOON_UTC_HOUR);
  const check = new Date(noon);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return dayStart(noon);
}

function parseActor(raw) {
  const upper = raw.toUpperCase();
  if (ACTOR_REF_RES.some(re => re.test(upper))) return upper;
  const lower = raw.toLowerCase();
  if (lower === 'system' || raw === '-') return lower;
  return normalizeUsername(raw);   // an admin username, lower-cased by the helper's rule
}

const RULES = {
  actor: raw => parseActor(raw),
  event: raw => (Object.prototype.hasOwnProperty.call(EVENTS, raw) ? raw : null),
  result: raw => (RESULTS.has(raw) ? raw : null),
  target: raw => (TARGET_RE.test(raw) ? raw : null),
  ref: raw => {
    const upper = raw.toUpperCase();
    return upper === 'PURGE' || isAnyRef(upper) ? upper : null;
  },
  command: raw => {
    const upper = raw.toUpperCase();
    return COMMAND_RE.test(upper) ? upper : null;
  },
  before: raw => (BEFORE_RE.test(raw) ? raw : null),
};

// query: the parsed query string (or body) object. allow: the parameter names this route accepts.
// `user` is the Activity tab's name for `actor`. Empty values count as absent; a repeated parameter (an array) is refused.
function parseFilters(query, { allow }) {
  const q = query && typeof query === 'object' ? query : {};
  const filters = { actor: null, event: null, result: null, target: null, ref: null, command: null, before: null,
    from: null, to: null, fromTs: null, toTs: null };
  const take = name => {
    const v = q[name];
    if (v === undefined || v === null || v === '') return undefined;
    return typeof v === 'string' ? v : false;
  };

  for (const name of allow) {
    const key = name === 'user' ? 'actor' : name;
    if (name === 'from' || name === 'to') continue;
    const raw = take(name);
    if (raw === undefined) continue;
    if (raw === false || !RULES[key]) return { ok: false };
    const value = RULES[key](raw);
    if (value === null) return { ok: false };
    filters[key] = value;
  }

  if (allow.includes('from') || allow.includes('to')) {
    const from = allow.includes('from') ? take('from') : undefined;
    const to = allow.includes('to') ? take('to') : undefined;
    if (from === false || to === false) return { ok: false };
    const fromMs = from === undefined ? null : malaysiaDayStart(from);
    const toMs = to === undefined ? null : malaysiaDayStart(to);
    if ((from !== undefined && fromMs === null) || (to !== undefined && toMs === null)) return { ok: false };
    if (fromMs !== null && toMs !== null && fromMs > toMs) return { ok: false };
    if (fromMs !== null) { filters.from = from; filters.fromTs = new Date(fromMs); }
    if (toMs !== null) { filters.to = to; filters.toTs = new Date(toMs + DAY_MS); }   // exclusive end: the day after `to`
  }
  return { ok: true, filters };
}

// The filters in the only forms an `audit_exported` record may hold (constitution V, VII). Nothing typed freely is kept:
// a target that is not a ref or a setting key is recorded as the word `other`.
function filtersForAudit(filters) {
  const out = {};
  for (const k of ['from', 'to', 'actor', 'event', 'result', 'ref']) if (filters[k]) out[k] = filters[k];
  if (filters.target) {
    out.target = SAFE_TARGET_REF_RE.test(filters.target) || SAFE_TARGET_KEY_RE.test(filters.target) ? filters.target : 'other';
  }
  return out;
}

module.exports = { parseFilters, filtersForAudit, malaysiaDayStart };
