'use strict';
// T069: GET /healthz (FR-035).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../lib/http');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');
const { listen, request, close } = require('../helpers/http');

async function health(ping, healthTimeoutMs = 2000) {
  const cap = captureLog();
  const server = await listen(createApp({ config: { adminOrigin: 'http://10.49.39.144:8061' }, log: cap.log, ping, healthTimeoutMs }));
  try { return { r: await request(server, { path: '/healthz' }), cap }; } finally { await close(server); }
}

test('200 {"status":"ok"} when the DB answers, with no cookie needed', async () => {
  const { r } = await health(async () => [[{ 1: 1 }]]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { status: 'ok' });
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('503 {"status":"unhealthy"} when the DB fails, hangs past the timeout, or no check is configured', async () => {
  const boom = async () => { throw Object.assign(new Error(`connect ECONNREFUSED 10.49.39.144:3306 ${PLANTED.password}`), { code: 'ECONNREFUSED' }); };
  const hang = () => new Promise(() => {});
  for (const [name, ping, ms] of [['error', boom, 2000], ['hang', hang, 50], ['none', null, 2000]]) {
    const { r, cap } = await health(ping, ms);
    assert.equal(r.status, 503, name);
    assert.deepEqual(r.json, { status: 'unhealthy' }, name);
    assert.deepEqual(findLeaks(r.text + cap.text()), [], name);
    assert.doesNotMatch(r.text + cap.text(), /10\.49|3306|ECONNREFUSED.*10/, name);
  }
});

test('FR-035: the body has exactly one key, and no header reveals a version or framework', async () => {
  const { r } = await health(async () => []);
  assert.deepEqual(Object.keys(r.json), ['status']);
  for (const h of ['server', 'x-powered-by', 'via', 'x-version']) assert.equal(r.headers[h], undefined, h);
});
