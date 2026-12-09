'use strict';
// T023, US3 functional test (FR-014 to FR-016; research M6): the CSV export through POST /api/audit/export.
const test = require('node:test');
const assert = require('node:assert/strict');
const { monitorSetup } = require('../helpers/monitorApp');
const csv = require('../../lib/monitor/csv');

// A small CSV reader (BOM, CRLF, quoted cells with "" for a quote): the file's rows as arrays of cells.
function parse(text) {
  assert.equal(text[0], '﻿', 'starts with a BOM');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 1; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else throw new Error(`unquoted character at ${i}`);
  }
  assert.equal(row.length + cell.length, 0, 'the file ends with CRLF');
  return rows;
}

async function setup(t, n = 120) {
  const m = await monitorSetup(t);
  const phone = await m.addUser({ name: 'Ali Bakar' });
  const u = await m.refOf(phone);
  for (let i = 0; i < n; i++) await m.plant({ actor_id: u, event: 'command_ok', result: 'ok', command: 'OLT LIST', params: { hostname: 'OLT-KL-01' } });
  return { ...m, phone, u };
}

test('US3: 120 matches give the header and 120 rows in the agreed columns, oldest first', async t => {
  const m = await setup(t);
  const out = await m.download('owner', { event: 'command_ok' });
  assert.equal(out.status, 200);
  assert.equal(out.aborted, false);
  assert.equal(out.headers['content-type'], 'text/csv; charset=utf-8');
  assert.match(out.headers['content-disposition'], /^attachment; filename="alphabot-audit-\d{8}-\d{4}\.csv"$/);
  const rows = parse(out.text);
  assert.equal(rows.length, 121);
  assert.deepEqual(rows[0], [...csv.COLUMNS]);
  const ids = rows.slice(1).map(r => Number(r[0]));
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), 'oldest first');
  const first = Object.fromEntries(csv.COLUMNS.map((c, i) => [c, rows[1][i]]));
  assert.match(first.time_utc, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(first.actor, m.u);
  assert.equal(first.actor_name, 'Ali Bakar');
  assert.equal(first.event, 'command_ok');
  assert.match(first.prev_hash, /^[0-9a-f]{64}$/, 'the hashes are in the file (constitution v1.3.1)');
  assert.match(first.hash, /^[0-9a-f]{64}$/);
});

test('US3: every cell is quoted, a quote is doubled, and a formula start is defused', async t => {
  const m = await monitorSetup(t);
  await m.plant({ event: 'command_ok', result: 'ok', command: '=SUM(A1)', target: '+B1', client_ip: '\tx', params: { hostname: 'a"b' }, http_status: 200 });
  await m.plant({ actor_id: '-C1', event: 'command_ok', result: 'ok', command: '@D1' });
  const out = await m.download('carol', {});
  const lines = out.text.slice(1).split('\r\n').filter(Boolean);
  for (const line of lines) assert.match(line, /^"/);
  const rows = parse(out.text);
  const col = name => csv.COLUMNS.indexOf(name);
  assert.equal(rows[1][col('command')], "'=SUM(A1)");
  assert.equal(rows[1][col('target')], "'+B1");
  assert.equal(rows[1][col('client_ip')], "'\tx");
  assert.equal(rows[2][col('actor')], "'-C1");
  assert.equal(rows[2][col('command')], "'@D1");
  assert.equal(rows[1][col('values')], '{"hostname":"a\\"b"}', 'a quote inside is doubled in the file and read back whole');
  assert.ok(out.text.includes('""'), 'doubled quotes are in the raw file');
  assert.equal(rows[1][col('http_status')], '200');
});

test('US3: the export is recorded, with its filters and row count, before the first byte', async t => {
  const m = await setup(t);
  const seen = [];
  const real = m.reader.chunk;
  m.reader.chunk = async (...args) => { seen.push(m.h.events('audit_exported').length); return real(...args); };
  const out = await m.download('siti', { event: 'command_ok', result: 'ok' });
  assert.equal(out.status, 200);
  assert.deepEqual(seen, [1], 'already recorded when the first chunk is read');
  const [rec] = m.h.events('audit_exported');
  assert.equal(rec.result, 'ok');
  assert.equal(rec.actor_id, 'siti');
  assert.deepEqual(rec.detail, { event: 'command_ok', result: 'ok', rows: 120 });
});

test('US3: a typed target is recorded only when it is a ref or a setting key; a phone number or a WhatsApp ID becomes "other"', async t => {
  const m = await setup(t, 3);
  for (const target of ['60123456789', '60123456789@s.whatsapp.net', 'Ali.Bakar', 'U-12', 'audit_retention_days']) {
    const out = await m.download('owner', { target });
    assert.equal(out.status, 200, target);
  }
  const recorded = m.h.events('audit_exported').map(r => r.detail.target);
  assert.deepEqual(recorded, ['other', 'other', 'other', 'U-12', 'audit_retention_days']);
  const text = JSON.stringify(m.h.events('audit_exported'));
  assert.ok(!text.includes('60123456789'));
});

test('US3: more than 50,000 matches is 422, recorded as denied, and no file is sent', async t => {
  const m = await setup(t, 3);
  m.reader.count = async () => 50_001;
  const out = await m.download('owner', { event: 'command_ok' });
  assert.equal(out.status, 422);
  assert.ok(!out.text.startsWith('﻿'));
  assert.match(JSON.parse(out.text).error, /Too many records/);
  const [rec] = m.h.events('audit_exported');
  assert.equal(rec.result, 'denied');
  assert.equal(rec.detail.why, 'too_many');
  assert.equal(m.monitor.exporter.running(), false, 'the flag is cleared');
});

test('US3: a second export while one runs is 409 and recorded as denied "busy"', async t => {
  const m = await setup(t, 3);
  const held = await m.monitor.exporter.prepare({ username: 'owner' }, {}, 'A-AAAAAA');
  assert.equal(held.ok, true);
  const out = await m.download('siti', {});
  assert.equal(out.status, 409);
  assert.match(JSON.parse(out.text).error, /already running/);
  const denied = m.h.events('audit_exported').filter(r => r.result === 'denied');
  assert.equal(denied.length, 1);
  assert.equal(denied[0].detail.why, 'busy');
  held.abort();
  assert.equal((await m.download('siti', {})).status, 200, 'free again once the first one is done');
});

test('US3: when the audit write fails nothing is sent (503), and the next export works', async t => {
  const m = await setup(t, 3);
  m.h.env.failAuditOnce('audit_exported');
  const out = await m.download('owner', {});
  assert.equal(out.status, 503);
  assert.ok(!out.text.includes('﻿'));
  assert.equal(m.h.events('audit_exported').length, 0);
  assert.equal((await m.download('owner', {})).status, 200);
});

test('US3: a chunk that fails after the first byte cuts the response off, and frees the flag', async t => {
  const m = await setup(t, 3);
  m.reader.chunk = async () => { throw new Error('boom'); };
  const out = await m.download('owner', {});
  assert.equal(out.aborted, true, 'never ended normally, so the browser saves nothing');
  assert.equal(m.monitor.exporter.running(), false);
  assert.ok(!m.h.cap.text().includes('boom'), 'the error text is not logged');
});

test('US3: a bigger file is read in chunks of 1,000 and is complete', async t => {
  const m = await setup(t, 1250);
  const out = await m.download('owner', {});
  assert.equal(out.aborted, false);
  assert.equal(parse(out.text).length, 1251);
});

test('US3: owner, admin and auditor may export; a stranger may not; bad filters are 400', async t => {
  const m = await setup(t, 2);
  for (const who of ['owner', 'siti', 'carol']) assert.equal((await m.download(who, {})).status, 200, who);
  assert.equal((await m.download(null, {})).status, 401);
  for (const bad of [{ result: 'bogus' }, { ref: 'x' }, { from: 'tomorrow' }, { event: ['a'] }]) assert.equal((await m.download('owner', bad)).status, 400, JSON.stringify(bad));
});

test('US3: no phone, staff ID or department is in the file', async t => {
  const m = await setup(t, 5);
  const out = await m.download('owner', {});
  for (const secret of [m.phone, 'S-1', 'NOC']) assert.ok(!out.text.includes(secret), `${secret} must not be in the file`);
});
