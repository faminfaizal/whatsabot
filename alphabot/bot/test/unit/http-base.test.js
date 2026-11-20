'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp, wrap } = require('../../lib/http');
const { isRef } = require('../../lib/requestRef');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const CSP = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

async function setup() {
  const adminDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alphabot-admin-'));
  fs.writeFileSync(path.join(adminDir, 'index.html'), '<!doctype html><title>AlphaBot</title>');
  const calls = { echo: 0 };
  const cap = captureLog();
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir }, a => {
    a.get('/api/ping', (req, res) => res.json({ ok: true }));
    a.post('/api/echo', (req, res) => { calls.echo++; res.json({ got: req.body }); });
    a.post('/api/explode', wrap(async () => { throw new Error(`db said ${PLANTED.password} at /app/lib/x.js`); }));
  });
  const server = await listen(app);
  return { server, calls, cap };
}

test('security headers and CSP on every response (R8)', async () => {
  const { server } = await setup();
  try {
    for (const p of ['/', '/api/ping', '/api/nope', '/missing.html']) {
      const r = await request(server, { path: p });
      assert.equal(r.headers['content-security-policy'], CSP, p);
      assert.equal(r.headers['x-content-type-options'], 'nosniff', p);
      assert.equal(r.headers['x-frame-options'], 'DENY', p);
      assert.equal(r.headers['referrer-policy'], 'no-referrer', p);
      assert.equal(r.headers['x-powered-by'], undefined, p);
    }
  } finally { await close(server); }
});

test('/api responses are never cached; static files are served from the admin folder', async () => {
  const { server } = await setup();
  try {
    const api = await request(server, { path: '/api/ping' });
    assert.equal(api.status, 200);
    assert.equal(api.headers['cache-control'], 'no-store');
    const page = await request(server, { path: '/' });
    assert.equal(page.status, 200);
    assert.match(page.text, /<title>AlphaBot<\/title>/);
    const missing = await request(server, { path: '/missing.html' });
    assert.equal(missing.status, 404);
    assert.equal(missing.text, 'Not found');
  } finally { await close(server); }
});

test('CSRF (FR-016): a write without the header, without Origin or from another origin is refused and never runs', async () => {
  const { server, calls } = await setup();
  try {
    const cases = [
      {},
      { 'x-requested-with': 'alphabot' },
      { origin: ORIGIN },
      { 'x-requested-with': 'XMLHttpRequest', origin: ORIGIN },
      { 'x-requested-with': 'alphabot', origin: 'http://evil.example' },
      { 'x-requested-with': 'alphabot', origin: `${ORIGIN}.evil.example` },
      { 'x-requested-with': 'alphabot', origin: 'null' },
    ];
    for (const headers of cases) {
      const r = await request(server, { method: 'POST', path: '/api/echo', headers, body: { a: 1 } });
      assert.equal(r.status, 403, JSON.stringify(headers));
      assert.equal(r.json.error, 'Request refused.');
      assert.ok(isRef(r.json.ref));
    }
    assert.equal(calls.echo, 0);
    const ok = await request(server, { method: 'POST', path: '/api/echo', headers: GOOD, body: { a: 1 } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json, { got: { a: 1 } });
    assert.equal(calls.echo, 1);
  } finally { await close(server); }
});

test('the CSRF check also covers PUT, PATCH, DELETE and OPTIONS, but not GET or HEAD', async () => {
  const { server } = await setup();
  try {
    for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      assert.equal((await request(server, { method, path: '/api/echo' })).status, 403, method);
    }
    assert.equal((await request(server, { method: 'GET', path: '/api/ping' })).status, 200);
    assert.equal((await request(server, { method: 'HEAD', path: '/api/ping' })).status, 200);
  } finally { await close(server); }
});

test('a malformed body gets 400 with a ref; an oversized one 413; neither runs the route', async () => {
  const { server, calls } = await setup();
  try {
    const bad = await request(server, { method: 'POST', path: '/api/echo', headers: GOOD, body: '{"a":' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'Invalid request.');
    assert.ok(isRef(bad.json.ref));
    const big = await request(server, { method: 'POST', path: '/api/echo', headers: GOOD, body: { a: 'x'.repeat(17 * 1024) } });
    assert.equal(big.status, 413);
    assert.equal(big.json.error, 'Invalid request.');
    assert.equal(calls.echo, 0);
  } finally { await close(server); }
});

test('FR-029: an unexpected error returns a generic message with a ref, never the error text', async () => {
  const { server, cap } = await setup();
  try {
    const r = await request(server, { method: 'POST', path: '/api/explode', headers: GOOD, body: {} });
    assert.equal(r.status, 500);
    assert.deepEqual(Object.keys(r.json).sort(), ['error', 'ref']);
    assert.equal(r.json.error, 'Something went wrong. Try again.');
    assert.ok(isRef(r.json.ref));
    assert.deepEqual(findLeaks(r.text), []);
    assert.ok(cap.lines.some(l => l.includes(`ref=${r.json.ref}`)), 'the ref is logged so it can be traced');
  } finally { await close(server); }
});

test('an unknown /api route is a JSON 404 with a ref', async () => {
  const { server } = await setup();
  try {
    const r = await request(server, { path: '/api/does-not-exist' });
    assert.equal(r.status, 404);
    assert.equal(r.json.error, 'Not found.');
    assert.ok(isRef(r.json.ref));
  } finally { await close(server); }
});
