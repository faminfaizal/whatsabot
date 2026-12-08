// The Registrations tab (feature 002 US3; FR-026, FR-027, FR-048, FR-050; contracts/admin-api.md "Registrations").
// Owners and admins only: auditors never get the tab, and the server refuses them (FR-045a). Approve takes any enabled
// role; reject takes an optional reason that is never sent to the registrant. A 409 shows the decision that won.
// All staff-supplied text goes in through textContent (el() in dom.js).
import { get, post } from './api.js';
import { byId, el, showError, clearAlert, setBusy } from './dom.js';

const CELL = 'border-t border-ab-border px-3 py-2 align-top';
const SMALL_BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2';
const FLAG = 'mt-1 block text-xs font-semibold text-ab-error';
const CAPTIONS = {
  pending: 'Pending requests, oldest first.',
  approved: 'Approved requests.',
  rejected: 'Rejected requests (removed after 30 days).',
  expired: 'Expired requests (removed after 30 days).',
};
const NOTIFIED = { pending: 'Not told yet', sent: 'Told', dropped: 'Not notified' };

let alertBox;
let page = 1;
let decision = null;   // { ref, action, opener }

const notice = () => byId('reg-notice');

function say(message) {
  clearAlert(alertBox);
  notice().textContent = message;
  notice().hidden = false;
}

function failed(result) {
  notice().hidden = true;
  if (result.status === 401) {
    window.location.assign('index.html');
    return;
  }
  showError(alertBox, result);
}

function when(iso) {
  return iso ? new Date(iso).toLocaleString() : '-';
}

function timeLeft(iso) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'Expiring now';
  const hours = Math.floor(ms / 3_600_000);
  return hours >= 1 ? `Expires in ${hours} h` : `Expires in ${Math.max(1, Math.round(ms / 60_000))} min`;
}

function row(r) {
  const staff = el('td', { className: CELL, text: r.staffId });
  if (r.duplicateStaffId) staff.append(el('span', { className: FLAG, text: 'Staff ID already used' }));
  const time = r.status === 'pending' ? timeLeft(r.expiresAt) : `Decided ${when(r.decidedAt)}`;
  const outcome = el('td', { className: CELL, text: r.status === 'pending' ? 'Pending' : `${r.status}${r.role ? ` (${r.role})` : ''}` });
  if (r.decidedBy) outcome.append(el('span', { className: 'mt-1 block text-xs text-ab-muted', text: `by ${r.decidedBy} via ${r.decidedVia}` }));
  if (r.notified) {
    outcome.append(el('span', { className: r.notified === 'dropped' ? FLAG : 'mt-1 block text-xs text-ab-muted', text: NOTIFIED[r.notified] || r.notified }));
  }
  if (r.rejectReason) outcome.append(el('span', { className: 'mt-1 block text-xs text-ab-muted', text: `Reason: ${r.rejectReason}` }));
  const actions = el('td', { className: CELL });
  if (r.status === 'pending') {
    const approve = el('button', { className: SMALL_BUTTON, text: 'Approve', attrs: { type: 'button', 'aria-label': `Approve ${r.ref}` } });
    const reject = el('button', { className: SMALL_BUTTON, text: 'Reject', attrs: { type: 'button', 'aria-label': `Reject ${r.ref}` } });
    approve.addEventListener('click', () => openDecision(r, 'approve', approve));
    reject.addEventListener('click', () => openDecision(r, 'reject', reject));
    actions.append(el('div', { className: 'flex flex-wrap gap-2' }, [approve, reject]));
  }
  return el('tr', {}, [
    el('th', { className: CELL, text: r.ref, attrs: { scope: 'row' } }),
    el('td', { className: CELL, text: r.name }),
    staff,
    el('td', { className: CELL, text: r.department }),
    el('td', { className: CELL, text: r.number }),
    el('td', { className: CELL, text: r.reason }),
    el('td', { className: CELL, text: time }),
    outcome,
    actions,
  ]);
}

async function load() {
  const status = byId('reg-status').value;
  const result = await get(`/api/registrations?status=${encodeURIComponent(status)}&page=${page}`);
  if (!result.ok) {
    failed(result);
    return;
  }
  byId('reg-caption').textContent = CAPTIONS[status] || '';
  const items = result.data.items;
  byId('reg-body').replaceChildren(...(items.length
    ? items.map(row)
    : [el('tr', {}, [el('td', { className: CELL, text: 'Nothing here.', attrs: { colspan: '9' } })])]));
  byId('reg-prev').hidden = page <= 1;
  byId('reg-next').hidden = !result.data.more;
}

async function loadRoles() {
  const result = await get('/api/roles');
  if (!result.ok) {
    failed(result);
    return;
  }
  const select = byId('reg-role');
  const enabled = result.data.items.filter(r => r.enabled);
  select.replaceChildren(...enabled.map(r => el('option', { text: r.isDefault ? `${r.name} (default)` : r.name, attrs: { value: String(r.id) } })));
  const def = enabled.find(r => r.isDefault);
  if (def) select.value = String(def.id);
}

async function openDecision(r, action, opener) {
  decision = { ref: r.ref, action, opener };
  byId('reg-decide-text').textContent = action === 'approve'
    ? `Approve ${r.ref} (${r.name}) with this role:`
    : `Reject ${r.ref} (${r.name})?`;
  byId('reg-role-field').hidden = action !== 'approve';
  byId('reg-reason-field').hidden = action !== 'reject';
  byId('reg-reason').value = '';
  if (action === 'approve') await loadRoles();
  byId('reg-decide-form').hidden = false;
  (action === 'approve' ? byId('reg-role') : byId('reg-reason')).focus();
}

function closeDecision({ restoreFocus = false } = {}) {
  byId('reg-decide-form').hidden = true;
  const opener = decision && decision.opener;
  decision = null;
  if (restoreFocus && opener && opener.isConnected) opener.focus();
}

async function confirmDecision(event) {
  event.preventDefault();
  if (!decision) return;
  const form = byId('reg-decide-form');
  const { ref, action } = decision;
  const body = action === 'approve'
    ? { roleId: Number(byId('reg-role').value) }
    : { reason: byId('reg-reason').value.trim() };
  setBusy(form, true);
  const result = await post(`/api/registrations/${encodeURIComponent(ref)}/${action}`, body);
  setBusy(form, false);
  closeDecision();
  if (result.ok) {
    say(action === 'approve' ? `${ref} approved.` : `${ref} rejected.`);
  } else if (result.status === 409) {
    failed({ ...result, error: `${ref} was already decided: ${result.data && result.data.status ? result.data.status : 'see the list'}.` });
  } else {
    failed(result);
  }
  await load();
  byId('reg-status').focus();
}

export async function initRegistrations(me, alertRegion) {
  if (me.role !== 'owner' && me.role !== 'admin') return;   // auditors: no tab, no requests
  alertBox = alertRegion;
  byId('tab-registrations').hidden = false;
  byId('reg-status').addEventListener('change', () => { page = 1; load(); });
  byId('reg-refresh').addEventListener('click', () => load());
  byId('reg-prev').addEventListener('click', () => { page = Math.max(1, page - 1); load(); });
  byId('reg-next').addEventListener('click', () => { page += 1; load(); });
  byId('reg-decide-form').addEventListener('submit', confirmDecision);
  byId('reg-decide-cancel').addEventListener('click', () => closeDecision({ restoreFocus: true }));
  byId('reg-decide-form').addEventListener('keydown', event => {
    if (event.key === 'Escape') closeDecision({ restoreFocus: true });
  });
  byId('tab-registrations').addEventListener('click', () => load());
  await load();
}
