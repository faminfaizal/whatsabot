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

test('no .query( anywhere in the app code', () => {
  for (const f of files) assert.doesNotMatch(code(f), /\.query\s*\(/, f);
});

test('no multipleStatements: true anywhere in the app code', () => {
  for (const f of files) assert.doesNotMatch(code(f), /multipleStatements\s*:\s*true/, f);
  assert.match(code(path.join('lib', 'db.js')), /multipleStatements:\s*false/, 'the pool sets it to false explicitly');
});
