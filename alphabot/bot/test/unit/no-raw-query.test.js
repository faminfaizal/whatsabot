'use strict';
// T079 / constitution VII (v1.0.3): prepared statements only. No .query( and no multipleStatements: true under lib/,
// server.js or cli.js. migrate.js is the one allowed exception (it runs committed migration files).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const files = [
  ...fs.readdirSync(path.join(ROOT, 'lib')).filter(f => f.endsWith('.js')).map(f => path.join('lib', f)),
  ...fs.readdirSync(path.join(ROOT, 'lib', 'wa')).filter(f => f.endsWith('.js')).map(f => path.join('lib', 'wa', f)),   // feature 002 (T058)
  ...fs.readdirSync(path.join(ROOT, 'lib', 'gateway')).filter(f => f.endsWith('.js')).map(f => path.join('lib', 'gateway', f)),   // feature 004 (T058)
  ...fs.readdirSync(path.join(ROOT, 'lib', 'monitor')).filter(f => f.endsWith('.js')).map(f => path.join('lib', 'monitor', f)),   // feature 005 (T046)
  'server.js', 'cli.js',
];

// Comments may mention the forbidden words; code may not.
const code = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

test('the scanned file list is the real one', () => {
  assert.ok(files.length >= 15 && files.includes(path.join('lib', 'db.js')) && files.includes('cli.js'));
  for (const f of ['registrationStore.js', 'registrationService.js', 'userService.js', 'roleService.js', 'settingsService.js',
    'retention.js', 'waService.js', path.join('wa', 'router.js'), path.join('wa', 'connection.js'), path.join('wa', 'approvals.js')]) {
    assert.ok(files.includes(path.join('lib', f)), `feature 002 file ${f} is scanned`);
  }
  for (const f of ['teamStore.js', 'teamService.js', 'teamSendService.js', path.join('wa', 'teamSender.js')]) {
    assert.ok(files.includes(path.join('lib', f)), `feature 003 file ${f} is scanned`);
  }
  for (const f of ['catalogStore.js', 'catalogService.js', 'commandService.js', 'executor.js', 'ratelimit.js']) {
    assert.ok(files.includes(path.join('lib', 'gateway', f)), `feature 004 file ${f} is scanned`);
  }
});

test('feature 005: the monitor files are scanned, and the only SQL in lib/monitor is auditQuery.js, read-only and time-limited', () => {
  for (const f of ['auditQuery.js', 'auditService.js', 'exportService.js', 'overviewService.js', 'retentionService.js', 'upstreamHealth.js', 'filters.js', 'csv.js']) {
    assert.ok(files.includes(path.join('lib', 'monitor', f)), `feature 005 file ${f} is scanned`);
  }
  const monitor = files.filter(f => f.startsWith(path.join('lib', 'monitor')));
  const only = path.join('lib', 'monitor', 'auditQuery.js');
  for (const f of monitor.filter(x => x !== only)) {
    assert.doesNotMatch(code(f), /\b(SELECT|INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE)\b[^'"`\n]*\b(FROM|INTO|SET|TABLE)\b/, `${f} holds no SQL`);
    assert.doesNotMatch(code(f), /\.execute\s*\(/, `${f} runs no statement itself`);
  }
  const sql = code(only);
  assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE|CALL|GRANT)\b/, 'auditQuery.js only reads');
  const selects = sql.match(/`SELECT[^`]*`|'SELECT[^']*'/g) || [];
  assert.ok(selects.length >= 15, `${selects.length} statements found`);
  for (const s of selects) assert.match(s, /SELECT \$\{hint\(MS_(PAGE|FIGURES)\)\}/, `a statement has no time limit: ${s.slice(0, 60)}`);
  assert.match(sql, /x\.execute\(sql, params\)/, 'statements go through execute');
});

test('no .query( anywhere in the app code', () => {
  for (const f of files) assert.doesNotMatch(code(f), /\.query\s*\(/, f);
});

test('no multipleStatements: true anywhere in the app code', () => {
  for (const f of files) assert.doesNotMatch(code(f), /multipleStatements\s*:\s*true/, f);
  assert.match(code(path.join('lib', 'db.js')), /multipleStatements:\s*false/, 'the pool sets it to false explicitly');
});
