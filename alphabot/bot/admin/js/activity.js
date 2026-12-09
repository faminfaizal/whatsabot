// The Activity tab (feature 005 US1; FR-005 to FR-009, FR-031): the newest staff requests, refreshed every 5 s while the
// tab is shown, filtered by user, command, result and request ref. Every value goes in through textContent only.
import { get } from './api.js';
import { byId, el } from './dom.js';
import { BUTTON, CELL, INPUT, NOTICE_ERROR, NOTICE_INFO, PRIMARY, SMALL_BUTTON, autoRefresh, field, malaysiaTime, reasonWords,
  resultWords, table, withName } from './ui.js';

const REFRESH_MS = 5000;

let busy = false;

function valuesText(values) {
  if (!values || typeof values !== 'object') return '';
  return Object.entries(values).map(([k, v]) => `${k}: ${v}`).join(', ');
}

export async function initActivity() {
  const body = byId('activity-body');
  const filters = { user: '', command: '', result: '', ref: '' };

  const user = el('input', { className: INPUT, attrs: { type: 'text', name: 'user', autocomplete: 'off', maxlength: '32', placeholder: 'U-12' } });
  const command = el('input', { className: INPUT, attrs: { type: 'text', name: 'command', autocomplete: 'off', maxlength: '64', placeholder: 'OLT VERSION' } });
  const result = el('select', { className: INPUT, attrs: { name: 'result' } }, [
    el('option', { text: 'Any result', attrs: { value: '' } }), el('option', { text: 'Done', attrs: { value: 'ok' } }),
    el('option', { text: 'Failed', attrs: { value: 'error' } }), el('option', { text: 'Refused', attrs: { value: 'denied' } }),
    el('option', { text: 'Rate limited', attrs: { value: 'rate_limited' } })]);
  const ref = el('input', { className: INPUT, attrs: { type: 'text', name: 'ref', autocomplete: 'off', maxlength: '8', placeholder: 'Q-ABC123' } });
  const search = el('button', { className: PRIMARY, text: 'Show', attrs: { type: 'submit' } });
  const clear = el('button', { className: BUTTON, text: 'Clear', attrs: { type: 'button' } });
  const form = el('form', { className: 'flex flex-wrap items-end gap-3', attrs: { novalidate: '' } }, [
    field('activity-user', 'User (ref)', user), field('activity-command', 'Command', command), field('activity-result', 'Result', result),
    field('activity-ref', 'Request ref', ref), search, clear]);

  const message = el('p', { className: NOTICE_ERROR, attrs: { role: 'status' } });
  message.hidden = true;
  const more = el('p', { className: NOTICE_INFO, attrs: { role: 'status' } });
  more.hidden = true;
  const list = table('The newest staff requests, newest first. Times are Malaysia time.',
    ['Time', 'User', 'Command', 'API', 'Result', 'Reason', 'Took', 'Ref']);
  const updated = el('p', { className: 'text-xs text-ab-muted', attrs: { 'aria-live': 'off' } });
  body.append(form, el('div', { className: 'mt-4 space-y-3' }, [message, more, list.node, updated]));

  const readFilters = () => { filters.user = user.value.trim(); filters.command = command.value.trim(); filters.result = result.value; filters.ref = ref.value.trim(); };

  function row(item) {
    const who = item.user === '-'
      ? el('span', { text: 'Unknown sender' })
      : el('button', { className: SMALL_BUTTON, text: withName(item.user, item.userName),
        attrs: { type: 'button', 'aria-label': `Show only ${withName(item.user, item.userName)}` } });
    if (item.user !== '-') who.addEventListener('click', () => { user.value = item.user; readFilters(); refresh(false); });
    const what = [item.command || 'MENU', valuesText(item.values)].filter(Boolean).join(' ');
    return el('tr', {}, [
      el('td', { className: CELL, text: malaysiaTime(item.time) }), el('td', { className: CELL }, [who]),
      el('td', { className: CELL, text: what }), el('td', { className: CELL, text: item.upstreamName || (item.upstream ? `API ${item.upstream}` : '') }),
      el('td', { className: CELL, text: resultWords(item.result) }), el('td', { className: CELL, text: reasonWords(item.reason) }),
      el('td', { className: CELL, text: item.ms === null || item.ms === undefined ? '' : `${item.ms} ms` }),
      el('td', { className: 'border-t border-ab-border px-3 py-2 align-top font-mono', text: item.ref })]);
  }

  async function refresh(background = false) {
    if (busy) return;
    busy = true;
    try {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(filters)) if (v) q.set(k, v);
      const out = await get(`/api/activity${q.toString() ? `?${q}` : ''}`, { background });
      if (out.status === 401) { window.location.assign('index.html'); return; }
      if (!out.ok) {
        message.textContent = out.error;
        message.hidden = false;
        return;
      }
      message.hidden = true;
      list.body.replaceChildren(...(out.data.items.length
        ? out.data.items.map(row)
        : [el('tr', {}, [el('td', { className: CELL, text: 'No requests match.', attrs: { colspan: '8' } })])]));
      more.textContent = 'More requests match than are listed. Use the Audit tab to see them all.';
      more.hidden = !out.data.more;
      updated.textContent = `Updated ${malaysiaTime(new Date().toISOString())}`;
    } finally {
      busy = false;
    }
  }

  form.addEventListener('submit', event => { event.preventDefault(); readFilters(); refresh(false); });
  clear.addEventListener('click', () => { for (const c of [user, command, result, ref]) c.value = ''; readFilters(); refresh(false); });
  autoRefresh({ panel: byId('panel-activity'), tab: byId('tab-activity'), ms: REFRESH_MS, refresh });
}
