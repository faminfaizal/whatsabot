// Run: node --test approvalDb.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const createApprovalDb = require('./approvalDb');

const sample = (o = {}) => ({
  clientJid: '60123456789@c.us', name: 'Ahmad Faiz', carReg: 'WXY1234',
  start: '2026-11-01', end: '2026-11-30', justification: 'Night shift', ...o,
});
const fresh = () => { const db = new Database(':memory:'); return { db, a: createApprovalDb(db) }; };
const backdate = (db, ref, col, ms) =>
  db.prepare(`UPDATE approval_log SET ${col} = ? WHERE ref_no = ?`).run(new Date(Date.now() - ms).toISOString(), ref);

test('ref numbers are sequential and normalise', () => {
  const { a } = fresh();
  assert.equal(a.createRequest(sample(), 36), 'PP-0001');
  assert.equal(a.createRequest(sample(), 36), 'PP-0002');
  for (const x of ['2', '0002', 'PP-0002', 'pp2', ' PP0002 ']) assert.equal(a.normalizeRef(x), 'PP-0002');
  for (const x of ['', 'abc', 'PP-', '12a']) assert.equal(a.normalizeRef(x), null);
});

test('timeout must be 1–48h', () => {
  const { a } = fresh();
  for (const h of [0, 49, 'x', undefined]) assert.throws(() => a.createRequest(sample(), h), RangeError);
  assert.doesNotThrow(() => a.createRequest(sample(), 48));
});

test('end date before start is rejected by the db', () => {
  const { a } = fresh();
  assert.throws(() => a.createRequest(sample({ start: '2026-11-30', end: '2026-11-01' }), 36));
  assert.equal(a.getLog('PP-0001'), null, 'transaction rolled back');
});

test('first admin wins; second sees who decided', () => {
  const { a } = fresh();
  const ref = a.createRequest(sample(), 36);
  assert.deepEqual(a.approve(ref, 'Siti', 'Bay B2 only'), { ok: true });
  const second = a.approve(ref, 'Raj', 'ok');
  assert.equal(second.ok, false);
  assert.equal(second.current.approver_name, 'Siti');
  assert.equal(a.reject(ref, 'Raj', 'no').ok, false);
  const r = a.getRequest(ref);
  assert.equal(r.status, 'APPROVED');
  assert.equal(r.remark, 'Bay B2 only');
});

test('approve without remark stores null; unknown ref fails cleanly', () => {
  const { a } = fresh();
  const ref = a.createRequest(sample(), 36);
  assert.equal(a.approve(ref, 'Siti').ok, true);
  assert.equal(a.getRequest(ref).remark, null);
  assert.deepEqual(a.approve('PP-9999', 'Siti'), { ok: false, current: null });
});

test('reject requires a reason', () => {
  const { a } = fresh();
  const ref = a.createRequest(sample(), 36);
  assert.throws(() => a.reject(ref, 'Siti', '  '));
  assert.equal(a.reject(ref, 'Siti', 'Car park full').ok, true);
  assert.equal(a.getRequest(ref).reject_reason, 'Car park full');
});

test('expired requests cannot be approved and are returned once by expireDue', () => {
  const { db, a } = fresh();
  const ref = a.createRequest(sample(), 36);
  const other = a.createRequest(sample(), 36);
  a.setGroupMsgId(ref, 'grp-msg-1');
  backdate(db, ref, 'expires_at', 1000);
  assert.equal(a.approve(ref, 'Siti').ok, false);
  const expired = a.expireDue();
  assert.deepEqual(expired, [{ ref_no: ref, client_jid: '60123456789@c.us', group_msg_id: 'grp-msg-1' }]);
  assert.deepEqual(a.expireDue(), [], 'not returned twice');
  assert.equal(a.getLog(ref).status, 'EXPIRED');
  assert.equal(a.getLog(other).status, 'PENDING');
});

test('quote-reply lookup by group message id', () => {
  const { a } = fresh();
  const ref = a.createRequest(sample(), 36);
  a.setGroupMsgId(ref, 'true_1203@g.us_ABC');
  assert.equal(a.findRefByGroupMsg('true_1203@g.us_ABC'), ref);
  assert.equal(a.findRefByGroupMsg('nope'), null);
});

test('findPendingByClient only matches live pending requests for same client + car', () => {
  const { db, a } = fresh();
  const ref = a.createRequest(sample(), 36);
  assert.equal(a.findPendingByClient('60123456789@c.us', 'WXY1234'), ref);
  assert.equal(a.findPendingByClient('60123456789@c.us', 'ABC1'), null, 'other car');
  assert.equal(a.findPendingByClient('60199999999@c.us', 'WXY1234'), null, 'other client');
  backdate(db, ref, 'expires_at', 1000);
  assert.equal(a.findPendingByClient('60123456789@c.us', 'WXY1234'), null, 'expired');
  const ref2 = a.createRequest(sample(), 36);
  a.approve(ref2, 'Siti');
  assert.equal(a.findPendingByClient('60123456789@c.us', 'WXY1234'), null, 'decided');
});

test('listUnposted returns live pending requests without a group message, oldest first', () => {
  const { db, a } = fresh();
  const r1 = a.createRequest(sample(), 36);
  const r2 = a.createRequest(sample(), 36);
  const r3 = a.createRequest(sample(), 36);
  const r4 = a.createRequest(sample(), 36);
  a.setGroupMsgId(r2, 'posted');
  a.approve(r3, 'Siti');
  backdate(db, r4, 'expires_at', 1000);
  assert.deepEqual(a.listUnposted(), [r1]);
});

test('listUndelivered returns decided requests whose client is not yet notified', () => {
  const { db, a } = fresh();
  const approved = a.createRequest(sample(), 36);
  const rejected = a.createRequest(sample(), 36);
  const expired = a.createRequest(sample(), 36);
  const pending = a.createRequest(sample(), 36);
  const notified = a.createRequest(sample(), 36);
  a.approve(approved, 'Siti');
  a.reject(rejected, 'Siti', 'full');
  backdate(db, expired, 'expires_at', 1000); a.expireDue();
  a.approve(notified, 'Siti'); a.markClientNotified(notified);
  assert.deepEqual(a.listUndelivered(), [approved, rejected, expired]);
  assert.ok(pending);
});

test('purge waits for client notification, then removes all PII', () => {
  const { db, a } = fresh();
  const ref = a.createRequest(sample(), 36);
  const pending = a.createRequest(sample(), 36);
  a.approve(ref, 'Siti', 'ok');
  a.setPdfPath(ref, 'D:/whatsabot/permits/PP-0001.pdf');
  assert.deepEqual(a.listPurgeable(), [], 'not before client is notified');
  assert.equal(a.markClientNotified(ref), true);
  assert.equal(a.markClientNotified(ref), false, 'first notification time kept');
  const [row] = a.listPurgeable();
  assert.equal(row.ref_no, ref);
  assert.equal(row.pdf_path, 'D:/whatsabot/permits/PP-0001.pdf');
  assert.equal(a.purgeRow(ref), true);
  assert.equal(a.purgeRow(ref), false, 'idempotent');
  assert.equal(a.getRequest(ref), null);
  const log = a.getLog(ref);
  assert.ok(log.purged_at);
  const logText = JSON.stringify(log);
  for (const pii of ['Ahmad', 'WXY1234', '60123456789', 'Night shift']) assert.ok(!logText.includes(pii), pii);
  assert.deepEqual(a.listPurgeable(), []);
  assert.ok(a.getRequest(pending), 'pending request untouched');
});

test('force purge after 7 days if client was never notified', () => {
  const { db, a } = fresh();
  const ref = a.createRequest(sample(), 36);
  a.reject(ref, 'Siti', 'no');
  backdate(db, ref, 'decided_at', 6 * 864e5);
  assert.deepEqual(a.listPurgeable(), []);
  backdate(db, ref, 'decided_at', 7 * 864e5 + 1000);
  assert.equal(a.listPurgeable()[0].ref_no, ref);
});

test('survives restart: schema is idempotent and data persists', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'appr-')), 'test.db');
  let db = new Database(file);
  const ref = createApprovalDb(db).createRequest(sample(), 36);
  db.close();
  db = new Database(file);
  const a = createApprovalDb(db);
  assert.equal(a.getLog(ref).status, 'PENDING');
  assert.equal(a.createRequest(sample(), 36), 'PP-0002');
  db.close();
});

test('listLog: newest first, status filter, paging, total, and no PII columns', () => {
  const { a } = fresh();
  const refs = [1, 2, 3, 4].map(() => a.createRequest(sample(), 36));
  a.approve(refs[0], 'Siti', 'Bay B2');
  a.reject(refs[1], 'Siti', 'Car park full');

  const all = a.listLog();
  assert.equal(all.total, 4);
  assert.deepEqual(all.rows.map(r => r.ref_no), ['PP-0004', 'PP-0003', 'PP-0002', 'PP-0001']);
  assert.deepEqual(Object.keys(all.rows[0]).sort(), ['approver_name', 'client_notified_at', 'created_at', 'decided_at',
    'expires_at', 'permit_end', 'permit_start', 'purged_at', 'ref_no', 'request_type', 'status']);
  const text = JSON.stringify(all);
  for (const pii of ['Ahmad', 'WXY1234', '60123456789', 'Night shift', 'Bay B2', 'Car park full']) assert.ok(!text.includes(pii), pii);

  assert.deepEqual(a.listLog({ status: 'approved' }).rows.map(r => r.ref_no), ['PP-0001']);
  assert.equal(a.listLog({ status: 'PENDING' }).total, 2);
  const page2 = a.listLog({ limit: 2, offset: 2 });
  assert.deepEqual(page2.rows.map(r => r.ref_no), ['PP-0002', 'PP-0001']);
  assert.equal(page2.total, 4);
  assert.equal(a.listLog({ limit: 9999 }).rows.length, 4, 'limit is capped, not rejected');
  assert.throws(() => a.listLog({ status: 'DROP TABLE' }), /status must be one of/);
});

// ── cancel, reminders, own requests, migration ───────────
const CLIENT_A = '60111111111@c.us';
const CLIENT_B = '60122222222@c.us';

test('cancel: owner can withdraw a pending request; others and decided requests cannot', () => {
  const { a } = fresh();
  const mine = a.createRequest({ ...sample(), clientJid: CLIENT_A }, 36);
  assert.deepEqual(a.cancel(mine, CLIENT_B), { ok: false, reason: 'not_found' }, 'not their request');
  assert.deepEqual(a.cancel('PP-0099', CLIENT_A), { ok: false, reason: 'not_found' });
  assert.deepEqual(a.cancel(mine, CLIENT_A), { ok: true });
  const log = a.getLog(mine);
  assert.equal(log.status, 'CANCELLED');
  assert.ok(log.decided_at && log.client_notified_at, 'marked notified so the purge can run');
  assert.equal(a.cancel(mine, CLIENT_A).reason, 'not_pending');
  assert.equal(a.approve(mine, 'Siti').ok, false, 'cannot approve a cancelled request');
  assert.equal(a.approve(mine, 'Siti').current.status, 'CANCELLED');

  const done = a.createRequest({ ...sample(), clientJid: CLIENT_A }, 36);
  a.approve(done, 'Siti');
  assert.deepEqual(a.cancel(done, CLIENT_A), { ok: false, reason: 'not_pending', status: 'APPROVED' });
  const late = a.createRequest({ ...sample(), clientJid: CLIENT_A }, 36);
  a.cancel(late, CLIENT_A);
  assert.equal(a.reject(late, 'Siti', 'too late').ok, false, 'first decision wins both ways');
});

test('a cancelled request is purged on the next run, and its group summary is listed for deletion', () => {
  const { a } = fresh();
  const ref = a.createRequest({ ...sample(), clientJid: CLIENT_A }, 36);
  a.setGroupMsgId(ref, 'true_120363@g.us_3EB0ABCDEF12');
  a.cancel(ref, CLIENT_A);
  assert.deepEqual(a.listPurgeable().map(r => [r.ref_no, r.group_msg_id]), [[ref, 'true_120363@g.us_3EB0ABCDEF12']]);
  assert.deepEqual(a.listUndelivered(), [], 'nothing to deliver for a cancellation');
});

test('listByClient: only that applicant, newest first, limited, and gone after purge', () => {
  const { a } = fresh();
  const r1 = a.createRequest({ ...sample(), clientJid: CLIENT_A }, 36);
  const r2 = a.createRequest({ ...sample(), clientJid: CLIENT_B }, 36);
  const r3 = a.createRequest({ ...sample(), clientJid: CLIENT_A, carReg: 'ABC9999' }, 36);
  assert.deepEqual(a.listByClient(CLIENT_A).map(r => r.ref_no), [r3, r1]);
  assert.equal(a.listByClient(CLIENT_A)[0].car_reg, 'ABC9999');
  assert.equal(a.listByClient(CLIENT_A, 1).length, 1);
  assert.deepEqual(a.listByClient(CLIENT_B).map(r => r.ref_no), [r2]);
  a.cancel(r1, CLIENT_A); a.purgeRow(r1);
  assert.deepEqual(a.listByClient(CLIENT_A).map(r => r.ref_no), [r3]);
});

test('reminders: due after half the time, once, only for posted pending requests', () => {
  const { db, a } = fresh();
  const ref = a.createRequest(sample(), 10);                // 10 h window
  assert.deepEqual(a.listNeedingReminder(), [], 'not yet posted to the group');
  a.setGroupMsgId(ref, 'true_120363@g.us_3EB0AAAA0001');
  assert.deepEqual(a.listNeedingReminder(), [], 'before the halfway point');
  // Move the whole window back: created 4 h ago, expires in 6 h (40% through) → not yet; created 5.1 h ago, expires in 4.9 h → due
  const shift = h => db.prepare('UPDATE approval_log SET created_at = ?, expires_at = ? WHERE ref_no = ?').run(
    new Date(Date.now() - h * 3600e3).toISOString(), new Date(Date.now() + (10 - h) * 3600e3).toISOString(), ref);
  shift(4);
  assert.deepEqual(a.listNeedingReminder(), []);
  shift(5.1);
  assert.deepEqual(a.listNeedingReminder().map(r => r.ref_no), [ref]);
  assert.equal(a.markReminded(ref), true);
  assert.equal(a.markReminded(ref), false, 'only once');
  assert.deepEqual(a.listNeedingReminder(), []);

  const done = a.createRequest(sample(), 10);
  a.setGroupMsgId(done, 'true_120363@g.us_3EB0AAAA0002');
  db.prepare('UPDATE approval_log SET created_at = ?, expires_at = ? WHERE ref_no = ?').run(
    new Date(Date.now() - 6 * 3600e3).toISOString(), new Date(Date.now() + 4 * 3600e3).toISOString(), done);
  a.approve(done, 'Siti');
  assert.deepEqual(a.listNeedingReminder(), [], 'decided requests are not reminded');
});

test('migration: an old database (no CANCELLED, no reminded_at) keeps its data and gains both', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE approval_log (
      id INTEGER PRIMARY KEY, ref_no TEXT NOT NULL UNIQUE, request_type TEXT NOT NULL DEFAULT 'PARKING_PERMIT',
      status TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED','EXPIRED')),
      permit_start TEXT NOT NULL, permit_end TEXT NOT NULL, approver_name TEXT, created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL, decided_at TEXT, client_notified_at TEXT, purged_at TEXT,
      CHECK (permit_end >= permit_start));
    CREATE TABLE approval_requests (ref_no TEXT PRIMARY KEY REFERENCES approval_log(ref_no), client_jid TEXT NOT NULL,
      applicant_name TEXT NOT NULL, car_reg TEXT NOT NULL, justification TEXT NOT NULL, remark TEXT, reject_reason TEXT,
      group_msg_id TEXT, pdf_path TEXT);
    INSERT INTO approval_log (id, ref_no, status, permit_start, permit_end, approver_name, created_at, expires_at, decided_at)
      VALUES (1, 'PP-0001', 'APPROVED', '2026-11-01', '2026-11-30', 'Siti', '2026-10-25T00:00:00.000Z', '2099-01-01T00:00:00.000Z', '2026-10-25T01:00:00.000Z'),
             (2, 'PP-0002', 'PENDING', '2026-11-01', '2026-11-30', NULL, '2026-10-26T00:00:00.000Z', '2099-01-01T00:00:00.000Z', NULL);
    INSERT INTO approval_requests (ref_no, client_jid, applicant_name, car_reg, justification) VALUES ('PP-0002', '${CLIENT_A}', 'Ahmad', 'WXY1234', 'Night shift duty');
  `);
  const a = createApprovalDb(db);
  assert.equal(a.getLog('PP-0001').approver_name, 'Siti');
  assert.equal(a.getLog('PP-0001').status, 'APPROVED');
  assert.equal(a.getRequest('PP-0002').applicant_name, 'Ahmad', 'request details still join to the rebuilt log');
  assert.deepEqual(a.cancel('PP-0002', CLIENT_A), { ok: true }, 'CANCELLED now allowed by the CHECK');
  assert.ok(db.prepare('PRAGMA table_info(approval_log)').all().some(c => c.name === 'reminded_at'));
  assert.equal(a.createRequest(sample(), 36), 'PP-0003', 'numbering continues');
  assert.equal(createApprovalDb(db).getLog('PP-0002').status, 'CANCELLED', 'running it again changes nothing');
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1, 'foreign keys are back on after the rebuild');
});
