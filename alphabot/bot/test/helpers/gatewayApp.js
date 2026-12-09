'use strict';
// The feature 004 functional tests' setup: the WhatsApp harness with the in-memory catalog and a fake fetch, a seeded
// little catalog (one upstream, a few commands), two roles and helpers to add users, grant commands and send messages.
// For the dashboard stories, `call` drives the admin HTTP routes as owner, admin siti or auditor carol.
//
//   const g = await gatewaySetup(t);
//   const phone = await g.addUser({ role: 'STAFF' });
//   await g.grant('STAFF', g.ids.version);
//   await g.h.dm(phone, 'OLT VERSION olt-kl-01');
//   g.h.fetch.calls                     what would have reached the upstream
//   g.records('command_ok')             the audit records

const { waHarness } = require('./waHarness');
const { createApp, authMiddleware } = require('../../lib/http');
const { createSessionStore } = require('../../lib/sessions');
const { listen, request, close } = require('./http');

const ORIGIN = 'http://10.49.39.144:8061';
const GOOD = { 'x-requested-with': 'alphabot', origin: ORIGIN };
const PEOPLE = { owner: 'owner', siti: 'admin', carol: 'auditor' };
const BASE = 'http://10.49.39.144:5505';
const OLTS = ['OLT-KL-01', 'OLT-PJ-02'];

const hostParam = (extra = {}) => ({ name: 'hostname', in: 'path', type: 'list', source: { kind: 'fixed', values: OLTS }, device: true,
  label_en: 'olt', label_ms: 'olt', ...extra });
const intParam = name => ({ name, in: 'path', type: 'int', label_en: name.replace('_', ' '), label_ms: name.replace('_', ' ') });

const command = (extra) => ({ descriptionEn: 'Description', descriptionMs: 'Penerangan', example: '', params: [], output: { format: 'kv' },
  timeoutS: 15, liveDevice: false, cacheTtlS: 0, ratePerMin: null, ratePerDay: null, allowSensitivePath: false, enabled: true, ...extra });

async function addCommand(h, keyword, fields, aliases = []) {
  const id = await h.catalog.insertCommand(null, command(fields));
  await h.catalog.setKeywords(null, id, [{ keyword, isPrimary: true }, ...aliases.map(a => ({ keyword: a, isPrimary: false }))]);
  h.flows.view.invalidate();
  return id;
}

async function gatewaySetup(t, harnessOptions = {}) {
  const h = await waHarness(t, { commands: true, ...harnessOptions });
  const staff = 1;
  const noc = await h.store.insertRole(null, { name: 'NOC', description: '', enabled: true, groupGrantable: false }, h.date());
  const upstream = await h.catalog.insertUpstream(null, { name: 'AMCC', baseUrl: BASE, enabled: true });
  const ids = {};
  ids.list = await addCommand(h, 'OLT LIST', { upstreamId: upstream, pathTemplate: '/api/olt/huawei/list', descriptionEn: 'Huawei OLT names',
    descriptionMs: 'Nama OLT Huawei', example: 'OLT LIST', output: { format: 'table' } });
  ids.version = await addCommand(h, 'OLT VERSION', { upstreamId: upstream, pathTemplate: '/api/olt/huawei/{hostname}/version',
    descriptionEn: 'Version of an OLT', descriptionMs: 'Versi OLT', example: 'OLT VERSION OLT-KL-01', params: [hostParam()] }, ['OLT VER']);
  ids.info = await addCommand(h, 'ONT INFO', { upstreamId: upstream,
    pathTemplate: '/api/ont/huawei/{hostname}/ont-info/{frame}/{slot}/{port}/{ont_id}', descriptionEn: 'Details of one ONT',
    descriptionMs: 'Butiran satu ONT', example: 'ONT INFO OLT-KL-01 0 1 2 5', liveDevice: true, timeoutS: 60,
    params: [hostParam(), intParam('frame'), intParam('slot'), intParam('port'), intParam('ont_id')] });

  // Reasonable default answers; a test can override with h.fetch.on(...).
  h.fetch.on('/api/olt/huawei/list', { json: OLTS });
  h.fetch.on(/\/version$/, { json: { version: 'MA5800V100R018', uptime: '12 days' } });
  h.fetch.on('/ont-info/', { json: { status: 'online', rx_power: '-18.5' } });

  let seq = 0;
  async function addUser({ role = 'STAFF', lang = 'en', state = 'active', expiresAt = null, name = 'Ali Bakar' } = {}) {
    const phone = `6011${String(++seq).padStart(7, '0')}`;
    const roleId = role === 'STAFF' ? staff : noc;
    const { id } = await h.store.insertOrRefreshUser(null, { id: null, phone, lid: null, name, staffId: `S-${seq}`, department: 'NOC', lang }, roleId, h.date());
    if (state !== 'active') await h.store.setUserState(null, id, state, h.date());
    if (expiresAt) await h.store.setUserExpiry(null, id, expiresAt, h.date());
    return phone;
  }
  const roleId = name => (name === 'STAFF' ? staff : noc);
  async function grant(role, ...commandIds) {
    await h.catalog.addGrants(null, roleId(role), commandIds);
    h.flows.view.invalidate();
  }
  // Waits for the commands to finish and their replies to leave the paced queue.
  async function send(phone, text, extra = {}) {
    await h.dm(phone, text, extra);
    await h.flows.gateway.idle();
    await h.drain(10_000);
  }
  const records = name => h.events(name);
  const lastTo = phone => h.to(phone).at(-1);

  // The admin routes, for the dashboard stories. `routes(app, mw)` registers them.
  async function admin(register) {
    const auth = { authenticate: async token => (PEOPLE[token] ? { admin: { id: 1, username: token, role: PEOPLE[token], status: 'active' } } : null) };
    const app = createApp({ config: { adminOrigin: ORIGIN }, log: h.cap.log, adminDir: __dirname }, a => {
      const mw = authMiddleware({ auth, sessions: createSessionStore(), log: h.cap.log, audit: h.env.audit, transaction: h.transaction });
      register(a, mw);
    });
    const server = await listen(app);
    t.after(() => close(server));
    return (who, method, path, body) => request(server, { method, path, body,
      headers: { ...(method === 'GET' ? {} : GOOD), ...(who ? { cookie: `ab_session=${who}` } : {}) } });
  }

  return { h, upstream, ids, noc, staff, addUser, grant, send, records, lastTo, admin, addCommand: (...a) => addCommand(h, ...a), hostParam, intParam };
}

module.exports = { gatewaySetup, hostParam, intParam, BASE, OLTS, ORIGIN };
