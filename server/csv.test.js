// Run: node --test csv.test.js   (from the server folder)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, toCsv } = require('./csv');

test('plain rows, CRLF, BOM, blank lines and trailing newline', () => {
  assert.deepEqual(parseCsv('﻿number,name\r\n60123,Ali\r\n\r\n60124,Siti\r\n'), [['number', 'name'], ['60123', 'Ali'], ['60124', 'Siti']]);
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('a,b'), [['a', 'b']]);
});

test('quoted fields keep commas, quotes and newlines', () => {
  assert.deepEqual(parseCsv('number,name\n60123,"Tan, Ah Kow"\n60124,"He said ""hi"""\n60125,"two\nlines"'),
    [['number', 'name'], ['60123', 'Tan, Ah Kow'], ['60124', 'He said "hi"'], ['60125', 'two\nlines']]);
});

test('unquoted values are trimmed, quoted ones keep their inner spaces; empty fields stay', () => {
  assert.deepEqual(parseCsv(' a , b ,,c\n"  x  ",y,'), [['a', 'b', '', 'c'], ['  x  ', 'y', '']]);
});

test('toCsv quotes only when needed and round-trips through parseCsv', () => {
  const rows = [['number', 'name', 'note'], ['60123', 'Tan, Ah Kow', 'says "hi"'], ['60124', 'Siti', 'line1\nline2'], ['60125', '', '']];
  const text = toCsv(rows);
  assert.ok(text.includes('"Tan, Ah Kow"') && text.includes('"says ""hi"""'));
  assert.ok(text.includes('60124,Siti,'), 'plain fields are not quoted');
  assert.deepEqual(parseCsv(text), rows);
});
