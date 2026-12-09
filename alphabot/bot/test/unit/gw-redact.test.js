'use strict';
// T004 (research G8; SC-004): the redaction functions. T032 adds the all-paths part (through the WhatsApp harness).
const test = require('node:test');
const assert = require('node:assert/strict');
const { redactValue, redactText, MASK } = require('../../lib/gateway/redact');
const { gatewaySetup } = require('../helpers/gatewayApp');

test('redactValue: the value under a secret-named key becomes the mask, at any depth', () => {
  const input = {
    hostname: 'OLT-KL-01', version: 'MA5800 R018', password: 'hunter2', ont_password: 'abc123', snmpCommunity: 'public',
    snmp: { community: 'private', cipher: '%^%#xyz', ok: 1 },
    list: [{ name: 'a', Secret: 's3', token: 't', apiKey: 'k', private_key: 'pk' }, 'plain', 7, null],
    credentials: { user: 'u', pass: 'p' },
    monkey: 'banana', keyboard: 'qwerty', passenger: 'Ali',
  };
  const out = redactValue(input);
  assert.equal(out.hostname, 'OLT-KL-01');
  assert.equal(out.version, 'MA5800 R018');
  for (const v of [out.password, out.ont_password, out.snmpCommunity, out.snmp.community, out.snmp.cipher,
    out.list[0].Secret, out.list[0].token, out.list[0].apiKey, out.list[0].private_key, out.credentials]) assert.equal(v, MASK);
  assert.equal(out.snmp.ok, 1);
  assert.deepEqual(out.list.slice(1), ['plain', 7, null]);
  assert.equal(out.monkey, 'banana', 'a word that merely contains "key" is not a secret');
  assert.equal(out.keyboard, 'qwerty');
  assert.equal(out.passenger, 'Ali', '"pass" inside a longer word is not a secret');
  assert.equal(input.password, 'hunter2', 'the input is not changed');
});

test('redactValue: scalars pass through, and a structure too deep or too big is masked, not walked', () => {
  assert.equal(redactValue('x'), 'x');
  assert.equal(redactValue(5), 5);
  assert.equal(redactValue(null), null);
  let deep = { v: 1 };
  for (let i = 0; i < 40; i++) deep = { n: deep };
  assert.ok(JSON.stringify(redactValue(deep)).includes(MASK));
  const wide = Array.from({ length: 60_000 }, (_, i) => ({ i }));
  assert.ok(JSON.stringify(redactValue(wide)).includes(MASK));
});

test('redactText: label/value pairs, device-config forms and bearer tokens', () => {
  assert.equal(redactText('password: hunter2'), `password: ${MASK}`);
  assert.equal(redactText('Password=hunter2 extra words'), `Password=${MASK}`);
  assert.equal(redactText('ONT password : abc123\nVersion: 5'), `ONT password : ${MASK}\nVersion: 5`);
  assert.equal(redactText('snmp-community: public'), `snmp-community: ${MASK}`);
  assert.equal(redactText('api key = 12345'), `api key = ${MASK}`);
  assert.equal(redactText('snmp-agent community read cipher %^%#abc%^%#'), `snmp-agent community read cipher ${MASK}`);
  assert.equal(redactText('set irreversible-cipher $1c$abc'), `set irreversible-cipher ${MASK}`);
  assert.equal(redactText('Authorization: Bearer abcdefghijkl'), `Authorization: Bearer ${MASK}`);
  assert.equal(redactText('use Bearer abcdefghijkl here'), `use Bearer ${MASK} here`);
  assert.equal(redactText('token: t1\nsecret: s2'), `token: ${MASK}\nsecret: ${MASK}`);
  assert.equal(redactText('snmp community public'), `snmp community ${MASK}`);
  assert.equal(redactText('community-string: public'), `community-string: ${MASK}`);
});

test('redactText: ordinary text and numbers are left alone, and it is idempotent', () => {
  for (const same of ['OLT-KL-01 version MA5800', 'Slot 1 / Port 2: online', 'Passenger: Ali', 'Monkey=banana', '', 'No data found.', 'Result is long, sent as a file.', 'Ref Q-8F2K1.']) {
    assert.equal(redactText(same), same);
  }
  const once = redactText('password: x\ncipher abc\ncommunity read y');
  assert.equal(redactText(once), once);
  assert.equal(redactText(undefined), undefined);
  assert.equal(redactText(5), 5);
});

// T032 (research G8; SC-004): every way a text leaves the bot passes redaction, whoever wrote the text. The admin's test
// run is covered by gw-us5-import (T045).
test('every outbound path redacts: registration summary, notice, MENU, team message, command reply and file', async t => {
  const { h, upstream, ids, addUser, grant, send, addCommand } = await gatewaySetup(t, { approvers: [] });
  const phone = await addUser({ name: 'Ali token: planted-name' });
  const menuCommand = await addCommand('SHOW THING', { upstreamId: upstream, pathTemplate: '/api/olt/huawei/list',
    descriptionEn: 'Shows password: planted-desc', descriptionMs: 'x' });
  await grant('STAFF', ids.version, menuCommand);

  await send(phone, 'hello');                              // the notice quotes the name
  await send(phone, 'MENU');                               // a catalog description
  h.fetch.on(/\/version$/, { text: 'community: planted-text', contentType: 'text/plain' });
  await send(phone, 'OLT VERSION OLT-KL-01');
  h.fetch.on('/api/olt/huawei/list', { text: `${'line\n'.repeat(900)}secret: planted-file`, contentType: 'text/plain' });
  await send(phone, 'SHOW THING');                         // long: sent as a file
  await send('60199990001', 'JOIN\nName: Zed\nStaff ID: S-9\nDepartment: NOC\nReason: my password: planted-reason');
  // The team sender's send. Awaited after the drain: it leaves through the paced queue, which needs the fake clock.
  const team = h.flows.send(`${phone}@s.whatsapp.net`, '[AlphaBot · NOC]\napi key: planted-team');
  await h.drain(20_000);
  assert.equal((await team).ok, true);
  assert.ok(h.toGroup().some(x => x.includes('Name: Zed')), 'the registration summary was posted, so its redaction is tested');

  const everything = h.fb.sent.map(s2 => [s2.content.text, s2.content.caption, s2.content.document && s2.content.document.toString('utf8')].join('\n')).join('\n');
  for (const planted of ['planted-name', 'planted-desc', 'planted-text', 'planted-file', 'planted-reason', 'planted-team']) {
    assert.ok(!everything.includes(planted), `${planted} left the bot`);
  }
  assert.ok(everything.includes(MASK));
});
