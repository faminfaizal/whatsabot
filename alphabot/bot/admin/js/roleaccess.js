// Which commands each role may run, its limit overrides (Roles tab), and the default limits (Settings tab)
// (feature 004 US4, US6; FR-021, FR-024, FR-027a; contracts/admin-api.md). Auditors see counts only.
import { api, get, post } from './api.js';
import { byId, el, showError, clearAlert, setBusy } from './dom.js';

const CELL = 'border-t border-ab-border px-3 py-2 align-top';
const SMALL_BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2';

let alertBox;
let canWrite = false;
let commands = [];
let access = [];
let roles = [];
let editing = null;   // role id

function failed(result) {
  if (result.status === 401) {
    window.location.assign('index.html');
    return;
  }
  showError(alertBox, result);
}

function say(message) {
  clearAlert(alertBox);
  byId('roles-notice').textContent = message;
  byId('roles-notice').hidden = false;
}

const cell = text => el('td', { className: CELL, text });
const numberOrNull = id => (byId(id).value.trim() === '' ? null : Number(byId(id).value));

async function load() {
  const [r, a, c] = await Promise.all([get('/api/roles'), get('/api/roles/access'), get('/api/commands')]);
  for (const result of [r, a, c]) {
    if (!result.ok) {
      failed(result);
      return;
    }
  }
  roles = r.data.items;
  access = a.data.items;
  commands = c.data.items;
  const rows = roles.map(role => {
    const mine = access.find(x => x.roleId === role.id) || { commandCount: 0, ratePerMin: null, ratePerDay: null };
    const actionsCell = el('td', { className: CELL });
    if (canWrite) {
      const b = el('button', { className: SMALL_BUTTON, text: 'Change', attrs: { type: 'button', 'aria-label': `Change commands of ${role.name}` } });
      b.addEventListener('click', () => open(role));
      actionsCell.append(b);
    } else {
      actionsCell.textContent = '-';
    }
    return el('tr', {}, [
      el('th', { className: CELL, text: role.name, attrs: { scope: 'row' } }),
      cell(String(mine.commandCount)),
      cell(mine.ratePerMin === null ? 'default' : String(mine.ratePerMin)),
      cell(mine.ratePerDay === null ? 'default' : String(mine.ratePerDay)),
      actionsCell,
    ]);
  });
  byId('access-body').replaceChildren(...rows);
}

function fillCommands(granted) {
  const boxes = commands.map(c => {
    const id = `access-c-${c.id}`;
    const input = el('input', { className: 'h-4 w-4', attrs: { type: 'checkbox', id, value: String(c.id) } });
    input.checked = granted.has(c.id);
    const label = el('label', { className: 'text-sm', text: `${c.keyword} (${c.upstreamName}${c.enabled ? '' : ', off'})`, attrs: { for: id } });
    return el('div', { className: 'flex items-center gap-2' }, [input, label]);
  });
  byId('access-commands').replaceChildren(...boxes);
}

function open(role) {
  editing = role.id;
  const mine = access.find(x => x.roleId === role.id) || { commandIds: [], ratePerMin: null, ratePerDay: null };
  byId('access-form-text').textContent = `Commands for ${role.name}`;
  fillCommands(new Set(mine.commandIds || []));
  byId('access-rate-min').value = mine.ratePerMin === null ? '' : String(mine.ratePerMin);
  byId('access-rate-day').value = mine.ratePerDay === null ? '' : String(mine.ratePerDay);
  const upstreams = [...new Map(commands.map(c => [c.upstreamId, c.upstreamName]))];
  byId('access-upstream').replaceChildren(...upstreams.map(([id, name]) => el('option', { text: name, attrs: { value: String(id) } })));
  byId('access-form').hidden = false;
  byId('access-form').scrollIntoView({ block: 'nearest' });
}

async function grantAll(grant) {
  const result = await post(`/api/roles/${editing}/grant-upstream`, { upstreamId: Number(byId('access-upstream').value), grant });
  if (!result.ok) {
    failed(result);
    return;
  }
  say(`${grant ? 'Allowed' : 'Removed'} ${result.data.changed} command(s).`);
  await load();
  open(roles.find(r => r.id === editing));
}

async function save(event) {
  event.preventDefault();
  const form = byId('access-form');
  const ids = [...byId('access-commands').querySelectorAll('input[type="checkbox"]')].filter(i => i.checked).map(i => Number(i.value));
  setBusy(form, true);
  const granted = await api('PUT', `/api/roles/${editing}/commands`, { commandIds: ids });
  const limited = granted.ok ? await post(`/api/roles/${editing}/limits`, { ratePerMin: numberOrNull('access-rate-min'), ratePerDay: numberOrNull('access-rate-day') }) : granted;
  setBusy(form, false);
  if (!limited.ok) {
    failed(limited);
    return;
  }
  say('Saved. It applies from the next message.');
  form.hidden = true;
  await load();
}

async function loadLimits() {
  const result = await get('/api/settings/limits');
  if (!result.ok) {
    failed(result);
    return;
  }
  byId('limits-min').value = String(result.data.ratePerMin);
  byId('limits-day').value = String(result.data.ratePerDay);
}

async function saveLimits(event) {
  event.preventDefault();
  const result = await post('/api/settings/limits', { ratePerMin: Number(byId('limits-min').value), ratePerDay: Number(byId('limits-day').value) });
  if (!result.ok) {
    failed(result);
    return;
  }
  clearAlert(alertBox);
  byId('settings-notice').textContent = 'Limits saved.';
  byId('settings-notice').hidden = false;
}

export async function initRoleAccess(me, alert) {
  alertBox = alert;
  canWrite = me.role === 'owner' || me.role === 'admin';
  byId('limits-min').disabled = !canWrite;
  byId('limits-day').disabled = !canWrite;
  byId('limits-save').hidden = !canWrite;
  byId('access-form').addEventListener('submit', save);
  byId('access-form-cancel').addEventListener('click', () => { byId('access-form').hidden = true; });
  byId('access-grant-all').addEventListener('click', () => grantAll(true));
  byId('access-revoke-all').addEventListener('click', () => grantAll(false));
  byId('limits-form').addEventListener('submit', saveLimits);
  // The role list changes on the Roles tab: refresh when it is opened.
  byId('tab-roles').addEventListener('click', () => { load(); });
  await Promise.all([load(), loadLimits()]);
}
