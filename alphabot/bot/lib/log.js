'use strict';
// Stdout logging with no PII (constitution VII).
// A log call takes a message string and, optionally, a request ref. Never objects, bodies or errors:
// those can carry passwords, tokens or phone numbers. Every new log line must be covered by
// test/unit/leak-scan.test.js.

const PREFIX = '[alphabot]';
const REF_RE = /^[AQW]-[0-9A-HJKMNP-TV-Z]{5,6}$/;   // A- dashboard, W- WhatsApp (feature 002 W12), Q- queries
const DROPPED = '[non-string log message dropped]';

function maskPhone(value) {
  const raw = String(value || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 6) return '••••';
  return (raw.startsWith('+') ? '+' : '') + digits.slice(0, 2) + '••••' + digits.slice(-4);
}

function defaultWrite(level, line) {
  if (level === 'error') console.error(line);
  else console.log(line);
}

function createLogger({ write = defaultWrite, now = () => new Date() } = {}) {
  function emit(level, message, ref) {
    const text = typeof message === 'string' ? message.replace(/[\r\n]+/g, ' ') : DROPPED;
    const suffix = typeof ref === 'string' && REF_RE.test(ref) ? ` ref=${ref}` : '';
    write(level, `${now().toISOString()} ${PREFIX} ${level.toUpperCase()} ${text}${suffix}`);
  }
  return {
    info: (message, ref) => emit('info', message, ref),
    warn: (message, ref) => emit('warn', message, ref),
    error: (message, ref) => emit('error', message, ref),
  };
}

module.exports = { createLogger, maskPhone };
