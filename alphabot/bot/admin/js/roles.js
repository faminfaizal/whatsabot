// The Roles tab (feature 002 US4; FR-036, FR-037; contracts/admin-api.md "Roles"). Everyone signed in sees the list;
// owners and admins get the controls, and the server checks the role anyway. The FR-037 rules are enforced on the
// server; a refusal shows its message here.
import { api, get, post } from './api.js';
import { byId, el, showError, clearAlert, setBusy } from './dom.js';

const CELL = 'border-t border-ab-border px-3 py-2 align-top';
const SMALL_BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2';

let alertBox;
let canWrite = false;
let editing = null;   // { role | null (new), opener }

const notice = () => byId('roles-notice');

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

async function act(promise, done) {
  const result = await promise;
  if (!result.ok) failed(result);
  else say(done);
  await load();
}

function button(text, label, onClick) {
  const b = el('button', { className: SMALL_BUTTON, text, attrs: { type: 'button', 'aria-label': label } });
  b.addEventListener('click', () => onClick(b));
  return b;
}

function row(r) {
  const cells = [
    el('th', { className: CELL, text: r.name, attrs: { scope: 'row' } }),
    el('td', { className: CELL, text: r.description || '-' }),
    el('td', { className: CELL, text: r.enabled ? 'Yes' : 'No' }),
    el('td', { className: CELL, text: r.groupGrantable ? 'Yes' : 'No' }),
    el('td', { className: CELL, text: r.isDefault ? 'Default' : '' }),
    el('td', { className: CELL, text: String(r.userCount) }),
  ];
  if (canWrite) {
    const actions = [
      button('Edit', `Edit ${r.name}`, b => openForm(r, b)),
      button(r.enabled ? 'Disable' : 'Enable', `${r.enabled ? 'Disable' : 'Enable'} ${r.name}`,
        () => act(post(`/api/roles/${r.id}`, { enabled: !r.enabled }), `${r.name} ${r.enabled ? 'disabled' : 'enabled'}.`)),
      button(r.groupGrantable ? 'Not from the group' : 'Allow from the group', `Change whether ${r.name} can be given from the group`,
        () => act(post(`/api/roles/${r.id}`, { groupGrantable: !r.groupGrantable }), `${r.name} updated.`)),
    ];
    if (!r.isDefault) {
      actions.push(button('Make default', `Make ${r.name} the default role`,
        () => act(post(`/api/roles/${r.id}/default`), `${r.name} is now the default role.`)));
      actions.push(button('Delete', `Delete ${r.name}`, () => act(api('DELETE', `/api/roles/${r.id}`), `${r.name} deleted.`)));
    }
    cells.push(el('td', { className: CELL }, [el('div', { className: 'flex flex-wrap gap-2' }, actions)]));
  }
  return el('tr', {}, cells);
}

async function load() {
  const result = await get('/api/roles');
  if (!result.ok) {
    failed(result);
    return;
  }
  byId('roles-body').replaceChildren(...result.data.items.map(row));
}

function openForm(role, opener) {
  editing = { role, opener };
  byId('role-form-text').textContent = role ? `Edit ${role.name}` : 'New role (not given from the group until you allow it)';
  byId('role-name').value = role ? role.name : '';
  byId('role-description').value = role ? role.description : '';
  byId('role-form').hidden = false;
  byId('role-name').focus();
}

function closeForm({ restoreFocus = false } = {}) {
  byId('role-form').hidden = true;
  const opener = editing && editing.opener;
  editing = null;
  if (restoreFocus && opener && opener.isConnected) opener.focus();
}

async function submitForm(event) {
  event.preventDefault();
  if (!editing) return;
  const form = byId('role-form');
  const body = { name: byId('role-name').value.trim(), description: byId('role-description').value.trim() };
  setBusy(form, true);
  const result = editing.role ? await post(`/api/roles/${editing.role.id}`, body) : await post('/api/roles', body);
  setBusy(form, false);
  if (!result.ok) {
    failed(result);
    byId('role-name').focus();
    return;
  }
  closeForm();
  say('Saved.');
  await load();
  byId('role-new').focus();
}

export async function initRoles(me, alertRegion) {
  alertBox = alertRegion;
  canWrite = me.role === 'owner' || me.role === 'admin';
  if (canWrite) {
    byId('roles-col-actions').hidden = false;
    byId('role-new').hidden = false;
    byId('role-new').addEventListener('click', event => openForm(null, event.currentTarget));
    byId('role-form').addEventListener('submit', submitForm);
    byId('role-form-cancel').addEventListener('click', () => closeForm({ restoreFocus: true }));
    byId('role-form').addEventListener('keydown', event => { if (event.key === 'Escape') closeForm({ restoreFocus: true }); });
  }
  byId('tab-roles').addEventListener('click', () => load());
  await load();
}
