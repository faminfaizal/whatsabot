'use strict';
// T023, US1 functional test (FR-001 to FR-008, SC-001): link, status, restart, unlink and every way WhatsApp can
// stop the login, through the HTTP app with the fake Baileys module. Owners and admins link and unlink; auditors
// see the status only, and their refused writes are audited.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const QRCode = require('qrcode');
const { createApp, authMiddleware, registerWaRoutes } = require('../../lib/http');
const { createWaService } = require('../../lib/waService');
const { STATUS_MESSAGES } = require('../../lib/wa/connection');
const { createSessionStore } = require('../../lib/sessions');
const { createFakeBaileys } = require('../fixtures/fakeBaileys');
const { createFakeEnv } = require('../helpers/fakeEnv');
const { createFakeRegistrationStore } = require('../helpers/fakeRegistrationStore');
const { captureLog } = require('../helpers/captureLog');
const { fakeClock } = require('../helpers/clock');
const { fakeTimers, settle } = require('../helpers/fakeTimers');
const { listen, request, close } = require('../helpers/http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const BOT = { id: '60123456789:1@s.whatsapp.net', name: 'AlphaBot' };
const QR_TEXT = 'Planted-QR-2@abcDEF123,xyz';
const SEC = 1000;

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alphabot-wa-'));
  const authDir = path.join(root, 'auth');
  const fb = createFakeBaileys();
  const env = createFakeEnv();
  const store = createFakeRegistrationStore();
  const cap = captureLog();
  const clock = fakeClock();
  const timers = fakeTimers(clock);
  const services = [];

  const service = () => {
    const wa = createWaService({ authDir, authRoot: root, baileys: fb, qrcode: QRCode, logger: { level: 'silent' },
      log: cap.log, now: clock.now, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
      audit: env.audit, transaction: env.transaction, store, reader: null });
    services.push(wa);
    return wa;
  };

  // One HTTP app; `current.wa` is swapped when a test "restarts" the service.
  const current = { wa: null };
  const people = { owner: 'owner', siti: 'admin', carol: 'auditor' };
  const auth = { authenticate: async token => (people[token] ? { admin: { id: 1, username: token, role: people[token], status: 'active' } } : null) };
  const proxy = new Proxy({}, { get: (_t, k) => (...a) => current.wa[k](...a) });
  const app = createApp({ config: { adminOrigin: ORIGIN }, log: cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions: createSessionStore(), log: cap.log, audit: env.audit, transaction: env.transaction });
    registerWaRoutes(a, { wa: proxy, mw, log: cap.log });
  });

  let server;
  const call = async (who, method, p, body) => {
    if (!server) server = await listen(app);
    return request(server, { method, path: p, body, headers: { ...(method === 'GET' ? {} : GOOD), cookie: `ab_session=${who}` } });
  };
  const start = async () => { current.wa = service(); current.wa.start(); await settle(); return current.wa; };
  const rows = () => env.records.map(r => [r.event, r.actor_type, r.actor_id, r.result, r.detail]);

  t.after(async () => {
    for (const s of services) await s.stop();
    if (server) await close(server);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { fb, env, cap, clock, timers, call, start, rows, authDir, current };
}

const status = async c => (await c.call('siti', 'GET', '/api/wa/status')).json;

test('US1: link, reconnect, every stop, unlink and the auditor\'s view', async t => {
  const c = setup(t);
  await c.start();
  assert.deepEqual(await status(c), { status: 'not_linked', since: (await status(c)).since, number: null, message: null });
  assert.equal(c.fb.sockets.length, 0, 'nothing connects before anyone links');

  // An auditor sees the status but can't link, view the QR or unlink; the two refused writes are audited.
  assert.equal((await c.call('carol', 'GET', '/api/wa/status')).status, 200);
  assert.equal((await c.call('carol', 'POST', '/api/wa/link')).status, 403);
  assert.equal((await c.call('carol', 'GET', '/api/wa/qr.svg')).status, 403);
  assert.equal((await c.call('carol', 'POST', '/api/wa/unlink', { confirm: 'UNLINK' })).status, 403);
  assert.deepEqual(c.rows(), [
    ['wa_link_started', 'admin', 'carol', 'denied', { why: 'not_allowed' }],
    ['wa_unlinked', 'admin', 'carol', 'denied', { why: 'not_allowed' }],
  ]);
  c.env.records.length = 0;

  // Link: wa_link_started names the admin; the QR is served as SVG while waiting.
  const linked = await c.call('siti', 'POST', '/api/wa/link');
  assert.equal(linked.status, 202);
  assert.deepEqual(linked.json, { status: 'waiting_for_scan' });
  await settle();
  assert.equal((await status(c)).status, 'waiting_for_scan');
  assert.equal((await c.call('siti', 'GET', '/api/wa/qr.svg')).status, 404, 'no QR until WhatsApp sends one');
  c.fb.latest().emitQr(QR_TEXT);
  await settle();
  const qr = await c.call('siti', 'GET', '/api/wa/qr.svg');
  assert.equal(qr.status, 200);
  assert.match(qr.headers['content-type'], /^image\/svg\+xml/);
  assert.equal(qr.headers['cache-control'], 'no-store');
  assert.match(qr.text, /^<svg/);

  // Scanned: connected, masked number, since, and one wa_linked naming the admin.
  c.clock.advance(5 * SEC);
  c.fb.latest().open(BOT);
  await settle();
  const s = await status(c);
  assert.equal(s.status, 'connected');
  assert.equal(s.number, '+60••••6789');
  assert.equal(s.since, new Date(c.clock.now()).toISOString());
  assert.equal(s.message, null);
  assert.equal((await c.call('siti', 'POST', '/api/wa/link')).status, 409, 'already linked');
  assert.equal((await c.call('siti', 'GET', '/api/wa/qr.svg')).status, 404);
  assert.deepEqual(c.rows(), [
    ['wa_link_started', 'admin', 'siti', 'ok', null],
    ['wa_linked', 'admin', 'siti', 'ok', null],
  ]);
  assert.ok(c.env.records.every(r => r.target === 'wa'));
  c.env.records.length = 0;

  // Restart on the same folder: reconnects with no QR and writes nothing.
  await c.current.wa.stop();
  await c.start();
  assert.equal((await status(c)).status, 'reconnecting');
  const before = c.fb.sockets.length;
  c.fb.latest().open(BOT);
  await settle();
  assert.equal((await status(c)).status, 'connected');
  assert.equal(c.fb.sockets.length, before, 'one socket, no QR round');
  assert.deepEqual(c.rows(), []);

  // A transient drop reconnects by itself.
  c.fb.latest().close('connectionLost');
  await settle();
  assert.equal((await status(c)).status, 'reconnecting');
  await c.timers.runFor(6 * SEC);
  assert.equal(c.fb.sockets.length, before + 1);
  c.fb.latest().open(BOT);
  await settle();
  assert.equal((await status(c)).status, 'connected');

  // Replaced by another session: no reconnect, one wa_unlinked by system.
  c.fb.latest().close('connectionReplaced');
  await settle();
  let n = c.fb.sockets.length;
  await c.timers.runFor(10 * 60 * SEC);
  assert.equal((await status(c)).status, 'replaced');
  assert.equal(c.fb.sockets.length, n, 'no reconnect after connectionReplaced');
  assert.deepEqual(c.rows(), [['wa_unlinked', 'system', 'system', 'ok', { reason: 'replaced' }]]);
  c.env.records.length = 0;

  // Refused (forbidden, e.g. a banned number): fixed message, no reconnect.
  await c.current.wa.stop();
  await c.start();
  c.fb.latest().open(BOT);
  await settle();
  c.fb.latest().close('forbidden');
  await settle();
  n = c.fb.sockets.length;
  await c.timers.runFor(10 * 60 * SEC);
  const refused = await status(c);
  assert.equal(refused.status, 'refused');
  assert.equal(refused.message, STATUS_MESSAGES.refused);
  assert.equal(c.fb.sockets.length, n, 'no reconnect after forbidden');
  assert.deepEqual(c.rows(), [['wa_unlinked', 'system', 'system', 'ok', { reason: 'refused' }]]);
  c.env.records.length = 0;

  // Logged out from the phone: the login folder is deleted.
  await c.current.wa.stop();
  await c.start();
  c.fb.latest().open(BOT);
  await settle();
  assert.ok(fs.existsSync(path.join(c.authDir, 'creds.json')));
  c.fb.latest().close('loggedOut');
  await settle();
  assert.equal((await status(c)).status, 'logged_out');
  assert.equal(fs.existsSync(c.authDir), false, 'auth folder removed');
  assert.deepEqual(c.rows(), [['wa_unlinked', 'system', 'system', 'ok', { reason: 'logged_out' }]]);
  c.env.records.length = 0;

  // Three QR rounds never scanned: back to not_linked, no more tries.
  assert.equal((await c.call('owner', 'POST', '/api/wa/link')).status, 202);
  await settle();
  const first = c.fb.sockets.length;
  for (let round = 0; round < 3; round++) {
    c.fb.latest().emitQr(`${QR_TEXT}-${round}`);
    await settle();
    c.fb.latest().close('timedOut');
    await c.timers.runFor(5 * SEC);
  }
  await c.timers.runFor(5 * 60 * SEC);
  assert.equal((await status(c)).status, 'not_linked');
  assert.equal(c.fb.sockets.length - first, 2, 'three sockets in all: the first plus two retries');
  assert.deepEqual(c.rows(), [['wa_link_started', 'admin', 'owner', 'ok', null]]);
  c.env.records.length = 0;

  // Link again and unlink from the dashboard: confirmation required, folder removed, wa_unlinked by the admin.
  assert.equal((await c.call('siti', 'POST', '/api/wa/link')).status, 202);
  await settle();
  c.fb.latest().open(BOT);
  await settle();
  assert.equal((await status(c)).status, 'connected');
  assert.equal((await c.call('siti', 'POST', '/api/wa/unlink', {})).status, 400);
  assert.equal((await c.call('siti', 'POST', '/api/wa/unlink', { confirm: 'unlink' })).status, 400);
  const sock = c.fb.latest();
  const un = await c.call('siti', 'POST', '/api/wa/unlink', { confirm: 'UNLINK' });
  assert.equal(un.status, 200);
  assert.deepEqual(un.json, { status: 'not_linked' });
  assert.equal(sock.loggedOut, true);
  sock.close('loggedOut');   // the late close from logout is ignored: no second record
  await settle();
  assert.equal(fs.existsSync(c.authDir), false);
  assert.equal((await status(c)).status, 'not_linked');
  assert.deepEqual(c.rows(), [
    ['wa_link_started', 'admin', 'siti', 'ok', null],
    ['wa_linked', 'admin', 'siti', 'ok', null],
    ['wa_unlinked', 'admin', 'siti', 'ok', { reason: 'admin' }],
  ]);

  // FR-006: the QR text and the full number never reach stdout.
  const out = c.cap.text();
  assert.ok(!out.includes('Planted-QR'), 'QR text logged');
  assert.ok(!out.includes('60123456789'), 'full number logged');
  assert.deepEqual(c.env.dropped, []);
});

test('US1: the auth folder is only ever deleted under its allowed root', () => {
  const { safeRemove } = require('../../lib/wa/connection');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alphabot-wa-root-'));
  try {
    const inside = path.join(root, 'auth');
    fs.mkdirSync(inside);
    for (const bad of ['', 'auth', '/', root, `${root}/../etc`, path.join(root, '..', 'x'), '/data']) {
      assert.equal(safeRemove(bad, root), false, `refused ${bad || '(empty)'}`);
    }
    assert.equal(fs.existsSync(inside), true);
    assert.equal(safeRemove(inside, root), true);
    assert.equal(fs.existsSync(inside), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
