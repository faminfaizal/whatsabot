'use strict';
// CSV for the audit export (feature 005, research M6; FR-016). UTF-8 with a BOM so a spreadsheet reads it as UTF-8, CRLF
// lines, every cell quoted with `"` doubled. A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return
// gets a leading `'`, so a spreadsheet shows it as text and never runs it as a formula. Numbers are written as they are.

const BOM = '﻿';
const EOL = '\r\n';
const COLUMNS = Object.freeze(['id', 'time_utc', 'request_ref', 'actor_type', 'actor', 'actor_name', 'event', 'target', 'target_name',
  'command', 'values', 'upstream', 'upstream_name', 'http_status', 'duration_ms', 'bytes', 'result', 'detail', 'client_ip', 'prev_hash', 'hash']);
const FORMULA_START = /^[=+\-@\t\r]/;

function cell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') return `"${value}"`;
  let s = String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const header = () => COLUMNS.map(cell).join(',') + EOL;
const row = values => values.map(cell).join(',') + EOL;

module.exports = { BOM, EOL, COLUMNS, cell, header, row };
