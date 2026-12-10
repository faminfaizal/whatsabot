'use strict';
// T003: feature 005's schema and query store against real MySQL (throwaway mysql:9.3, through bot/test/db/run.sh): migration 008,
// the app account's privileges, the intended index for each list query, id ranges, the time limit, names, counts.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const h = require('./harness');
const { auditQuery, TooBroadError } = require('../../lib/monitor/auditQuery');

const ROWS = 3000;
const NOW = Date.UTC(2026, 11, 8, 8, 0, 0);
const MIN = 60_000;
const START = NOW - ROWS * MIN;   // row i is at START + i minutes, so ids and times rise together

let pool, root, app;
test.before(async () => {
  if (await h.migrateOnce() !== 0) throw new Error('migrations failed');
  pool = h.appPool();
  root = await h.connect('root');
  app = await h.connect('app');
  await root.query('DELETE FROM alphabot_audit.audit_log');   // the throwaway test database only
  await root.query('ALTER TABLE alphabot_audit.audit_log AUTO_INCREMENT = 1');
  const cols = ['ts', 'request_id', 'actor_type', 'actor_id', 'event', 'target', 'command', 'result', 'prev_hash', 'hash'];
  for (let from = 0; from < ROWS; from += 500) {
    const rows = [];
    const params = [];
    for (let i = from; i < Math.min(ROWS, from + 500); i++) {
      const digest = crypto.createHash('sha256').update(String(i)).digest('hex');
      rows.push(`(${cols.map(() => '?').join(', ')})`);
      params.push(new Date(START + i * MIN), `Q-${String(i).padStart(6, '0')}`, 'user', i % 100 === 7 ? 'U-7' : (i % 2 ? 'U-1' : 'U-2'),
        'command_ok', i % 100 === 11 ? 'U-99' : null, i % 100 === 9 ? 'RARE CMD' : 'OLT LIST', i % 100 === 13 ? 'rate_limited' : 'ok', digest, digest);
    }
    await root.execute(`INSERT INTO alphabot_audit.audit_log (${cols.join(', ')}) VALUES ${rows.join(', ')}`, params);
  }
  await root.query('ANALYZE TABLE alphabot_audit.audit_log');
});
test.after(async () => { await root.end(); await app.end(); await pool.end(); });

test('migration 008 applies on top of 007, and a second run skips it', async () => {
  const out = [];
  assert.equal(await h.runMigrateAgain(line => out.push(line)), 0);
  assert.ok(out.includes('skip 008_audit_indexes'), out.join('\n'));
  assert.equal(out.at(-1), 'ok');
});

test('the four indexes exist with their columns, and the older ones are untouched', async () => {
  const [rows] = await root.execute(`SELECT INDEX_NAME AS name, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
    FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = 'alphabot_audit' AND TABLE_NAME = 'audit_log' GROUP BY INDEX_NAME`);
  const byName = Object.fromEntries(rows.map(r => [r.name, r.cols]));
  assert.equal(byName.ix_audit_actor, 'actor_id,id');
  assert.equal(byName.ix_audit_command, 'command,id');
  assert.equal(byName.ix_audit_target, 'target,id');
  assert.equal(byName.ix_audit_result, 'result,id');
  for (const old of ['PRIMARY', 'ix_audit_ts', 'ix_audit_request', 'ix_audit_event_ts']) assert.ok(byName[old], `${old} is still there`);
});

test('the app account still has only SELECT and INSERT on the audit', async () => {
  const [grants] = await app.query('SHOW GRANTS FOR CURRENT_USER()');
  const line = grants.map(g => Object.values(g)[0]).find(g => /ON `alphabot_audit`\.(\*|`audit_log`)/.test(g));
  assert.match(line, /GRANT SELECT, INSERT ON `alphabot_audit`\.(\*|`audit_log`)/);   // mysql-setup.sql grants on the schema
  await assert.rejects(app.execute("UPDATE alphabot_audit.audit_log SET result = 'ok' WHERE id = 1"), e => e.errno === 1142);
  await assert.rejects(app.execute('DELETE FROM alphabot_audit.audit_log WHERE id = 1'), e => e.errno === 1142);
  await assert.rejects(app.query('ALTER TABLE alphabot_audit.audit_log ADD INDEX ix_x (bytes)'), e => e.errno === 1142);
});

// Runs a query-store function against a spy that keeps the SQL, then EXPLAINs the last statement it sent.
async function plan(fn) {
  const seen = [];
  const spy = { execute: async (sql, params) => { seen.push({ sql, params }); return pool.execute(sql, params); } };
  await fn(spy);
  const { sql, params } = seen.at(-1);
  const [rows] = await pool.execute(`EXPLAIN ${sql}`, params);
  return rows[0];
}

test('each list query uses its intended index with no filesort', async () => {
  const cases = [
    ['actor', { actor: 'U-7' }, 'ix_audit_actor'],
    ['command', { command: 'RARE CMD' }, 'ix_audit_command'],
    ['target', { target: 'U-99' }, 'ix_audit_target'],
    ['result', { result: 'rate_limited' }, 'ix_audit_result'],
    ['ref', { ref: 'Q-000042' }, 'ix_audit_request'],
  ];
  for (const [name, filters, index] of cases) {
    const row = await plan(spy => auditQuery.page(spy, filters));
    assert.equal(row.key, index, `${name}: ${row.key}`);
    assert.doesNotMatch(String(row.Extra), /filesort/, `${name}: ${row.Extra}`);
  }
  const period = await plan(spy => auditQuery.page(spy, { fromTs: new Date(START + 100 * MIN), toTs: new Date(START + 200 * MIN) }));
  assert.equal(period.key, 'PRIMARY');
  assert.doesNotMatch(String(period.Extra), /filesort/);
  const together = await plan(spy => auditQuery.page(spy, { actor: 'U-7', result: 'ok' }));
  assert.doesNotMatch(String(together.Extra), /filesort/);
  const activity = await plan(spy => auditQuery.activity(spy, {}));
  assert.doesNotMatch(String(activity.Extra), /filesort/);
});

test('a period becomes the right id range, and an empty period is empty', async () => {
  const from = new Date(START + 100 * MIN);
  const to = new Date(START + 200 * MIN);    // the end day is exclusive: ids with ts below it
  const range = await auditQuery.idRange(pool, from, to);
  assert.deepEqual(range, { empty: false, lo: 101, hi: 201 });
  const page = await auditQuery.page(pool, { fromTs: from, toTs: to }, { limit: 200 });
  assert.equal(page.rows.length, 100);
  assert.equal(page.rows[0].id, 200);
  assert.equal(page.rows.at(-1).id, 101);
  assert.equal(page.more, false);
  const after = await auditQuery.idRange(pool, new Date(NOW + 10 * MIN), null);
  assert.equal(after.empty, true);
  assert.deepEqual(await auditQuery.page(pool, { fromTs: new Date(NOW + 10 * MIN) }), { rows: [], more: false });
  const open = await auditQuery.idRange(pool, from, new Date(NOW + 10 * MIN));
  assert.equal(open.hi, null, 'nothing at or after the end: open-ended');
});

test('paging newest first with "before" walks the whole log once', async () => {
  let before = null;
  let seen = 0;
  let last = Infinity;
  for (;;) {
    const page = await auditQuery.page(pool, {}, { before, limit: 1000 });
    for (const r of page.rows) { assert.ok(r.id < last); last = r.id; seen += 1; }
    if (!page.more) break;
    before = page.rows.at(-1).id;
  }
  assert.equal(seen, ROWS);
});

test('a statement that runs out of time fails with errno 3024, which the store turns into "too broad"', async () => {
  const heavy = 'SELECT /*+ MAX_EXECUTION_TIME(50) */ COUNT(*) AS n FROM alphabot_audit.audit_log a, alphabot_audit.audit_log b, alphabot_audit.audit_log c'
    + ' WHERE MD5(CONCAT(a.id, b.id, c.id)) LIKE \'ffffffff%\'';   // a condition on all three: the count can't be shortcut
  await assert.rejects(pool.execute(heavy), e => e.errno === 3024);
  const slow = { execute: () => pool.execute(heavy) };
  for (const call of [() => auditQuery.maxId(slow, {}), () => auditQuery.count(slow, {}, 100), () => auditQuery.page(slow, {}),
    () => auditQuery.activity(slow, {}), () => auditQuery.olderThanCount(slow, new Date())]) {
    await assert.rejects(call(), e => e instanceof TooBroadError && e.code === 'too_broad');
  }
});

test('the capped count stops at its cap, and "older than" matches a plain count', async () => {
  assert.equal(await auditQuery.count(pool, {}, 2501), 2501);
  assert.equal(await auditQuery.count(pool, {}, 5000), ROWS);
  assert.equal(await auditQuery.count(pool, { actor: 'U-7' }, 5000), 30);
  assert.equal(await auditQuery.count(pool, { target: 'U-99', result: 'ok' }, 5000), 30);
  const cutoff = new Date(START + 1000 * MIN);
  const [[plain]] = await root.execute('SELECT COUNT(*) AS n FROM alphabot_audit.audit_log WHERE ts < ?', [cutoff]);
  assert.equal(await auditQuery.olderThanCount(pool, cutoff), Number(plain.n));
  assert.equal(Number(plain.n), 1000);
});

test('chunks read oldest first under a fixed upper id', async () => {
  const upTo = await auditQuery.maxId(pool, { actor: 'U-7' });
  assert.ok(upTo > 2900);
  const first = await auditQuery.chunk(pool, { actor: 'U-7' }, { after: 0, upTo, limit: 10 });
  assert.equal(first.length, 10);
  assert.deepEqual(first.map(r => r.id), [...first.map(r => r.id)].sort((a, b) => a - b));
  const rest = await auditQuery.chunk(pool, { actor: 'U-7' }, { after: first.at(-1).id, upTo, limit: 100 });
  assert.equal(rest.length, 20);
  assert.equal(rest.at(-1).id, upTo);
});

test('names returns only id and name, and skips purged users and users without a name', async () => {
  const [[staff]] = await pool.execute("SELECT id FROM alphabot.roles WHERE name = 'STAFF'");
  const now = new Date(NOW);
  const add = async (suffix, name, purgedAt) => {
    const phone = `6019${String(process.pid % 10000).padStart(4, '0')}${suffix}`;
    const [r] = await pool.execute(
      `INSERT INTO alphabot.users (phone, name, staff_id, department, lang, role_id, state, created_at, updated_at, purged_at)
       VALUES (?, ?, 'S-1', 'NOC', 'en', ?, 'active', ?, ?, ?)`, [phone, name, staff.id, now, now, purgedAt]);
    return Number(r.insertId);
  };
  const live = await add('001', 'Ali Bakar', null);
  const gone = await add('002', 'Purged Person', now);
  const names = await auditQuery.names(pool, [live, gone, 999_999]);
  assert.deepEqual([...names.entries()], [[live, 'Ali Bakar']]);
  assert.deepEqual([...await auditQuery.names(pool, [])], []);
  assert.deepEqual([...await auditQuery.names(pool, ['x', -1, 1.5])], [], 'only whole positive ids go to SQL');
});

test('ping, span, anchorId and latestPurge read what is there', async () => {
  assert.equal(await auditQuery.ping(pool), true);
  const span = await auditQuery.span(pool);
  assert.equal(new Date(span.from).getTime(), START);
  assert.equal(new Date(span.to).getTime(), START + (ROWS - 1) * MIN);
  assert.equal(await auditQuery.anchorId(pool), null);
  assert.equal(await auditQuery.latestPurge(pool), null);
});

test('the Overview figures count staff requests only', async () => {
  const f = await auditQuery.todayFigures(pool, new Date(START));
  assert.equal(f.counts.reduce((n, c) => n + c.n, 0), ROWS);
  assert.ok(f.top.length <= 5);
  assert.equal(f.top[0].command, 'OLT LIST');
  const hourly = await auditQuery.hourly(pool, new Date(START));
  assert.equal(hourly.reduce((n, r) => n + r.n, 0), ROWS);
});

test('People today: each user\'s requests, busiest first, capped with a "more" flag', async () => {
  const all = await auditQuery.usersToday(pool, new Date(START));
  assert.deepEqual(all.rows.map(r => [r.ref, r.total, r.ok, r.error, r.refused, r.rateLimited]),
    [['U-2', 1500, 1500, 0, 0, 0], ['U-1', 1470, 1470, 0, 0, 0], ['U-7', 30, 30, 0, 0, 0]]);
  assert.equal(all.more, false);
  assert.equal(new Date(all.rows[1].lastAt).getTime(), START + 2999 * MIN, 'U-1\'s newest row');
  const two = await auditQuery.usersToday(pool, new Date(START), { limit: 2 });
  assert.deepEqual(two.rows.map(r => r.ref), ['U-2', 'U-1']);
  assert.equal(two.more, true);
});
