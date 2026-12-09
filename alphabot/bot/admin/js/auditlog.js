// The Audit tab (feature 005 US2, US3, US5; FR-010 to FR-016, FR-024): search every audit record by period, actor, event,
// result, target and request ref, page through the matches, open one record, export the matches as CSV, run the integrity check
// and see the retention status. Every value goes in through textContent only.
import { download, get, post } from './api.js';
import { byId, el } from './dom.js';
import { BUTTON, CELL, INPUT, NOTICE_ERROR, NOTICE_INFO, NOTICE_OK, PRIMARY, SMALL_BUTTON, field, malaysiaTime, resultWords, table, withName } from './ui.js';

const VERIFY_POLL_MS = 3000;

const FIELD_ORDER = ['id', 'ts', 'request_id', 'actor_type', 'actor_id', 'event', 'target', 'client_ip', 'command', 'params', 'upstream',
  'http_status', 'latency_ms', 'bytes', 'result', 'detail', 'prev_hash', 'hash'];

const show = value => {
  if (value === null || value === undefined) return '-';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
};

export async function initAuditLog() {
  const body = byId('audit-body');
  const filters = { from: '', to: '', actor: '', event: '', result: '', target: '', ref: '' };
  const cursors = [null];   // keyset cursors: the "before" id of each page shown so far
  let next = null;

  // ---- retention status (FR-024) ----
  const retention = el('div', { className: 'space-y-2', attrs: { 'aria-live': 'polite' } });

  async function loadRetention() {
    const out = await get('/api/audit/retention');
    if (!out.ok) { retention.replaceChildren(el('p', { className: NOTICE_ERROR, text: out.error })); return; }
    const r = out.data;
    const items = [el('p', { className: 'text-sm', text: `Records are kept for ${r.days} days. Owners and admins can change this on the Settings tab.` })];
    items.push(el('p', { className: 'text-sm', text: r.lastPurge
      ? `Last purge: ${malaysiaTime(r.lastPurge.at)}, ${r.lastPurge.deleted} records removed.`
      : 'No purge has run since the log began, or none is recorded.' }));
    if (r.stale) items.push(el('p', { className: NOTICE_ERROR, text: 'The last purge failed, or none has run in the last 48 hours. Tell the operator.' }));
    if (r.pending) {
      items.push(el('p', { className: NOTICE_INFO, text: `The period was shortened to ${r.pending.days} days. The next purge${r.pending.at ? ` (${malaysiaTime(r.pending.at)})` : ''} will remove older records. Nothing has been removed yet. To undo it, set the period back on the Settings tab before then.` }));
    }
    retention.replaceChildren(...items);
  }

  // ---- filters ----
  const text = (name, label, placeholder, max) => ({ control: el('input', { className: INPUT, attrs: { type: 'text', name, autocomplete: 'off', maxlength: String(max), placeholder } }), label });
  const from = el('input', { className: INPUT, attrs: { type: 'date', name: 'from' } });
  const to = el('input', { className: INPUT, attrs: { type: 'date', name: 'to' } });
  const actor = text('actor', 'Actor', 'U-12, system or a username', 32);
  const event = el('select', { className: INPUT, attrs: { name: 'event' } }, [el('option', { text: 'Any event', attrs: { value: '' } })]);
  const result = el('select', { className: INPUT, attrs: { name: 'result' } }, [el('option', { text: 'Any result', attrs: { value: '' } }),
    el('option', { text: 'Done', attrs: { value: 'ok' } }), el('option', { text: 'Failed', attrs: { value: 'error' } }),
    el('option', { text: 'Refused', attrs: { value: 'denied' } }), el('option', { text: 'Rate limited', attrs: { value: 'rate_limited' } })]);
  const target = text('target', 'Target', 'U-12, C-3 or a setting', 64);
  const ref = text('ref', 'Request ref', 'Q-ABC123 or PURGE', 8);
  const search = el('button', { className: PRIMARY, text: 'Search', attrs: { type: 'submit' } });
  const clear = el('button', { className: BUTTON, text: 'Clear', attrs: { type: 'button' } });
  const exportButton = el('button', { className: BUTTON, text: 'Export CSV', attrs: { type: 'button' } });
  const checkButton = el('button', { className: BUTTON, text: 'Check the log', attrs: { type: 'button' } });
  const form = el('form', { className: 'flex flex-wrap items-end gap-3', attrs: { novalidate: '' } }, [
    field('audit-from', 'From (Malaysia date)', from), field('audit-to', 'To (Malaysia date)', to), field('audit-actor', actor.label, actor.control),
    field('audit-event', 'Event', event), field('audit-result', 'Result', result), field('audit-target', target.label, target.control),
    field('audit-ref', ref.label, ref.control), search, clear]);
  const actions = el('div', { className: 'mt-3 flex flex-wrap gap-2' }, [exportButton, checkButton]);

  const message = el('p', { className: NOTICE_ERROR, attrs: { role: 'alert' } });
  message.hidden = true;
  const checkBox = el('div', { className: 'mt-3', attrs: { role: 'status' } });
  const list = table('Audit records, newest first. Times are Malaysia time.', ['Time', 'Event', 'Actor', 'Target', 'Result', 'Ref', '']);
  const newer = el('button', { className: BUTTON, text: 'Newer', attrs: { type: 'button' } });
  const older = el('button', { className: BUTTON, text: 'Older', attrs: { type: 'button' } });
  const pager = el('div', { className: 'mt-3 flex gap-2' }, [newer, older]);
  const detail = el('section', { className: 'mt-4 rounded-md border border-ab-border bg-ab-page p-4', attrs: { 'aria-label': 'Record details' } });
  detail.hidden = true;
  body.append(retention, el('div', { className: 'mt-4' }, [form, actions]), message, checkBox, el('div', { className: 'mt-4' }, [list.node, pager]), detail);

  const fail = out => {
    if (out.status === 401) { window.location.assign('index.html'); return; }
    message.textContent = out.error;
    message.hidden = false;
  };

  function readFilters() {
    filters.from = from.value; filters.to = to.value; filters.actor = actor.control.value.trim(); filters.event = event.value;
    filters.result = result.value; filters.target = target.control.value.trim(); filters.ref = ref.control.value.trim();
  }
  const currentFilters = () => Object.fromEntries(Object.entries(filters).filter(([, v]) => v));

  // ---- one record ----
  async function openRecord(id) {
    const out = await get(`/api/audit/${id}`);
    if (!out.ok) { fail(out); return; }
    message.hidden = true;
    const r = out.data;
    const names = { actor_id: r.actorName, target: r.targetName, upstream: r.upstreamName };
    const items = [];
    for (const key of FIELD_ORDER) {
      let value = key === 'ts' ? `${malaysiaTime(r.ts)} (${r.ts})` : show(r[key]);
      if (names[key]) value = `${value} (${names[key]})`;
      items.push(el('dt', { className: 'font-semibold', text: key }), el('dd', { className: 'break-all font-mono text-xs', text: value }));
    }
    const close = el('button', { className: SMALL_BUTTON, text: 'Close', attrs: { type: 'button' } });
    close.addEventListener('click', () => { detail.hidden = true; });
    detail.replaceChildren(el('h2', { className: 'font-semibold', text: `Record ${r.id}` }),
      el('dl', { className: 'mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr]' }, items), el('div', { className: 'mt-3' }, [close]));
    detail.hidden = false;
    detail.scrollIntoView({ block: 'nearest' });
  }

  function row(r) {
    const open = el('button', { className: SMALL_BUTTON, text: 'Details', attrs: { type: 'button', 'aria-label': `Details of record ${r.id}` } });
    open.addEventListener('click', () => openRecord(r.id));
    return el('tr', {}, [el('td', { className: CELL, text: malaysiaTime(r.ts) }), el('td', { className: CELL, text: r.event }),
      el('td', { className: CELL, text: withName(r.actor_id, r.actorName) }), el('td', { className: CELL, text: r.target ? withName(r.target, r.targetName) : '' }),
      el('td', { className: CELL, text: resultWords(r.result) }), el('td', { className: 'border-t border-ab-border px-3 py-2 align-top font-mono', text: r.request_id }),
      el('td', { className: CELL }, [open])]);
  }

  async function load() {
    const q = new URLSearchParams(currentFilters());
    const before = cursors[cursors.length - 1];
    if (before) q.set('before', String(before));
    const out = await get(`/api/audit${q.toString() ? `?${q}` : ''}`);
    if (!out.ok) { fail(out); return; }
    message.hidden = true;
    next = out.data.next;
    list.body.replaceChildren(...(out.data.items.length ? out.data.items.map(row)
      : [el('tr', {}, [el('td', { className: CELL, text: 'No records match.', attrs: { colspan: '7' } })])]));
    newer.disabled = cursors.length <= 1;
    older.disabled = !next;
  }

  const search1 = () => { readFilters(); cursors.length = 1; return load(); };
  form.addEventListener('submit', event2 => { event2.preventDefault(); search1(); });
  clear.addEventListener('click', () => { for (const c of [from, to, actor.control, event, result, target.control, ref.control]) c.value = ''; search1(); });
  older.addEventListener('click', () => { if (next) { cursors.push(next); load(); } });
  newer.addEventListener('click', () => { if (cursors.length > 1) { cursors.pop(); load(); } });

  // ---- export (FR-014, FR-015) ----
  exportButton.addEventListener('click', async () => {
    readFilters();
    exportButton.disabled = true;
    const out = await download('/api/audit/export', currentFilters(), 'alphabot-audit.csv');
    exportButton.disabled = false;
    if (!out.ok) { fail(out); return; }
    message.hidden = true;
    checkBox.replaceChildren(el('p', { className: NOTICE_OK, text: `Saved ${out.name}.` }));
  });

  // ---- the integrity check (FR-013) ----
  let polling = null;
  function showCheck(s) {
    if (s.state === 'running') { checkBox.replaceChildren(el('p', { className: NOTICE_INFO, text: 'Checking the log…' })); return; }
    if (s.state !== 'done') { checkBox.replaceChildren(); return; }
    if (s.status === 'intact') {
      checkBox.replaceChildren(el('p', { className: NOTICE_OK, text: `The log is intact. ${s.rows} records checked, from ${malaysiaTime(s.from)} to ${malaysiaTime(s.to)}.` }));
    } else if (s.status === 'broken') {
      const open = el('button', { className: SMALL_BUTTON, text: 'Open that record', attrs: { type: 'button' } });
      open.addEventListener('click', () => openRecord(s.firstBadId));
      checkBox.replaceChildren(el('p', { className: NOTICE_ERROR, text: `The log has been altered. The first bad record is ${s.firstBadId} (${s.reason === 'link' ? 'its link to the record before it' : 'its contents'} do not match).` }), open);
    } else if (s.status === 'changed') {
      checkBox.replaceChildren(el('p', { className: NOTICE_INFO, text: 'The log changed while it was being checked (older records were removed). Run the check again.' }));
    } else {
      checkBox.replaceChildren(el('p', { className: NOTICE_ERROR, text: 'The check could not finish. Try again.' }));
    }
  }
  async function pollCheck() {
    const out = await get('/api/audit/verify', { background: true });
    if (!out.ok) { polling = null; fail(out); return; }
    showCheck(out.data);
    if (out.data.state === 'running') polling = setTimeout(pollCheck, VERIFY_POLL_MS);
    else { polling = null; checkButton.disabled = false; }
  }
  checkButton.addEventListener('click', async () => {
    checkButton.disabled = true;
    const out = await post('/api/audit/verify');
    if (!out.ok && out.status !== 409) { checkButton.disabled = false; fail(out); return; }
    if (out.status === 409) checkBox.replaceChildren(el('p', { className: NOTICE_INFO, text: out.error }));
    clearTimeout(polling);
    pollCheck();
  });

  // ---- start ----
  const events = await get('/api/audit/events');
  if (events.ok) for (const name of events.data.items) event.append(el('option', { text: name, attrs: { value: name } }));
  byId('tab-audit').addEventListener('click', () => { loadRetention(); search1(); });
  await loadRetention();
  await search1();
  const status = await get('/api/audit/verify', { background: true });
  if (status.ok && status.data.state === 'running') { checkButton.disabled = true; pollCheck(); } else if (status.ok) showCheck(status.data);
}
