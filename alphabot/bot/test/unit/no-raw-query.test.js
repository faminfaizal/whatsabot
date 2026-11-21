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
  'server.js', 'cli.js',
];

// Comments may mention the forbidden words; code may not.
const code = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

test('the scanned file list is the real one', () => {
  assert.ok(files.length >= 15 && files.includes(path.join('lib', 'db.js')) && files.includes('cli.js'));
});

test('no .query( anywhere in the app code', () => {
  for (const f of files) assert.doesNotMatch(code(f), /\.query\s*\(/, f);
});

test('no multipleStatements: true anywhere in the app code', () => {
  for (const f of files) assert.doesNotMatch(code(f), /multipleStatements\s*:\s*true/, f);
  assert.match(code(path.join('lib', 'db.js')), /multipleStatements:\s*false/, 'the pool sets it to false explicitly');
});
