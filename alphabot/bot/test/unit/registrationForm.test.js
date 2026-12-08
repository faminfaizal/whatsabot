'use strict';
// T031 (research W13; FR-016a, FR-018): only what the US2 functional test can't reach cheaply: label forms in
// both languages, labels only at the start of a line, each limit at its edge, and character cleaning.
const test = require('node:test');
const assert = require('node:assert/strict');
const form = require('../../lib/wa/registrationForm');

const filled = ({ name = 'Siti Aminah', staffId = 'S-1234', department = 'NOC', reason = 'Check OLT status' } = {}) =>
  `JOIN\nName: ${name}\nStaff ID: ${staffId}\nDepartment: ${department}\nReason: ${reason}`;

test('EN and BM labels, with *bold* markers and any case, parse to the same fields', () => {
  const bm = form.parse('DAFTAR\n*Nama:* Siti Aminah\n_No. Staf:_ S-1234\nJABATAN: NOC\n~Sebab~: Semak status OLT');
  assert.deepEqual(bm, { fields: { name: 'Siti Aminah', staffId: 'S-1234', department: 'NOC', reason: 'Semak status OLT' },
    problems: [], lang: 'ms' });
  const en = form.parse('*Name*: Siti\nstaff no: S/12\nDept: NOC\nReason: x y z');
  assert.deepEqual(en.problems, []);
  assert.equal(en.lang, 'en', 'no keyword: English labels give English');
  assert.equal(form.parse('Nama: Siti\nNo Staf: S1\nJabatan: NOC\nTujuan: semak').lang, 'ms', 'no keyword: BM labels give BM');
});

test('a submission needs a label at the start of a line; JOIN/DAFTAR alone is a keyword, not a submission', () => {
  assert.equal(form.isSubmission('Name: Siti'), true);
  assert.equal(form.isSubmission('JOIN\nName:'), true, 'the empty template sent back counts (and fails validation)');
  assert.equal(form.isSubmission('hello, my Name: Siti'), false, 'a label mid-line is not a label');
  assert.equal(form.isSubmission('JOIN'), false);
  assert.equal(form.keyword(' *join* '), 'en');
  assert.equal(form.keyword('Daftar'), 'ms');
  assert.equal(form.keyword('join now'), null);
});

test('a label in the middle of a line stays part of the value (parking-permit lesson 3)', () => {
  const r = form.parse(filled({ reason: 'audit. Name: Someone Else' }));
  assert.equal(r.fields.name, 'Siti Aminah');
  assert.equal(r.fields.reason, 'audit. Name: Someone Else');
});

test('a reason may continue over several lines', () => {
  const r = form.parse(`${filled({ reason: 'first line' })}\nsecond line`);
  assert.equal(r.fields.reason, 'first line second line');
});

test('each limit at its edge (data-model.md registrations.*)', () => {
  const edge = (field, ok, bad) => {
    assert.deepEqual(form.parse(filled({ [field]: ok })).problems, [], `${field} ${JSON.stringify(ok).slice(0, 20)} accepted`);
    assert.deepEqual(form.parse(filled({ [field]: bad })).problems, [field], `${field} ${JSON.stringify(bad).slice(0, 20)} refused`);
  };
  edge('name', 'Ab', 'A');
  edge('name', 'a'.repeat(80), 'a'.repeat(81));
  edge('staffId', 'S1', 'S');
  edge('staffId', '1'.repeat(32), '1'.repeat(33));
  edge('staffId', 'AB/12-3', 'AB 12');
  edge('staffId', 'AB-12', 'AB_12');
  edge('department', 'IT', 'I');
  edge('department', 'd'.repeat(80), 'd'.repeat(81));
  edge('reason', 'abc', 'ab');
  edge('reason', 'r'.repeat(300), 'r'.repeat(301));
});

test('missing fields are all named, in form order', () => {
  assert.deepEqual(form.parse('JOIN\nName:\nStaff ID:\nDepartment:\nReason:').problems, ['name', 'staffId', 'department', 'reason']);
  assert.deepEqual(form.parse('Name: Siti\nReason: check').problems, ['staffId', 'department']);
});

test('control and zero-width characters are removed and whitespace collapsed', () => {
  const r = form.parse(filled({ name: 'Si\u200Bti\u0007   Ami\u202Enah', department: '\u200D\u200DN\tO C' }));
  assert.equal(r.fields.name, 'Siti Aminah');
  assert.equal(r.fields.department, 'N O C');
  assert.equal(form.clean('\u200B\u200B'), '');
  assert.deepEqual(form.parse(filled({ name: '\u200B\u200C' })).problems, ['name'], 'invisible-only text is empty');
});
