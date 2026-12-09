'use strict';
// Command parameters (feature 004, research G3; constitution II). Two jobs:
//
//   parseSpec(params, placeholders)   checks the `params` array an admin saved (data-model.md commands.params) and
//                                     returns it normalised, or { ok: false, why }
//   validateValue(param, raw, ctx)    checks one value a user typed → { ok: true, value } with the CANONICAL value (the
//                                     spelling of the list entry, digits without leading zeros, the rebuilt interface
//                                     name), or { ok: false, why: 'bad_value' | 'unknown_value' | 'iface_off' |
//                                     'list_unavailable', suggestions? }
//
// Types: `list` (a fixed list, a named value list or an endpoint list; case-insensitive match, the listed spelling is
// what is sent), `int` (whole number in a range), `name` (a preset pattern, never an admin-written regex) and `iface`
// (an interface name; the one type allowed to contain `/`, constitution v1.2.0, and only as an encoded query value).
// Every value first passes the same pre-check: no `..`, `/`, `\`, `%`, `?`, `#`, whitespace or control characters,
// 1 to 64 characters. `iface` has its own stricter pre-check and then a strict pattern; the gateway REBUILDS the text
// from the parsed parts, so the raw input is never used.

const MAX_PARAMS = 6;
const MAX_VALUE_LEN = 64;
const MAX_IFACE_LEN = 80;
const MAX_FIXED_VALUES = 200;
const TYPES = Object.freeze(['list', 'int', 'name', 'iface']);
const PRESETS = Object.freeze({
  word: /^[A-Za-z0-9_-]{1,40}$/,
  host: /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,62}[A-Za-z0-9])?$/,
});
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,29}$/;
const LABEL_RE = /^[^\u0000-\u001f\u007f]{1,40}$/;
const LIST_VALUE_RE = /^[A-Za-z0-9._-]{1,64}$/;

// The characters no value may carry, `/` included (the interface type has its own set below).
const BAD_CHARS = /[\/\\%?#\s\u0000-\u001f\u007f-\u009f]/;

function precheck(raw, maxLen = MAX_VALUE_LEN) {
  if (typeof raw !== 'string' || raw.length < 1 || raw.length > maxLen) return false;
  if (raw.includes('..') || BAD_CHARS.test(raw)) return false;
  return true;
}

// Interface names: Huawei style (name + numbers, optional sub-interface) as the Metro upstream publishes it, or Nokia
// `1/1/1`. Parsed into parts and rebuilt (research G3).
const IFACE_CHARS_BAD = /[\\%?#\s\u0000-\u001f\u007f-\u009f]/;
const HUAWEI_IFACE = /^((?:\d{1,3})?[A-Za-z][A-Za-z0-9-]*?)(\d{1,6}(?:\/\d{1,6}){0,7})(?:\.(\d{1,6}))?$/;
const NOKIA_IFACE = /^(\d{1,6}(?:\/\d{1,6}){2,3})$/;

function parseIface(raw) {
  if (typeof raw !== 'string' || raw.length < 1 || raw.length > MAX_IFACE_LEN) return null;
  if (raw.includes('..') || raw.includes('//') || raw.startsWith('/') || raw.endsWith('/') || IFACE_CHARS_BAD.test(raw)) return null;
  let m = HUAWEI_IFACE.exec(raw);
  if (m) return { name: m[1], numbers: m[2].split('/'), sub: m[3] || null };
  m = NOKIA_IFACE.exec(raw);
  if (m) return { name: '', numbers: m[1].split('/'), sub: null };
  return null;
}
const rebuildIface = p => `${p.name}${p.numbers.join('/')}${p.sub ? `.${p.sub}` : ''}`;

// Edit distance between lower-cased strings, for "did you mean".
function distance(a, b) {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const row = [i];
    for (let j = 1; j <= t.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[t.length];
}

// Up to `n` list entries closest to `value` (research G7, US7); an entry far from it is not a suggestion.
function closest(value, list, n = 5) {
  const limit = Math.max(3, Math.ceil(String(value).length / 2));
  return list
    .map(entry => ({ entry, d: distance(String(value), entry) }))
    .filter(x => x.d <= limit)
    .sort((a, b) => a.d - b.d || (a.entry < b.entry ? -1 : 1))
    .slice(0, n)
    .map(x => x.entry);
}

// ctx: { allowIface: boolean, listValues: string[] | null }
function validateValue(param, raw, ctx = {}) {
  const bad = { ok: false, why: 'bad_value' };
  switch (param.type) {
    case 'int': {
      if (!precheck(raw, 9) || !/^\d{1,9}$/.test(raw)) return bad;
      const n = Number(raw);
      const min = Number.isInteger(param.min) ? param.min : 0;
      const max = Number.isInteger(param.max) ? param.max : 1_000_000;
      return n >= min && n <= max ? { ok: true, value: String(n) } : bad;
    }
    case 'name': {
      if (!precheck(raw, Math.min(param.maxLength || MAX_VALUE_LEN, MAX_VALUE_LEN))) return bad;
      return PRESETS[param.preset || 'word'].test(raw) ? { ok: true, value: raw } : bad;
    }
    case 'iface': {
      if (!ctx.allowIface) return { ok: false, why: 'iface_off' };
      const parts = parseIface(raw);
      return parts ? { ok: true, value: rebuildIface(parts) } : bad;
    }
    case 'list': {
      if (!precheck(raw, Math.min(param.maxLength || MAX_VALUE_LEN, MAX_VALUE_LEN))) return bad;
      if (!Array.isArray(ctx.listValues)) return { ok: false, why: 'list_unavailable' };
      const found = ctx.listValues.find(v => v.toLowerCase() === raw.toLowerCase());
      return found ? { ok: true, value: found } : { ok: false, why: 'unknown_value', suggestions: closest(raw, ctx.listValues) };
    }
    default:
      return bad;
  }
}

const hasOnly = (obj, keys) => Object.keys(obj).every(k => keys.includes(k));
const isId = n => Number.isSafeInteger(n) && n > 0;

function parseSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  if (source.kind === 'fixed' && hasOnly(source, ['kind', 'values'])) {
    const v = source.values;
    if (!Array.isArray(v) || !v.length || v.length > MAX_FIXED_VALUES || !v.every(x => typeof x === 'string' && LIST_VALUE_RE.test(x))) return null;
    return { kind: 'fixed', values: [...new Set(v)] };
  }
  if (source.kind === 'list' && hasOnly(source, ['kind', 'listId']) && isId(source.listId)) return { kind: 'list', listId: source.listId };
  if (source.kind === 'endpoint' && hasOnly(source, ['kind', 'path', 'field'])) {
    if (typeof source.path !== 'string' || !/^\/[A-Za-z0-9._\/-]{1,200}$/.test(source.path) || source.path.includes('..') || source.path.includes('//')) return null;
    if (source.field !== undefined && !(typeof source.field === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,29}$/.test(source.field))) return null;
    return source.field === undefined ? { kind: 'endpoint', path: source.path } : { kind: 'endpoint', path: source.path, field: source.field };
  }
  return null;
}

// placeholders: the names of the {placeholders} in the command's path template. → { ok: true, params } | { ok: false, why }
function parseSpec(params, placeholders = []) {
  const invalid = why => ({ ok: false, why });
  if (!Array.isArray(params) || params.length > MAX_PARAMS) return invalid('params');
  const out = [];
  const names = new Set();
  let devices = 0;
  for (const p of params) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return invalid('params');
    if (!hasOnly(p, ['name', 'in', 'type', 'maxLength', 'min', 'max', 'preset', 'source', 'device', 'label_en', 'label_ms'])) return invalid('params');
    if (typeof p.name !== 'string' || !NAME_RE.test(p.name) || names.has(p.name)) return invalid('name');
    if (p.in !== 'path' && p.in !== 'query') return invalid('in');
    if (!TYPES.includes(p.type)) return invalid('type');
    if (p.type === 'iface' && p.in !== 'query') return invalid('iface_in_path');
    if (typeof p.label_en !== 'string' || !LABEL_RE.test(p.label_en) || typeof p.label_ms !== 'string' || !LABEL_RE.test(p.label_ms)) return invalid('label');
    const q = { name: p.name, in: p.in, type: p.type, label_en: p.label_en, label_ms: p.label_ms };
    if (p.maxLength !== undefined) {
      if (!Number.isInteger(p.maxLength) || p.maxLength < 1 || p.maxLength > MAX_VALUE_LEN) return invalid('maxLength');
      q.maxLength = p.maxLength;
    }
    if (p.type === 'int') {
      for (const k of ['min', 'max']) {
        if (p[k] === undefined) continue;
        if (!Number.isInteger(p[k]) || p[k] < 0 || p[k] > 999_999_999) return invalid(k);
        q[k] = p[k];
      }
      if (q.min !== undefined && q.max !== undefined && q.min > q.max) return invalid('min');
    }
    if (p.type === 'name') {
      const preset = p.preset === undefined ? 'word' : p.preset;
      if (!Object.prototype.hasOwnProperty.call(PRESETS, preset)) return invalid('preset');
      q.preset = preset;
    }
    if (p.type === 'list') {
      const source = parseSource(p.source);
      if (!source) return invalid('source');
      q.source = source;
    } else if (p.source !== undefined) {
      return invalid('source');
    }
    if (p.device !== undefined) {
      if (typeof p.device !== 'boolean') return invalid('device');
      if (p.device) { devices += 1; q.device = true; }
    }
    names.add(p.name);
    out.push(q);
  }
  if (devices > 1) return invalid('device');
  const pathNames = out.filter(p => p.in === 'path').map(p => p.name).sort();
  if (JSON.stringify(pathNames) !== JSON.stringify([...placeholders].sort())) return invalid('placeholders');
  return { ok: true, params: out };
}

module.exports = { precheck, parseIface, rebuildIface, validateValue, parseSpec, closest, distance, TYPES, PRESETS, MAX_PARAMS, MAX_VALUE_LEN };
