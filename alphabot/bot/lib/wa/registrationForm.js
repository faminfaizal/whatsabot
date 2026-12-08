'use strict';
// The registration template (research W13; FR-015 to FR-018). Label parsing adapted from
// parking-permit/parkpermit/intake.js (copied, never required): labels count only at the start of a line
// (lesson 3), case-insensitive, with WhatsApp *bold* _italic_ ~strike~ markers ignored.
//
//   keyword(text)       → 'en' for JOIN, 'ms' for DAFTAR (the whole message, markers ignored), else null
//   isSubmission(text)  → true when any line starts with a known label (FR-016a)
//   parse(text)         → { fields: { name, staffId, department, reason }, problems: [field, ...], lang }
//
// Values: control and zero-width characters removed, runs of whitespace collapsed, then the limits below.

const LABELS = Object.freeze({
  name: { re: /^(name|nama)$/, ms: /^nama$/ },
  staffId: { re: /^(staff ?id|staff ?no|no ?staf|staff ?number)$/, ms: /^no ?staf$/ },
  department: { re: /^(department|dept|jabatan)$/, ms: /^jabatan$/ },
  reason: { re: /^(reason|sebab|tujuan)$/, ms: /^(sebab|tujuan)$/ },
});
const FIELDS = Object.freeze(['name', 'staffId', 'department', 'reason']);

const LIMITS = Object.freeze({
  name: { min: 2, max: 80 },
  staffId: { min: 2, max: 32, re: /^[A-Za-z0-9/-]+$/ },
  department: { min: 2, max: 80 },
  reason: { min: 3, max: 300 },
});

const LABEL_LINE = /^\s*[*_~]*\s*([A-Za-z][A-Za-z .]*?)\s*[*_~]*\s*[:：]\s*(.*)$/;
const KEYWORD = /^[\s*_~]*(join|daftar)[\s*_~]*$/i;

const stripMarks = s => s.replace(/^[\s*_~]+|[\s*_~]+$/g, '');

// Control characters (except newline, handled by the caller), zero-width and other format characters.
function clean(value) {
  return String(value || '')
    .replace(/\p{Cf}/gu, '')                        // zero-width and direction marks: removed
    .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')        // other control characters: a space
    .replace(/\s+/g, ' ')
    .trim();
}

function labelOf(line) {
  const m = LABEL_LINE.exec(line);
  if (!m) return null;
  const label = m[1].toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
  const field = FIELDS.find(f => LABELS[f].re.test(label));
  return field ? { field, label, value: m[2] } : null;
}

const lines = text => String(text || '').split(/\r?\n/);

function keyword(text) {
  const m = KEYWORD.exec(String(text || '').trim());
  if (!m) return null;
  return m[1].toLowerCase() === 'daftar' ? 'ms' : 'en';
}

function firstLineKeyword(text) {
  const first = lines(text).find(l => l.trim());
  return first ? keyword(first) : null;
}

const isSubmission = text => lines(text).some(l => labelOf(l) !== null);

function parse(text) {
  const raw = {};
  let last = null;
  let bm = 0;
  let en = 0;
  for (const line of lines(text)) {
    const hit = labelOf(line);
    if (hit) {
      raw[hit.field] = stripMarks(hit.value);
      last = hit.field;
      if (LABELS[hit.field].ms.test(hit.label)) bm++; else en++;
    } else if (last === 'reason' && line.trim()) {
      raw.reason = `${raw.reason} ${stripMarks(line)}`.trim();   // a reason may run over several lines
    }
  }
  const fields = {};
  const problems = [];
  for (const f of FIELDS) {
    const v = clean(raw[f]);
    const lim = LIMITS[f];
    const ok = v.length >= lim.min && v.length <= lim.max && (!lim.re || lim.re.test(v));
    if (ok) fields[f] = v;
    else problems.push(f);
  }
  const lang = firstLineKeyword(text) || (bm > en ? 'ms' : 'en');
  return { fields, problems, lang };
}

module.exports = { keyword, isSubmission, parse, clean, FIELDS, LIMITS };
