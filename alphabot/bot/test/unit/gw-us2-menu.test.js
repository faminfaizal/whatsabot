'use strict';
// T028, US2 functional test (FR-010, FR-011): MENU and BANTUAN list exactly what the sender's role may run.
const test = require('node:test');
const assert = require('node:assert/strict');
const { gatewaySetup } = require('../helpers/gatewayApp');
const messages = require('../../lib/wa/messages');

test('US2: each role sees its own enabled commands, grouped by upstream, with usage and example', async t => {
  const { h, ids, addUser, grant, send, records, lastTo } = await gatewaySetup(t);
  const staff = await addUser();
  const noc = await addUser({ role: 'NOC' });
  await grant('STAFF', ids.version, ids.list);
  await grant('NOC', ids.info);

  await send(staff, 'menu');
  const menu = lastTo(staff);
  assert.match(menu, /^AlphaBot commands for your role:/);
  assert.match(menu, /\nAMCC\n/);
  assert.ok(menu.includes('• OLT LIST: Huawei OLT names e.g. OLT LIST'));
  assert.ok(menu.includes('• OLT VERSION <olt>: Version of an OLT e.g. OLT VERSION OLT-KL-01'));
  assert.ok(!menu.includes('ONT INFO'), 'not granted to STAFF');
  assert.ok(menu.indexOf('OLT LIST') < menu.indexOf('OLT VERSION'), 'sorted by keyword');

  await send(noc, 'MENU');
  assert.ok(lastTo(noc).includes('ONT INFO <olt> <frame> <slot> <port> <ont id>'));
  assert.ok(!lastTo(noc).includes('OLT VERSION'));

  assert.equal(h.fetch.calls.length, 0, 'MENU calls no upstream');
  const menus = records('command_ok');
  assert.equal(menus.length, 2, 'each MENU is one record');
  assert.deepEqual([menus[0].command, menus[0].target], ['MENU', null]);
  assert.deepEqual(h.env.dropped, []);
});

test('US2: BANTUAN in Bahasa Melayu; a disabled command or upstream is gone on the next message', async t => {
  const { h, ids, upstream, addUser, grant, send, lastTo } = await gatewaySetup(t);
  const phone = await addUser({ lang: 'ms' });
  await grant('STAFF', ids.version, ids.list);
  await send(phone, 'bantuan');
  assert.match(lastTo(phone), /^Arahan AlphaBot untuk peranan anda:/);
  assert.ok(lastTo(phone).includes('Versi OLT cth. OLT VERSION OLT-KL-01'));

  await h.catalog.updateCommand(null, ids.version, { enabled: false });
  h.flows.view.invalidate();
  await send(phone, 'BANTUAN');
  assert.ok(!lastTo(phone).includes('OLT VERSION'));
  assert.ok(lastTo(phone).includes('OLT LIST'));

  await h.catalog.updateUpstream(null, upstream, { enabled: false });
  h.flows.view.invalidate();
  await send(phone, 'MENU');
  assert.equal(lastTo(phone), messages.staff('menuEmpty', 'ms'));
});

test('US2: a role with no commands is told to ask an admin (the state after the first deployment)', async t => {
  const { addUser, send, records, lastTo } = await gatewaySetup(t);
  const phone = await addUser();
  await send(phone, 'MENU');
  assert.equal(lastTo(phone), messages.staff('menuEmpty', 'en'));
  assert.equal(records('command_ok').length, 1);
});

test('US2: a long menu is sent as menu.txt with a one-line summary', async t => {
  const { h, upstream, addUser, grant, send, addCommand } = await gatewaySetup(t);
  const phone = await addUser();
  const many = [];
  for (let i = 0; i < 40; i++) {
    many.push(await addCommand(`BULK CMD${i}`, { upstreamId: upstream, pathTemplate: `/api/olt/huawei/list`,
      descriptionEn: `A rather long description of bulk command number ${i} so that the menu grows`, descriptionMs: 'x', example: `BULK CMD${i}` }));
  }
  await grant('STAFF', ...many);
  await send(phone, 'MENU');
  const [content] = h.contentTo(phone).slice(-1);
  assert.equal(content.caption, messages.staff('menuFile', 'en'));
  assert.equal(content.fileName, 'menu.txt');
  assert.equal(content.mimetype, 'text/plain');
  const body = content.document.toString('utf8');
  assert.ok(body.length > 3500);
  assert.ok(body.includes('BULK CMD39'));
});
