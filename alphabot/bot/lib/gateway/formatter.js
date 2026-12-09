'use strict';
// Turns an upstream answer into WhatsApp text (feature 004, research G11; constitution IX). Input is already redacted
// parsed JSON, or text. Output settings (data-model.md commands.output): { format: 'kv' | 'table' | 'raw', columns?,
// listField?, title? }.
//
//   format(data, output)  → { empty: true } | { empty: false, text, csv: string | null }
//   toReply(formatted, { keyword, caption })  → { text } or { text: caption, doc: { name, mime, buffer } } when too long

const MAX_ROWS = 200;
const MAX_COLUMNS = 8;
const DEFAULT_COLUMNS = 6;
const MAX_CELL = 32;
const MAX_KV_ITEMS = 50;
const LONG_REPLY = 3500;

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isEmpty = v => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || (isObject(v) && !Object.keys(v).length);
// Control characters and the monospace fence can't be allowed to change how the message shows.
const clean = s => String(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/```/g, "'''");
const scalar = v => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function flatten(obj, prefix = '', out = [], depth = 0) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isObject(v) && depth < 4) flatten(v, key, out, depth + 1);
    else if (Array.isArray(v)) out.push([key, v.every(x => x === null || typeof x !== 'object') ? v.map(scalar).join(', ') : JSON.stringify(v)]);
    else out.push([key, scalar(v)]);
  }
  return out;
}

const kvText = obj => flatten(obj).map(([k, v]) => `${k}: ${v}`).join('\n');

function kv(data) {
  if (isObject(data)) return kvText(data);
  if (Array.isArray(data)) {
    const items = data.slice(0, MAX_KV_ITEMS).map(x => (isObject(x) ? kvText(x) : scalar(x)));
    const more = data.length > MAX_KV_ITEMS ? `\n… ${data.length - MAX_KV_ITEMS} more` : '';
    return items.join(items.some(i => i.includes('\n')) ? '\n\n' : '\n') + more;
  }
  return scalar(data);
}

// The rows of a table: listField, the data itself when it is a list, or its first list-valued property.
function rowsOf(data, listField) {
  if (listField && isObject(data)) return Array.isArray(data[listField]) ? data[listField] : null;
  if (Array.isArray(data)) return data;
  if (isObject(data)) return Object.values(data).find(Array.isArray) || null;
  return null;
}

const cut = s => (s.length > MAX_CELL ? `${s.slice(0, MAX_CELL - 1)}…` : s);
// A cell beginning with = + - @ would run as a formula in a spreadsheet, so it is quoted as text.
const csvCell = v => {
  const s = /^[=+\-@\t]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function table(data, output) {
  const rows = rowsOf(data, output.listField);
  if (!rows) return null;
  if (!rows.length) return { empty: true };
  const objects = rows.every(isObject);
  const columns = objects
    ? (output.columns && output.columns.length ? output.columns : Object.keys(rows[0]).slice(0, DEFAULT_COLUMNS)).slice(0, MAX_COLUMNS)
    : ['value'];
  const cells = rows.map(r => columns.map(c => clean(scalar(objects ? r[c] : r)).replace(/\n/g, ' ')));
  const shown = cells.slice(0, MAX_ROWS).map(r => r.map(cut));
  const heads = columns.map(c => cut(clean(c)));
  const widths = heads.map((h, i) => Math.max(h.length, ...shown.map(r => r[i].length)));
  const line = r => r.map((v, i) => v.padEnd(widths[i])).join('  ').trimEnd();
  const more = rows.length > MAX_ROWS ? `\n… ${rows.length - MAX_ROWS} more rows` : '';
  const text = `\`\`\`\n${[line(heads), ...shown.map(line)].join('\n')}\n\`\`\`${more}`;
  const csv = [columns, ...cells].map(r => r.map(csvCell).join(',')).join('\r\n');
  return { empty: false, text, csv };
}

function format(data, output = {}) {
  if (isEmpty(data)) return { empty: true };
  const title = output.title ? `*${clean(output.title)}*\n` : '';
  if (typeof data === 'string') return { empty: false, text: title + clean(data), csv: null };
  if (output.format === 'table') {
    const t = table(data, output);
    if (t) return t.empty ? t : { ...t, text: title + t.text };
  }
  if (output.format === 'raw') return { empty: false, text: title + clean(JSON.stringify(data, null, 2)), csv: null };
  return { empty: false, text: title + clean(kv(data)), csv: null };
}

const fileName = (keyword, ext) => `${keyword.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'result'}.${ext}`;

// Over 3,500 characters the answer goes as a file (constitution IX): .csv for a table, else .txt.
function toReply({ text, csv }, { keyword, caption }) {
  if (text.length <= LONG_REPLY) return { text };
  const asCsv = csv !== null && csv !== undefined;
  return {
    text: caption,
    doc: { name: fileName(keyword, asCsv ? 'csv' : 'txt'), mime: asCsv ? 'text/csv' : 'text/plain', buffer: Buffer.from(asCsv ? csv : text, 'utf8') },
  };
}

module.exports = { format, toReply, LONG_REPLY, MAX_ROWS };
