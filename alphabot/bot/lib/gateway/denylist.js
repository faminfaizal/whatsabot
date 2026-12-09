'use strict';
// Path denylist (feature 004, research G2; constitution II). A path that contains a destructive or secret-returning term
// is refused whatever an admin configured. Checked when a command is saved or imported, and again on the built path at
// run time. Matching is by token, not substring: each path segment is lower-cased and split on `-`, `_` and `.`, so
// `execute` or `cutover` are not mistaken for `cut`. `{placeholders}` are removed before checking.
//
//   check('/api/olt/huawei/{hostname}/version')            → { ok: true }
//   check('/api/delete-ont/huawei/{hostname}/delete')       → { ok: false, term: 'delete', soft: false }
//   check('/api/olt/huawei/{hostname}/raw/lineprofile/1')   → { ok: false, term: 'raw', soft: true }
//
// Hard terms are never allowed. Soft terms (`raw`, `current-config`) are off by default and a command may opt in with
// `allow_sensitive_path`, set by an owner or admin and audited; the caller decides, this module only classifies.

const HARD_TOKENS = Object.freeze(['delete', 'refresh', 'password', 'passwd', 'credential', 'credentials', 'cut', 'shutdown']);
const HARD_COMPOUNDS = Object.freeze(['mac-delete', 'flush-sn', 'release-sn', 'no-shutdown']);
const SOFT_TOKENS = Object.freeze(['raw']);
const SOFT_COMPOUNDS = Object.freeze(['current-config']);

const hasCompound = (segment, compound) => {
  const i = segment.indexOf(compound);
  if (i < 0) return false;
  const before = i === 0 ? '-' : segment[i - 1];
  const after = i + compound.length >= segment.length ? '-' : segment[i + compound.length];
  return before === '-' && after === '-';
};

function check(path) {
  if (typeof path !== 'string') return { ok: false, term: 'invalid', soft: false };
  const clean = path.split('?')[0].toLowerCase();
  let soft = null;
  for (const raw of clean.split('/')) {
    if (!raw || /^\{[^}]*\}$/.test(raw)) continue;
    const segment = raw.replace(/[_.]+/g, '-');
    const tokens = segment.split('-').filter(Boolean);
    for (const term of HARD_COMPOUNDS) if (hasCompound(segment, term)) return { ok: false, term, soft: false };
    for (const token of tokens) if (HARD_TOKENS.includes(token)) return { ok: false, term: token, soft: false };
    if (!soft) {
      for (const term of SOFT_COMPOUNDS) if (hasCompound(segment, term)) soft = term;
      for (const token of tokens) if (!soft && SOFT_TOKENS.includes(token)) soft = token;
    }
  }
  return soft ? { ok: false, term: soft, soft: true } : { ok: true };
}

module.exports = { check, HARD_TOKENS, HARD_COMPOUNDS, SOFT_TOKENS, SOFT_COMPOUNDS };
