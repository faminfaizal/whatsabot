'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const chain = require('../../lib/auditChain');
const { createAudit, AuditUnavailableError } = require('../../lib/audit');
const { fakeClock } = require('../helpers/clock');
const { captureLog } = require('../helpers/captureLog');
const { PLANTED, findLeaks } = require('../helpers/planted');

// A fake shared database plus fake transactions that behave like db.withTransaction's tx object.
function fakeDb({ lockResult = 1 } = {}) {
  const db = { rows: [], log: [] };
  db.tx = name => {
    const hooks = [];
    const tx = {
      state: {},
      afterEnd: cb => hooks.push(cb),
      async execute(sql, params = []) {
        if (sql.startsWith('SELECT GET_LOCK')) { db.log.push(`${name}:lock`); return [[{ got: lockResult }]]; }
        if (sql.startsWith('SELECT RELEASE_LOCK')) { db.log.push(`${name}:release`); return [[{ released: 1 }]]; }
        if (sql.startsWith('SELECT hash FROM alphabot_audit.audit_log')) {
          db.log.push(`${name}:tail`);
          return [db.rows.length ? [{ hash: db.rows.at(-1).hash }] : []];
        }
        if (sql.startsWith('INSERT INTO alphabot_audit.audit_log')) {
          db.log.push(`${name}:insert`);
          const row = { id: db.rows.length + 1 };
          chain.FIELDS.concat('hash').forEach((f, i) => { row[f] = params[i]; });
          db.rows.push(row);
          return [{ insertId: row.id }];
        }
        throw new Error(`unexpected SQL: ${sql}`);
      },
      async end(committed = true) { for (const h of hooks) await h({ committed }); },
    };
    return tx;
  };
  return db;
}

const REC = { request_id: 'A-7KQ2MX', actor_type: 'admin', actor_id: 'owner', event: 'admin_login', result: 'ok', client_ip: '10.0.0.5' };

test('the app sets ts, chains each row to the previous one, and the log verifies', async () => {
  const clock = fakeClock();
  const audit = createAudit({ now: clock.now });
  const db = fakeDb();
  for (let i = 0; i < 3; i++) {
    const tx = db.tx(`t${i}`);
    await audit.append(tx, { ...REC, detail: { replaced_session: i === 2 } });
    await tx.end();
    clock.advance(1500);
  }
  assert.equal(db.rows[0].prev_hash, chain.GENESIS);
  assert.equal(db.rows[1].prev_hash, db.rows[0].hash);
  assert.deepEqual(db.rows.map(r => r.ts.toISOString()), ['2026-11-20T08:00:00.000Z', '2026-11-20T08:00:01.500Z', '2026-11-20T08:00:03.000Z']);
  assert.equal(db.rows[2].detail, '{"replaced_session":true}');
  assert.deepEqual(chain.verify(db.rows), { status: 'intact', rows: 3 });
});

test('appends in two transactions are serialised: the second waits until the first ends', async () => {
  const audit = createAudit();
  const db = fakeDb();
  const tx1 = db.tx('a'), tx2 = db.tx('b');
  await audit.append(tx1, REC);
  const second = audit.append(tx2, REC);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(db.log, ['a:lock', 'a:tail', 'a:insert']);   // b is still waiting
  await tx1.end();
  await second;
  await tx2.end();
  assert.deepEqual(db.log, ['a:lock', 'a:tail', 'a:insert', 'a:release', 'b:lock', 'b:tail', 'b:insert', 'b:release']);
  assert.deepEqual(chain.verify(db.rows), { status: 'intact', rows: 2 });
});

test('two appends in one transaction take the lock once and chain to each other', async () => {
  const audit = createAudit();
  const db = fakeDb();
  const tx = db.tx('a');
  await audit.append(tx, { ...REC, event: '2fa_enrolled' });
  await audit.append(tx, REC);
  await tx.end();
  assert.deepEqual(db.log, ['a:lock', 'a:tail', 'a:insert', 'a:tail', 'a:insert', 'a:release']);
  assert.deepEqual(chain.verify(db.rows), { status: 'intact', rows: 2 });
});

test('a lock timeout fails the append (FR-025), never releases a lock it lacks, and frees the next appender', async () => {
  const audit = createAudit();
  const busy = fakeDb({ lockResult: 0 });
  const tx = busy.tx('a');
  await assert.rejects(audit.append(tx, REC), AuditUnavailableError);
  await tx.end(false);
  assert.deepEqual(busy.log, ['a:lock']);
  assert.equal(busy.rows.length, 0);
  const ok = fakeDb();
  const tx2 = ok.tx('b');
  await audit.append(tx2, REC);   // would hang if the mutex had not been released
  await tx2.end();
  assert.equal(ok.rows.length, 1);
});

test('invalid records are refused before any lock is taken', async () => {
  const audit = createAudit();
  const db = fakeDb();
  const bad = [
    { ...REC, actor_type: 'robot' },
    { ...REC, result: 'maybe' },
    { ...REC, event: 'Admin Login' },
    { ...REC, actor_id: '' },
    { ...REC, actor_id: 'x'.repeat(65) },
    { ...REC, request_id: '' },
    { ...REC, client_ip: 'x'.repeat(46) },
    { ...REC, detail: { replaced_session: 'x'.repeat(1100) } },
    { ...REC, event: 'not_an_event' },
    { ...REC, actor_type: 'system' },
    { ...REC, result: 'denied' },
    { ...REC, target: 'someone' },
    { ...REC, detail: 'a raw string' },
  ];
  for (const rec of bad) await assert.rejects(audit.append(db.tx('a'), rec), TypeError, JSON.stringify(rec).slice(0, 60));
  assert.deepEqual(db.log, []);
});

test('T050: a detail key outside the event\'s allow-list is dropped and logged by name only, never by value', async () => {
  const cap = captureLog();
  const audit = createAudit({ log: cap.log });
  const db = fakeDb();
  const tx = db.tx('a');
  await audit.append(tx, { ...REC, detail: { replaced_session: true, password: PLANTED.password, nested: { a: 1 } } });
  await audit.append(tx, { ...REC, detail: { replaced_session: { code: PLANTED.totpCode } } });
  await tx.end();
  assert.equal(db.rows[0].detail, '{"replaced_session":true}');
  assert.equal(db.rows[1].detail, null, 'a detail with nothing left is stored as NULL');
  assert.equal(cap.lines.length, 3);
  assert.match(cap.lines[0], /WARN audit: dropped detail key password on admin_login$/);
  assert.match(cap.lines[1], /WARN audit: dropped detail key nested on admin_login$/);
  assert.match(cap.lines[2], /WARN audit: dropped detail key replaced_session on admin_login$/);
  assert.deepEqual(findLeaks(cap.text() + JSON.stringify(db.rows)), []);
});

// ---- T009: feature 002 rules (data-model.md "Audit events added by this feature") ----
const { applyPolicy } = require('../../lib/audit');

const W = { request_id: 'W-7KQ2MX' };
const drops = () => { const d = []; return { d, on: (event, key) => d.push(`${event}.${key}`) }; };

test('feature 002: a detail key not in the event\'s list is dropped', () => {
  const { d, on } = drops();
  const out = applyPolicy({ ...W, actor_type: 'user', actor_id: 'RG-0001', event: 'join_requested', target: 'RG-0001',
    result: 'ok', detail: { lang: 'ms', phone: '60123456789', name: 'Siti' } }, on);
  assert.deepEqual(out.detail, { lang: 'ms' });
  assert.deepEqual(d, ['join_requested.phone', 'join_requested.name']);
});

test('feature 002: actor "-" is accepted for auth_denied, by user or approver', async () => {
  const audit = createAudit();
  const db = fakeDb();
  const tx = db.tx('a');
  for (const actor_type of ['user', 'approver']) {
    await audit.append(tx, { ...W, actor_type, actor_id: '-', event: 'auth_denied', result: 'denied',
      detail: { why: actor_type === 'user' ? 'unresolved' : 'not_approver' } });
  }
  await tx.end();
  assert.deepEqual(db.rows.map(r => [r.actor_type, r.actor_id, r.target, r.detail]), [
    ['user', '-', null, '{"why":"unresolved"}'],
    ['approver', '-', null, '{"why":"not_approver"}'],
  ]);
  await assert.rejects(audit.append(db.tx('b'), { ...W, actor_type: 'admin', actor_id: '-', event: 'auth_denied', result: 'denied' }), TypeError);
  await assert.rejects(audit.append(db.tx('b'), { ...W, actor_type: 'user', actor_id: '-', event: 'auth_denied', result: 'ok' }), TypeError);
});

test('feature 002: user_approved and user_rejected keep `why` only with result denied, and only known values', () => {
  const base = { ...W, actor_type: 'approver', actor_id: 'AP-1', target: 'RG-0001' };
  for (const event of ['user_approved', 'user_rejected']) {
    const { d, on } = drops();
    const denied = applyPolicy({ ...base, event, result: 'denied', detail: { via: 'group', why: 'already_decided' } }, on);
    assert.deepEqual(denied.detail, { via: 'group', why: 'already_decided' });
    const ok = applyPolicy({ ...base, event, result: 'ok', detail: { via: 'group', why: 'already_decided' } }, on);
    assert.deepEqual(ok.detail, { via: 'group' }, `${event}: why is dropped on ok`);
    const odd = applyPolicy({ ...base, event, result: 'denied', detail: { via: 'group', why: 'because Siti said so' } }, on);
    assert.deepEqual(odd.detail, { via: 'group' }, `${event}: an unknown why value is dropped`);
    assert.deepEqual(d, [`${event}.why`, `${event}.why`]);
  }
  const { on } = drops();
  assert.deepEqual(applyPolicy({ ...base, event: 'user_approved', result: 'denied', detail: { why: 'role_refused' } }, on).detail,
    { why: 'role_refused' });
  assert.equal(applyPolicy({ ...base, event: 'user_rejected', result: 'denied', detail: { why: 'role_refused' } }, on).detail,
    null, 'role_refused is not a reject reason');
});

test('feature 002: msg_summary and the purge events take no target', () => {
  for (const event of ['msg_summary', 'registrations_purged', 'users_purged', 'outcomes_dropped']) {
    assert.throws(() => applyPolicy({ ...W, actor_type: 'system', actor_id: 'system', event, result: 'ok', target: 'x' }), TypeError);
  }
});
