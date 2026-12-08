// The Users tab (feature 002 US4; FR-031 to FR-035, FR-050; contracts/admin-api.md "Users"). Feature 003 adds each user's
// teams (stopped ones marked), a team filter and a Teams action (FR-005, FR-006, FR-024a). Owners and admins only:
// auditors never get the tab, and the server refuses them (FR-045a). Every change goes through a confirm step.
// Staff-supplied text goes in through textContent only.
import { api, get, post } from './api.js';
import { byId, el, showError, clearAlert, setBusy } from './dom.js';
import { fillTeamPicker, pickedIds } from './teampicker.js';

const CELL = 'border-t border-ab-border px-3 py-2 align-top';
const SMALL_BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2';
const FLAG = 'mt-1 block text-xs font-semibold text-ab-error';
const MUTED = 'mt-1 block text-xs text-ab-muted';
const TEAM = 'block text-sm';
const STATE = { active: 'Active', suspended: 'Suspended', revoked: 'Revoked' };

let alertBox;
let page = 1;
let pending = null;   // { user, action, opener }

const notice = () => byId('users-notice');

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

const when = iso => (iso ? new Date(iso).toLocaleString() : 'Never');
const day = iso => (iso ? new Date(iso).toLocaleDateString() : 'No end date');

function button(text, label, onClick) {
  const b = el('button', { className: SMALL_BUTTON, text, attrs: { type: 'button', 'aria-label': label } });
  b.addEventListener('click', () => onClick(b));
  return b;
}

function row(u) {
  const role = el('td', { className: CELL, text: u.role || '-' });
  if (!u.roleEnabled) role.append(el('span', { className: FLAG, text: 'Role disabled' }));
  const state = el('td', { className: CELL, text: STATE[u.state] || u.state });
  if (u.expired) state.append(el('span', { className: FLAG, text: 'Access ended' }));
  if (u.idle) state.append(el('span', { className: MUTED, text: 'Idle (90+ days)' }));
  const teamsCell = el('td', { className: CELL }, u.teams.length
    ? u.teams.map(t => el('span', { className: TEAM, text: t.optedOut ? `${t.name} (stopped)` : t.name }))
    : [el('span', { className: MUTED, text: '-' })]);
  const who = u.name || `User ${u.id}`;
  const actions = [];
  if (u.state === 'active') actions.push(button('Suspend', `Suspend ${who}`, b => open(u, 'suspend', b)));
  if (u.state === 'suspended') actions.push(button('Reactivate', `Reactivate ${who}`, b => open(u, 'reactivate', b)));
  if (u.state !== 'revoked') {
    actions.push(button('Revoke', `Revoke ${who}`, b => open(u, 'revoke', b)));
    actions.push(button('Role', `Change the role of ${who}`, b => open(u, 'role', b)));
    actions.push(button('Access end', `Set when access ends for ${who}`, b => open(u, 'expiry', b)));
  }
  actions.push(button('Teams', `Change the teams of ${who}`, b => open(u, 'teams', b)));
  return el('tr', {}, [
    el('th', { className: CELL, text: who, attrs: { scope: 'row' } }),
    el('td', { className: CELL, text: u.staffId || '-' }),
    el('td', { className: CELL, text: u.department || '-' }),
    el('td', { className: CELL, text: u.number || '-' }),
    role,
    teamsCell,
    state,
    el('td', { className: CELL, text: day(u.accessExpiresAt) }),
    el('td', { className: CELL, text: when(u.lastSeenAt) }),
    el('td', { className: CELL }, [el('div', { className: 'flex flex-wrap gap-2' }, actions)]),
  ]);
}

// The Team filter's options: every team, keeping the one chosen.
async function loadTeamOptions() {
  const result = await get('/api/teams');
  if (!result.ok) return;
  const select = byId('users-team');
  const keep = select.value;
  select.replaceChildren(el('option', { text: 'Any', attrs: { value: '' } }),
    ...result.data.items.map(t => el('option', { text: t.name, attrs: { value: String(t.id) } })));
  select.value = [...select.options].some(o => o.value === keep) ? keep : '';
}

async function load() {
  const params = new URLSearchParams();
  const q = byId('users-q').value.trim();
  const state = byId('users-state').value;
  const teamId = byId('users-team').value;
  if (q) params.set('q', q);
  if (state) params.set('state', state);
  if (teamId) params.set('teamId', teamId);
  params.set('page', String(page));
  const result = await get(`/api/users?${params}`);
  if (!result.ok) {
    failed(result);
    return;
  }
  const items = result.data.items;
  byId('users-body').replaceChildren(...(items.length
    ? items.map(row)
    : [el('tr', {}, [el('td', { className: CELL, text: 'No users match.', attrs: { colspan: '10' } })])]));
  byId('users-prev').hidden = page <= 1;
  byId('users-next').hidden = !result.data.more;
}

const TEXT = {
  suspend: u => `Suspend ${u.name}? They lose access until reactivated.`,
  reactivate: u => `Reactivate ${u.name}?`,
  revoke: u => `Revoke ${u.name}? They must register again to get access back.`,
  role: u => `Change the role of ${u.name} (now ${u.role}):`,
  expiry: u => `When does access end for ${u.name}?`,
  teams: u => `Which teams is ${u.name} in?`,
};

async function open(user, action, opener) {
  pending = { user, action, opener };
  byId('user-action-text').textContent = TEXT[action]({ ...user, name: user.name || `user ${user.id}` });
  byId('user-role-field').hidden = action !== 'role';
  byId('user-expiry-field').hidden = action !== 'expiry';
  byId('user-teams-field').hidden = action !== 'teams';
  if (action === 'teams') {
    const list = await get('/api/teams');
    if (!list.ok) {
      failed(list);
      return;
    }
    fillTeamPicker(byId('user-teams'), list.data.items, new Set(user.teams.map(t => t.id)), 'user-team');
  }
  if (action === 'role') {
    const roles = await get('/api/roles');
    if (!roles.ok) {
      failed(roles);
      return;
    }
    byId('user-role').replaceChildren(...roles.data.items.filter(r => r.enabled)
      .map(r => el('option', { text: r.name, attrs: { value: String(r.id) } })));
  }
  if (action === 'expiry') byId('user-expiry').value = user.accessExpiresAt ? user.accessExpiresAt.slice(0, 10) : '';
  byId('user-action-form').hidden = false;
  const focus = action === 'role' ? 'user-role' : action === 'expiry' ? 'user-expiry' : null;
  const firstBox = action === 'teams' ? byId('user-teams').querySelector('input') : null;
  if (firstBox) firstBox.focus();
  else if (focus) byId(focus).focus();
  else byId('user-action-form').querySelector('button[type="submit"]').focus();
}

function close({ restoreFocus = false } = {}) {
  byId('user-action-form').hidden = true;
  const opener = pending && pending.opener;
  pending = null;
  if (restoreFocus && opener && opener.isConnected) opener.focus();
}

async function confirm(event) {
  event.preventDefault();
  if (!pending) return;
  const { user, action } = pending;
  let body = {};
  if (action === 'role') body = { roleId: Number(byId('user-role').value) };
  if (action === 'expiry') {
    const v = byId('user-expiry').value;
    body = { expiresAt: v ? new Date(`${v}T00:00:00`).toISOString() : null };   // access ends at the start of that local day
  }
  const form = byId('user-action-form');
  setBusy(form, true);
  const result = action === 'teams'
    ? await api('PUT', `/api/users/${user.id}/teams`, { teamIds: pickedIds(byId('user-teams')) })
    : await post(`/api/users/${user.id}/${action}`, body);
  setBusy(form, false);
  close();
  if (!result.ok) failed(result);
  else say('Saved.');
  await load();
  byId('users-q').focus();
}

export async function initUsers(me, alertRegion) {
  if (me.role !== 'owner' && me.role !== 'admin') return;   // auditors: no tab, no requests
  alertBox = alertRegion;
  byId('tab-users').hidden = false;
  byId('users-filter').addEventListener('submit', event => { event.preventDefault(); page = 1; load(); });
  byId('users-prev').addEventListener('click', () => { page = Math.max(1, page - 1); load(); });
  byId('users-next').addEventListener('click', () => { page += 1; load(); });
  byId('user-action-form').addEventListener('submit', confirm);
  byId('user-action-cancel').addEventListener('click', () => close({ restoreFocus: true }));
  byId('user-action-form').addEventListener('keydown', event => { if (event.key === 'Escape') close({ restoreFocus: true }); });
  byId('tab-users').addEventListener('click', () => { loadTeamOptions(); load(); });
  await loadTeamOptions();
  await load();
}
