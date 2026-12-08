// csv.js — small RFC 4180 CSV reader/writer (quoted fields, "" escapes, commas and newlines inside quotes).
// Replaces the naive split(',') that broke on names like "Tan, Ah Kow".
'use strict';

// Returns an array of rows (arrays of trimmed strings). Blank lines are skipped; a leading BOM is dropped.
function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [], field = '', quoted = false, wasQuoted = false;

  const endField = () => { row.push(wasQuoted ? field : field.trim()); field = ''; wasQuoted = false; };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }   // escaped quote
        else quoted = false;
      } else field += c;
    } else if (c === '"' && field.trim() === '') { quoted = true; wasQuoted = true; field = ''; }
    else if (c === ',') endField();
    else if (c === '\n') endRow();
    else if (c === '\r') { if (src[i + 1] === '\n') i++; endRow(); }
    else field += c;
  }
  if (field !== '' || row.length) endRow();
  return rows;
}

// One field, quoted only when it has to be
const csvField = v => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
};

const toCsv = rows => rows.map(r => r.map(csvField).join(',')).join('\n');

module.exports = { parseCsv, toCsv };
