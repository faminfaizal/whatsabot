// Shared bits of the feature 005 pages (Overview, Activity, Audit, retention): class strings as complete literals, the
// Malaysia time format, the words for a result and a reason, and a labelled field. Text goes in through textContent only.
import { el } from './dom.js';

export const INPUT = 'mt-1 block w-full rounded-md border border-ab-border bg-ab-surface px-3 py-2 text-ab-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2 disabled:opacity-60';
export const BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-3 py-2 text-sm font-medium text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2 disabled:opacity-60';
export const SMALL_BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2 disabled:opacity-60';
export const PRIMARY = 'rounded-md bg-ab-accent px-4 py-2 font-semibold text-ab-on-accent hover:bg-ab-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2 disabled:opacity-60';
export const CELL = 'border-t border-ab-border px-3 py-2 align-top';
export const HEAD = 'px-3 py-2 font-semibold';
export const NOTICE_OK = 'rounded-md bg-ab-ok-bg px-3 py-2 text-sm text-ab-ok';
export const NOTICE_ERROR = 'rounded-md bg-ab-error-bg px-3 py-2 text-sm text-ab-error';
export const NOTICE_INFO = 'rounded-md border border-ab-border bg-ab-page px-3 py-2 text-sm text-ab-ink';

const RESULT_WORDS = { ok: 'Done', error: 'Failed', denied: 'Refused', rate_limited: 'Rate limited' };
export const resultWords = r => RESULT_WORDS[r] || String(r);

// The reason a request was not successful, in words (spec US1 scenario 4). An unknown code is shown as it is.
const REASON_WORDS = {
  not_allowed: 'Not allowed for this role', disabled: 'The command is switched off', upstream_off: 'Its API is switched off',
  usage: 'Wrong format', bad_value: 'A value was not valid', unknown_value: 'A value was not in the list',
  blocked_path: 'Blocked for safety', device_busy: 'The device was busy', busy: 'The bot was busy',
  timeout: 'The device took too long', upstream: 'The API failed', too_large: 'The answer was too large',
  bad_data: 'The answer could not be read', attachment: 'The answer could not be attached', audit: 'It could not be recorded',
  unresolved: 'The sender could not be identified', not_approver: 'Not an approver',
  minute: 'Per-minute limit reached', day: 'Daily limit reached', cmd_minute: 'Per-minute limit for this command',
  cmd_day: 'Daily limit for this command', role_minute: 'Per-minute limit for this role', role_day: 'Daily limit for this role',
};
export const reasonWords = code => (code ? REASON_WORDS[code] || String(code) : '');

const TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const malaysiaTime = iso => (iso ? `${TIME.format(new Date(iso))} MYT` : '');

const HOUR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', hour12: false });
export const malaysiaHour = iso => HOUR.format(new Date(iso));

// A user ref with the name next to it when the server sent one: "Ali Bakar (U-12)".
export const withName = (ref, name) => (name ? `${name} (${ref})` : String(ref === null || ref === undefined ? '' : ref));

// A labelled control: <div><label for=id>…</label>control</div>.
export function field(id, labelText, control, hint = null) {
  control.id = id;
  const parts = [el('label', { className: 'block text-sm font-medium', text: labelText, attrs: { for: id } }), control];
  if (hint) parts.push(el('p', { className: 'mt-1 text-xs text-ab-muted', text: hint }));
  return el('div', {}, parts);
}

// True while the panel is shown and the page is looked at: the only time a timer-driven refresh may run (FR-007, FR-022).
export const shown = panel => !panel.hidden && document.visibilityState === 'visible';

// Runs `refresh(background)` when the tab is chosen (a click: not a background call), when the page becomes visible again
// and every `ms` while it is shown (background calls: they must not renew the idle timer, FR-031).
export function autoRefresh({ panel, tab, ms, refresh }) {
  let timer = null;
  const tick = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (shown(panel)) await refresh(true);
      tick();
    }, ms);
  };
  tab.addEventListener('click', () => refresh(false));
  document.addEventListener('visibilitychange', () => { if (shown(panel)) refresh(true); });
  tick();
}

export function table(caption, headings) {
  const body = el('tbody');
  const node = el('table', { className: 'w-full text-left text-sm' }, [
    el('caption', { className: 'pb-2 text-left text-ab-muted', text: caption }),
    el('thead', {}, [el('tr', {}, headings.map(h => el('th', { className: HEAD, text: h, attrs: { scope: 'col' } })))]),
    body,
  ]);
  return { node: el('div', { className: 'overflow-x-auto' }, [node]), body };
}
