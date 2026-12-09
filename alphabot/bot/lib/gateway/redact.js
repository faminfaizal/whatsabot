'use strict';
// Redaction (feature 004, research G8; constitution II). Two functions, both pure:
//
//   redactValue(json)   walks parsed JSON and replaces the value under any key that names a secret with `••••`
//   redactText(text)    replaces `label: value` / `label=value` pairs for the same labels (to the end of the line), a
//                       few device-config forms (`cipher <text>`, `community read <text>`) and `Bearer <token>`
//
// `redactText` runs on EVERY outbound WhatsApp text (flows.js wraps `send`), on attachments and on admin test runs, so the
// rule "redact() on every outbound reply" holds by construction. Both are idempotent: the mask matches its own pattern
// and is replaced by itself.

const MASK = '••••';

// A secret's name, as a whole word: `password`, `ont_password`, `snmp-community`, `apiKey` (api key), `private key` …
const NAME = '(?:pass(?:word|wd|phrase)?s?|pwd|community|cipher|secret|token|(?:private|api|auth|access|ssh|secret)[-_ ]?key|credentials?)';
const KEY_RE = new RegExp(`(?:^|[^a-z])${NAME}(?:[^a-z]|$)`, 'i');
const camel = key => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2');

const LABEL_VALUE = new RegExp(`((?:^|[^A-Za-z])${NAME}(?:[-_ ](?:string|name|value|hash|text))?\\s*[:=]\\s*)[^\\r\\n]+`, 'gi');
const CIPHER_FORM = /\b((?:irreversible-)?cipher\s+)\S+/gi;
const COMMUNITY_RW = /\b(community\s+(?:read|write)\s+)(?!cipher\b|irreversible-cipher\b|•)\S+/gi;
const COMMUNITY_FORM = /\b(community\s+)(?!read\b|write\b|cipher\b|irreversible-cipher\b|•)\S+/gi;
const BEARER = /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;

const MAX_DEPTH = 20;
const MAX_NODES = 50_000;

function redactValue(input) {
  let nodes = 0;
  const walk = (v, depth) => {
    nodes += 1;
    if (v === null || typeof v !== 'object') return v;
    if (depth > MAX_DEPTH || nodes > MAX_NODES) return MASK;   // too deep or too big to inspect: show nothing of it
    if (Array.isArray(v)) return v.map(x => walk(x, depth + 1));
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = KEY_RE.test(camel(k)) ? MASK : walk(x, depth + 1);
    return out;
  };
  return walk(input, 0);
}

function redactText(text) {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(LABEL_VALUE, `$1${MASK}`)
    .replace(CIPHER_FORM, `$1${MASK}`)
    .replace(COMMUNITY_RW, `$1${MASK}`)
    .replace(COMMUNITY_FORM, `$1${MASK}`)
    .replace(BEARER, `$1${MASK}`);
}

module.exports = { redactValue, redactText, MASK };
