'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLogger, maskPhone } = require('../../lib/log');

function capture() {
  const out = [];
  const log = createLogger({ write: (level, line) => out.push({ level, line }), now: () => new Date('2026-11-20T08:00:00.000Z') });
  return { log, out };
}

test('lines carry a timestamp, the [alphabot] prefix and the level', () => {
  const { log, out } = capture();
  log.info('started');
  log.warn('slow');
  log.error('failed');
  assert.deepEqual(out.map(o => o.line), [
    '2026-11-20T08:00:00.000Z [alphabot] INFO started',
    '2026-11-20T08:00:00.000Z [alphabot] WARN slow',
    '2026-11-20T08:00:00.000Z [alphabot] ERROR failed',
  ]);
  assert.deepEqual(out.map(o => o.level), ['info', 'warn', 'error']);
});

test('a valid request ref is appended; an invalid one is dropped', () => {
  const { log, out } = capture();
  log.info('sign-in failed', 'A-7KQ2MX');
  log.info('sign-in failed', 'not a ref');
  assert.equal(out[0].line, '2026-11-20T08:00:00.000Z [alphabot] INFO sign-in failed ref=A-7KQ2MX');
  assert.equal(out[1].line, '2026-11-20T08:00:00.000Z [alphabot] INFO sign-in failed');
});

test('non-string messages are never printed (no objects, no bodies)', () => {
  const { log, out } = capture();
  log.error({ password: 'Planted-Passw0rd-7731' });
  log.error(new Error('Planted-Passw0rd-7731'));
  for (const { line } of out) {
    assert.ok(!line.includes('Planted-Passw0rd-7731'));
    assert.ok(line.endsWith('[non-string log message dropped]'));
  }
});

test('newlines are flattened so one call is one line', () => {
  const { log, out } = capture();
  log.warn('a\nb\r\nc');
  assert.equal(out.length, 1);
  assert.equal(out[0].line, '2026-11-20T08:00:00.000Z [alphabot] WARN a b c');
});

test('maskPhone keeps the country code and last 4 digits only', () => {
  assert.equal(maskPhone('+60123456789'), '+60••••6789');
  assert.equal(maskPhone('60123456789'), '60••••6789');
  assert.equal(maskPhone('12345'), '••••');
  assert.equal(maskPhone(''), '••••');
});

test('feature 002: a W- ref is appended like an A- ref', () => {
  const { log, out } = capture();
  log.info('registration created', 'W-7KQ2MX');
  assert.equal(out[0].line, '2026-11-20T08:00:00.000Z [alphabot] INFO registration created ref=W-7KQ2MX');
});
