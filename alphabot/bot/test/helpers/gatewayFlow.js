'use strict';
// Every feature 004 flow with planted values, for the leak scan (constitution VII) and the audit-content check (FR-033):
// MENU, a run, a typo, a failure, an upstream with secrets, a long file, a blocked path, a rate limit, a list that fails,
// the dashboard's catalog changes, a spec read that fails and a test run.
//
//   const { h, planted, records } = await runGatewayFlows(t);
//   planted: strings that must appear in no log line and no audit record

const { gatewaySetup } = require('./gatewayApp');
const { registerCommandRoutes } = require('../../lib/http');

const planted = Object.freeze({
  name: 'Planted-Name-Siti', staffId: 'S-1', secret: 'planted-secret-4471', upstreamText: 'planted-upstream-trace-99',
  answer: 'planted-answer-V8', device: 'OLT-PLANTED-7', message: 'planted message words', description: 'planted-description-text',
});

async function runGatewayFlows(t) {
  const g = await gatewaySetup(t);
  const { h, ids, upstream, addUser, grant, send, addCommand, hostParam } = g;
  const call = await g.admin((app, mw) => registerCommandRoutes(app, { catalog: h.flows.catalog, gateway: h.flows.gateway, mw, log: h.cap.log }));
  const phone = await addUser({ name: planted.name });
  const dev = await addCommand('OLT THING', { upstreamId: upstream, pathTemplate: '/api/olt/huawei/{hostname}/thing',
    params: [hostParam({ source: { kind: 'fixed', values: [planted.device] } })] });
  const blocked = await addCommand('BAD ONE', { upstreamId: upstream, pathTemplate: '/api/olt/{hostname}/refresh/x',
    params: [hostParam({ source: { kind: 'fixed', values: [planted.device] } })] });
  const listed = await addCommand('OLT LISTED', { upstreamId: upstream, pathTemplate: '/api/olt/huawei/{hostname}/l',
    params: [hostParam({ source: { kind: 'endpoint', path: '/api/olt/huawei/failing-list' } })] });
  await grant('STAFF', ids.version, ids.list, dev, blocked, listed);

  await send(phone, 'MENU');
  await send(phone, planted.message);
  h.fetch.on('/thing', { json: { version: planted.answer, password: planted.secret } });
  await send(phone, `OLT THING ${planted.device.toLowerCase()}`);
  await send(phone, 'OLT THING nope-nope');
  await send(phone, `BAD ONE ${planted.device}`);
  h.fetch.on('/thing', { status: 500, json: { detail: planted.upstreamText } });
  await send(phone, `OLT THING ${planted.device}`);
  h.fetch.on('/thing', { text: `${'row\n'.repeat(1500)}token: ${planted.secret}`, contentType: 'text/plain' });
  await send(phone, `OLT THING ${planted.device}`);
  h.fetch.on('failing-list', { status: 502, json: { detail: planted.upstreamText } });
  await send(phone, `OLT LISTED ${planted.device}`);
  await h.catalog.setSetting(null, 'ratePerMin', 1);
  h.flows.view.invalidate();
  for (let i = 0; i < 3; i++) await send(phone, 'MENU', {});

  await call('siti', 'POST', '/api/commands', { keywords: ['NEW ONE'], upstreamId: upstream, pathTemplate: '/api/olt/huawei/list',
    descriptionEn: planted.description, descriptionMs: planted.description, params: [], output: { format: 'kv' } });
  await call('siti', 'POST', '/api/value-lists', { name: 'Planted list', items: [planted.device] });
  await call('siti', 'POST', '/api/upstreams', { name: 'BAD', baseUrl: 'http://10.49.39.144:5503' });
  await call('carol', 'DELETE', `/api/commands/${ids.version}`);
  h.fetch.on('/openapi.json', { status: 500, json: { detail: planted.upstreamText } });
  await call('siti', 'POST', `/api/upstreams/${upstream}/spec`, {});
  h.fetch.on('/thing', { json: { v: planted.answer } });
  await call('siti', 'POST', `/api/commands/${dev}/test`, { values: [planted.device] });
  await h.flows.gateway.idle();
  await h.drain(10_000);

  return { ...g, phone, planted, records: h.env.records };
}

module.exports = { runGatewayFlows, planted };
