// The Teams tab (feature 003 US1, US3, US4; FR-001 to FR-004, FR-010 to FR-021; contracts/admin-api.md "Teams" and
// "Team messages"). Everyone signed in sees the team names with counts and the send history (text and counts); owners and
// admins also get the controls and each send's recipients, and the server checks the role anyway. Message text and team
// names go in through textContent only.
import { api, get, post } from './api.js';
import { byId, el, showError, clearAlert, setBusy } from './dom.js';
import { fillTeamPicker, pickedIds } from './teampicker.js';

const CELL = 'border-t border-ab-border px-3 py-2 align-top';
const SMALL_BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2';
const MUTED = 'mt-1 block text-xs text-ab-muted';
const FLAG = 'mt-1 block text-xs font-semibold text-ab-error';
const STATUS = { waiting: 'Waiting', running: 'Sending', finished: 'Finished', cancelled: 'Cancelled', incomplete: 'Incomplete' };
const DELIVERY = { waiting: 'Waiting', sending: 'Sending', sent: 'Sent', failed: 'Failed', skipped: 'Skipped' };
const REASON = { no_access: 'no access', opted_out: 'stopped this team', cancelled: 'cancelled', send_failed: 'WhatsApp refused it',
  interrupted: 'interrupted by a restart', expired: 'not sent within 24 hours' };
const POLL_MS = 3000;
const MAX_LENGTH = 1000;

let alertBox;
let canWrite = false;
let teams = [];
let editing = null;      // { team | null (new), action: 'name' | 'delete', opener }
let previewed = null;    // { teamIds, text } the last preview was made for
let watching = null;     // the id of the send whose progress is shown
let pollTimer = null;
let historyPage = 1;

const notice = () => byId('teams-notice');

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

// The send refusals that carry numbers (contracts/admin-api.md): too many recipients and the daily limit.
function sendFailed(result) {
  const d = result.data || {};
  if (result.status === 409 && Number.isFinite(d.recipients)) {
    failed({ ...result, error: `Too many recipients: ${d.recipients} (the limit is ${d.max}). Pick fewer teams.` });
  } else if (result.status === 429 && d.nextAt) {
    failed({ ...result, error: `Daily limit reached${Number.isFinite(d.limit) ? ` (${d.limit} sends a day)` : ''}. You can send again at ${new Date(d.nextAt).toLocaleString()}.` });
  } else {
    failed(result);
  }
}

const when = iso => (iso ? new Date(iso).toLocaleString() : '-');

function button(text, label, onClick) {
  const b = el('button', { className: SMALL_BUTTON, text, attrs: { type: 'button', 'aria-label': label } });
  b.addEventListener('click', () => onClick(b));
  return b;
}

// ---- teams ----

function teamRow(t) {
  const cells = [
    el('th', { className: CELL, text: t.name, attrs: { scope: 'row' } }),
    el('td', { className: CELL, text: String(t.members) }),
  ];
  if (canWrite) {
    cells.push(el('td', { className: CELL }, [el('div', { className: 'flex flex-wrap gap-2' }, [
      button('Rename', `Rename ${t.name}`, b => openForm(t, 'name', b)),
      button('Delete', `Delete ${t.name}`, b => openForm(t, 'delete', b)),
    ])]));
  }
  return el('tr', {}, cells);
}

async function loadTeams() {
  const result = await get('/api/teams');
  if (!result.ok) {
    failed(result);
    return;
  }
  teams = result.data.items;
  byId('teams-body').replaceChildren(...(teams.length
    ? teams.map(teamRow)
    : [el('tr', {}, [el('td', { className: CELL, text: 'No teams yet.', attrs: { colspan: canWrite ? '3' : '2' } })])]));
  if (canWrite) {
    const keep = new Set(pickedIds(byId('send-teams')));
    fillTeamPicker(byId('send-teams'), teams, keep, 'send-team', clearPreview);
  }
}

function openForm(team, action, opener) {
  editing = { team, action, opener };
  const form = byId('team-form');
  byId('team-name-field').hidden = action === 'delete';
  byId('team-form-text').textContent = action === 'delete'
    ? `Delete ${team.name}? Its ${team.members} member${team.members === 1 ? '' : 's'} stay registered but leave the team.`
    : (team ? `Rename ${team.name}:` : 'New team:');
  byId('team-name').value = team && action === 'name' ? team.name : '';
  form.hidden = false;
  (action === 'delete' ? form.querySelector('button[type="submit"]') : byId('team-name')).focus();
}

function closeForm({ restoreFocus = false } = {}) {
  byId('team-form').hidden = true;
  const opener = editing && editing.opener;
  editing = null;
  if (restoreFocus && opener && opener.isConnected) opener.focus();
}

async function submitForm(event) {
  event.preventDefault();
  if (!editing) return;
  const { team, action } = editing;
  const form = byId('team-form');
  const name = byId('team-name').value;
  setBusy(form, true);
  let result;
  if (action === 'delete') result = await api('DELETE', `/api/teams/${team.id}`);
  else if (team) result = await post(`/api/teams/${team.id}`, { name });
  else result = await post('/api/teams', { name });
  setBusy(form, false);
  if (!result.ok) {
    failed(result);
    return;
  }
  closeForm();
  say(action === 'delete' ? 'Team deleted.' : 'Saved.');
  await loadTeams();
  byId('team-new').focus();
}

// ---- sending ----

function clearPreview() {
  previewed = null;
  byId('send-preview-box').hidden = true;
}

function updateCount() {
  const n = Array.from(byId('send-text').value).length;
  byId('send-count').textContent = `${n} of ${MAX_LENGTH.toLocaleString()} characters`;
  clearPreview();
}

const minutes = seconds => (seconds < 90 ? `${seconds} seconds` : `about ${Math.ceil(seconds / 60)} minutes`);

async function preview(event) {
  event.preventDefault();
  const teamIds = pickedIds(byId('send-teams'));
  const text = byId('send-text').value;
  if (!teamIds.length || !text.trim()) {
    failed({ status: 0, error: 'Pick at least one team and write a message.', ref: null });
    return;
  }
  const form = byId('send-form');
  setBusy(form, true);
  const result = await post('/api/team-sends/preview', { teamIds, text });
  setBusy(form, false);
  if (!result.ok) {
    sendFailed(result);
    return;
  }
  clearAlert(alertBox);
  const d = result.data;
  previewed = { teamIds, text };
  byId('send-preview-text').textContent = d.recipients
    ? `${d.recipients} ${d.recipients === 1 ? 'person' : 'people'} will get this, taking ${minutes(d.estimateSeconds)}. `
      + `Skipped: ${d.skipped.noAccess} without access, ${d.skipped.optedOut} who stopped these teams. `
      + `${d.limits.sendsLeftToday} ${d.limits.sendsLeftToday === 1 ? 'send' : 'sends'} left today${Number.isFinite(d.limits.sendsPerDay) ? ` (limit ${d.limits.sendsPerDay} a day)` : ''}.`
    : `No one in these teams can receive messages (${d.skipped.noAccess} without access, ${d.skipped.optedOut} who stopped these teams).`;
  byId('send-confirm').hidden = d.recipients === 0;
  byId('send-preview-box').hidden = false;
  (d.recipients ? byId('send-confirm') : byId('send-discard')).focus();
}

async function confirmSend() {
  if (!previewed) return;
  const form = byId('send-form');
  setBusy(form, true);
  const result = await post('/api/team-sends', previewed);
  setBusy(form, false);
  if (!result.ok) {
    sendFailed(result);
    return;
  }
  clearPreview();
  byId('send-text').value = '';
  updateCount();
  say(`Queued for ${result.data.recipients} ${result.data.recipients === 1 ? 'person' : 'people'}.`);
  watch(result.data.id);
  await loadHistory();
}

function progressText(s) {
  const c = s.counts;
  return `${STATUS[s.status] || s.status}: ${c.sent} sent, ${c.waiting} waiting, ${c.failed} failed, ${c.skipped} skipped.`;
}

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}

async function poll() {
  pollTimer = null;
  if (watching === null) return;
  if (document.hidden) {   // not while the tab is hidden; checked again on the next tick
    pollTimer = setTimeout(poll, POLL_MS);
    return;
  }
  const result = await get(`/api/team-sends/${watching}`, { background: true });
  if (!result.ok) {
    failed(result);
    watching = null;
    return;
  }
  const s = result.data;
  byId('send-progress-text').textContent = progressText(s);
  const live = s.status === 'waiting' || s.status === 'running';
  byId('send-cancel').hidden = !live || !canWrite;
  if (live) {
    pollTimer = setTimeout(poll, POLL_MS);
  } else {
    watching = null;
    await loadHistory();
  }
}

function watch(id) {
  stopPolling();
  watching = id;
  byId('send-progress').hidden = false;
  byId('send-cancel-confirm').hidden = true;
  poll();
}

async function cancelSend() {
  if (watching === null) return;
  const result = await post(`/api/team-sends/${watching}/cancel`);
  byId('send-cancel-confirm').hidden = true;
  if (!result.ok) failed(result);
  else say(`Stopped. ${result.data.sent} sent before it stopped.`);
  stopPolling();
  await poll();
  byId('send-text').focus();
}

// ---- history ----

function sendRow(s) {
  const c = s.counts;
  const cells = [
    el('td', { className: CELL, text: when(s.createdAt) }),
    el('td', { className: CELL, text: s.teams.join(', ') }),
    el('td', { className: CELL, text: s.sentBy }),
    el('td', { className: CELL, text: STATUS[s.status] || s.status }),
    el('td', { className: CELL, text: `${c.sent} / ${c.waiting} / ${c.failed} / ${c.skipped}` }),
    el('td', { className: CELL, text: s.text.length > 80 ? `${Array.from(s.text).slice(0, 80).join('')}…` : s.text, attrs: { title: s.text } }),
  ];
  if (canWrite) cells.push(el('td', { className: CELL }, [button('Recipients', `Show recipients of send ${s.id}`, () => showRecipients(s))]));
  return el('tr', {}, cells);
}

async function loadHistory() {
  const result = await get(`/api/team-sends?page=${historyPage}`);
  if (!result.ok) {
    failed(result);
    return;
  }
  const items = result.data.items;
  byId('sends-body').replaceChildren(...(items.length
    ? items.map(sendRow)
    : [el('tr', {}, [el('td', { className: CELL, text: 'Nothing has been sent yet.', attrs: { colspan: canWrite ? '7' : '6' } })])]));
  byId('sends-prev').hidden = historyPage <= 1;
  byId('sends-next').hidden = !result.data.more;
  return items;
}

async function showRecipients(send) {
  const result = await get(`/api/team-sends/${send.id}/recipients`);
  if (!result.ok) {
    failed(result);
    return;
  }
  byId('recipients-title').textContent = `Recipients of the send on ${when(send.createdAt)}`;
  byId('recipients-body').replaceChildren(...result.data.items.map(r => {
    const status = el('td', { className: CELL, text: DELIVERY[r.status] || r.status });
    if (r.reason) status.append(el('span', { className: r.status === 'failed' ? FLAG : MUTED, text: REASON[r.reason] || r.reason }));
    return el('tr', {}, [
      el('th', { className: CELL, text: r.name || '-', attrs: { scope: 'row' } }),
      el('td', { className: CELL, text: r.number || '-' }),
      el('td', { className: CELL, text: r.teamNames.join(', ') || '-' }),
      status,
    ]);
  }));
  byId('recipients-box').hidden = false;
  byId('recipients-close').focus();
}

export async function initTeams(me, alertRegion) {
  alertBox = alertRegion;
  canWrite = me.role === 'owner' || me.role === 'admin';
  byId('teams-col-actions').hidden = !canWrite;
  byId('sends-col-actions').hidden = !canWrite;
  byId('send-box').hidden = !canWrite;
  byId('team-new').hidden = !canWrite;
  if (canWrite) {
    byId('team-new').addEventListener('click', event => openForm(null, 'name', event.currentTarget));
    byId('team-form').addEventListener('submit', submitForm);
    byId('team-form-cancel').addEventListener('click', () => closeForm({ restoreFocus: true }));
    byId('team-form').addEventListener('keydown', event => { if (event.key === 'Escape') closeForm({ restoreFocus: true }); });
    byId('send-form').addEventListener('submit', preview);
    byId('send-text').addEventListener('input', updateCount);
    byId('send-confirm').addEventListener('click', confirmSend);
    byId('send-discard').addEventListener('click', () => { clearPreview(); byId('send-text').focus(); });
    byId('send-cancel').addEventListener('click', () => { byId('send-cancel-confirm').hidden = false; byId('send-cancel-yes').focus(); });
    byId('send-cancel-yes').addEventListener('click', cancelSend);
    byId('send-cancel-no').addEventListener('click', () => { byId('send-cancel-confirm').hidden = true; byId('send-cancel').focus(); });
    byId('recipients-close').addEventListener('click', () => { byId('recipients-box').hidden = true; byId('send-text').focus(); });
  }
  byId('sends-prev').addEventListener('click', () => { historyPage = Math.max(1, historyPage - 1); loadHistory(); });
  byId('sends-next').addEventListener('click', () => { historyPage += 1; loadHistory(); });
  byId('tab-teams').addEventListener('click', () => { loadTeams(); loadHistory(); });
  await loadTeams();
  const items = await loadHistory();
  const live = items && items.find(s => s.status === 'waiting' || s.status === 'running');
  if (live) watch(live.id);   // a send is still going: show its progress after a reload
}
