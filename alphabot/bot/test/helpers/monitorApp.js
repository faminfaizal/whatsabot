'use strict';
// The feature 005 functional tests' setup (specs/005-monitoring-retention/tasks.md T006): the feature 004 gateway harness
// (a linked service, catalog, users and a fake fetch) plus the monitor's services over the in-memory audit reader, a fake
// purge scheduler status, and the monitor routes with three signed-in people: owner (owner), siti (admin), carol (auditor).
//
//   const m = await monitorSetup(t);
//   const out = await m.get('owner', '/api/activity');                    // { status, headers, text, json }
//   await m.get('owner', '/api/overview', { background: true });          // sends X-Alphabot-Background: 1
//   const dl = await m.download('owner', { event: 'command_ok' });        // { status, headers, text, aborted }
//   m.reader.tamper(3, { result: 'denied' });  m.scheduler.set({ lastFailedAt: ... });
//   m.touches                                                              // every authenticate() call: { token, touch }

const http = require('node:http');
const { gatewaySetup, ORIGIN } = require('./gatewayApp');
const { createFakeAuditReader } = require('./fakeAuditReader');
const { createApp, authMiddleware, registerMonitorRoutes } = require('../../lib/http');
const { createSessionStore } = require('../../lib/sessions');
const { createMonitor } = require('../../lib/monitor');
const { listen, request, close } = require('./http');

const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const PEOPLE = { owner: 'owner', siti: 'admin', carol: 'auditor' };

async function monitorSetup(t, harnessOptions = {}, { verifyPageSize } = {}) {
  const g = await gatewaySetup(t, harnessOptions);
  const { h } = g;

  const reader = createFakeAuditReader({
    env: h.env,
    nameOf: id => { const u = h.store._db().users.get(Number(id)); return u ? u.name : null; },
    sleep: async ms => { await h.clock.advance(ms); },
  });

  // The purge scheduler's memory status (lib/purgeScheduler.js status()); a test sets what it reports.
  const sched = { nextRunAt: h.clock.now() + 3_600_000, lastRunAt: null, lastFailedAt: null };
  const scheduler = { status: () => ({ ...sched }), set: values => Object.assign(sched, values) };

  const touches = [];
  const auth = {
    authenticate: async (token, options = {}) => {
      touches.push({ token, touch: options.touch !== false });
      return PEOPLE[token] ? { admin: { id: 1, username: token, role: PEOPLE[token], status: 'active' } } : null;
    },
  };

  const monitor = createMonitor({ query: reader, reader: {}, view: h.flows.view, audit: h.env.audit, transaction: h.transaction,
    wa: h.wa, health: h.flows.health, scheduler, store: h.env.store, teamStore: h.teams, catalogStore: h.catalog, now: h.clock.now, log: h.cap.log,
    setTimer: h.timers.setTimer, clearTimer: h.timers.clearTimer, verifyPageSize });

  const app = createApp({ config: { adminOrigin: ORIGIN }, log: h.cap.log, adminDir: __dirname }, a => {
    const mw = authMiddleware({ auth, sessions: createSessionStore(), log: h.cap.log, audit: h.env.audit, transaction: h.transaction });
    registerMonitorRoutes(a, { monitor, mw, log: h.cap.log });
  });
  const server = await listen(app);
  t.after(() => close(server));

  const headersFor = (who, method, extra = {}) => ({ ...(method === 'GET' ? {} : GOOD), ...(who ? { cookie: `ab_session=${who}` } : {}), ...extra });

  const call = (who, method, path, body, { background = false } = {}) => request(server, { method, path, body,
    headers: headersFor(who, method, background ? { 'x-alphabot-background': '1' } : {}) });

  // POST /api/audit/export. `aborted` is true when the server cut the response off before it ended.
  const download = (who, body, path = '/api/audit/export') => new Promise((resolve, reject) => {
    const payload = JSON.stringify(body || {});
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method: 'POST', path,
      headers: { ...headersFor(who, 'POST'), 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, res => {
      const chunks = [];
      let ended = false;
      res.on('data', c => chunks.push(c));
      res.on('end', () => { ended = true; });
      const finish = () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), aborted: !ended || res.aborted === true });
      res.on('close', finish);
      res.on('error', () => {});
    });
    req.on('error', err => (err.code === 'ECONNRESET' ? resolve({ status: 0, headers: {}, text: '', aborted: true }) : reject(err)));
    req.write(payload);
    req.end();
  });

  // Commits one audit record through the fake audit (same policy as the real one), one second after the last. Refs run
  // Q-000001, Q-000002, ... unless the record brings its own.
  let refSeq = 0;
  async function plant(rec) {
    h.clock.advance(1000);
    const full = { request_id: `Q-${String(++refSeq).padStart(6, '0')}`, actor_type: 'user', actor_id: 'U-1', target: null, detail: null, ...rec };
    await h.transaction(tx => h.env.audit.append(tx, full));
    return full.request_id;
  }
  // "U-<id>" of a user added with addUser().
  const refOf = async phone => `U-${(await h.store.getUserByPhone(null, phone)).id}`;

  return { ...g, reader, scheduler, monitor, touches, server, plant, refOf,
    get: (who, path, options) => call(who, 'GET', path, undefined, options),
    post: (who, path, body, options) => call(who, 'POST', path, body, options),
    download, PEOPLE };
}

module.exports = { monitorSetup, PEOPLE };
