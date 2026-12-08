// The Settings tab (feature 002 US6; FR-022, FR-023, FR-025, FR-045a; contracts/admin-api.md "Registration settings").
// Everyone signed in reads it (auditors get approver numbers masked by the server). Owners and admins choose the admin
// group, pick approvers from its members, and set the default role and the expiry period. Text via textContent only.
import { api, get, post } from './api.js';
import { byId, el, showError, clearAlert, setBusy } from './dom.js';

const CELL = 'border-t border-ab-border px-3 py-2 align-top';
const SMALL_BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2 disabled:opacity-60';
const HIDDEN_TEXT = 'Number hidden: ask them to send any message in the group, then show the members again.';

let alertBox;
let canWrite = false;
let current = null;   // the last GET /api/settings/registration

const notice = () => byId('settings-notice');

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

function approverRow(a) {
  const cells = [
    el('th', { className: CELL, text: a.name, attrs: { scope: 'row' } }),
    el('td', { className: CELL, text: a.number || 'Known by WhatsApp ID only' }),
  ];
  if (canWrite) {
    const remove = el('button', { className: SMALL_BUTTON, text: 'Remove', attrs: { type: 'button', 'aria-label': `Remove ${a.name} as an approver` } });
    remove.addEventListener('click', async () => {
      const result = await api('DELETE', `/api/settings/approvers/${a.id}`);
      if (!result.ok) failed(result); else say(`${a.name} is no longer an approver.`);
      await load();
      byId('settings-members-load').focus();
    });
    cells.push(el('td', { className: CELL }, [remove]));
  }
  return el('tr', {}, cells);
}

async function loadGroups() {
  const select = byId('settings-group');
  const result = await get('/api/wa/groups');
  const options = [el('option', { text: 'None (group approvals off)', attrs: { value: '' } })];
  if (result.ok) {
    for (const g of result.data.groups) options.push(el('option', { text: `${g.subject || g.jid} (${g.size} members)`, attrs: { value: g.jid } }));
  } else if (result.status === 409) {
    options.push(el('option', { text: 'Connect WhatsApp to list groups', attrs: { value: '', disabled: 'disabled' } }));
  }
  select.replaceChildren(...options);
  select.value = current && current.adminGroup ? current.adminGroup.jid : '';
}

async function loadRoles() {
  const result = await get('/api/roles');
  if (!result.ok) return;
  const select = byId('settings-role');
  select.replaceChildren(...result.data.items.filter(r => r.enabled).map(r => el('option', { text: r.name, attrs: { value: String(r.id) } })));
  if (current) select.value = String(current.defaultRoleId);
}

async function load() {
  const result = await get('/api/settings/registration');
  if (!result.ok) {
    failed(result);
    return;
  }
  current = result.data;
  byId('settings-group-current').textContent = current.adminGroup
    ? `Current: ${current.adminGroup.subject || current.adminGroup.jid}`
    : 'No admin group chosen: requests are decided on the dashboard only.';
  byId('settings-approvers-body').replaceChildren(...(current.approvers.length
    ? current.approvers.map(approverRow)
    : [el('tr', {}, [el('td', { className: CELL, text: 'No approvers yet.', attrs: { colspan: '3' } })])]));
  byId('settings-expiry').value = String(current.expiryHours);
  byId('settings-members-box').hidden = !canWrite || !current.adminGroup;
  await loadRoles();
}

async function showMembers() {
  if (!current || !current.adminGroup) return;
  const list = byId('settings-members');
  const result = await get(`/api/wa/groups/${encodeURIComponent(current.adminGroup.jid)}/members`);
  if (!result.ok) {
    failed(result);
    return;
  }
  list.replaceChildren(...result.data.members.map(m => {
    const label = m.number ? `${m.name} (${m.number})` : m.name;
    const item = el('li', { className: 'flex flex-wrap items-center gap-2' }, [el('span', { text: label })]);
    if (m.approver) item.append(el('span', { className: 'text-xs text-ab-muted', text: 'Approver' }));
    else {
      const add = el('button', { className: SMALL_BUTTON, text: 'Make approver', attrs: { type: 'button', 'aria-label': `Make ${label} an approver` } });
      add.addEventListener('click', async () => {
        add.disabled = true;
        const r = await post('/api/settings/approvers', { key: m.key });
        if (!r.ok) failed(r); else say(`${label} is now an approver.`);
        await load();
        await showMembers();
        byId('settings-members-load').focus();
      });
      item.append(add);
    }
    if (m.hidden) item.append(el('span', { className: 'w-full text-xs text-ab-muted', text: HIDDEN_TEXT }));
    return item;
  }));
}

async function save(form, body, done) {
  setBusy(form, true);
  const result = await post('/api/settings/registration', body);
  setBusy(form, false);
  if (!result.ok) failed(result); else say(done);
  await load();
  if (body.adminGroupJid !== undefined) await loadGroups();
}

export async function initSettings(me, alertRegion) {
  alertBox = alertRegion;
  canWrite = me.role === 'owner' || me.role === 'admin';
  await load();
  if (canWrite) {
    byId('settings-group-form').hidden = false;
    byId('settings-approvers-actions').hidden = false;
    byId('settings-role').disabled = false;
    byId('settings-expiry').disabled = false;
    byId('settings-role-save').hidden = false;
    byId('settings-expiry-save').hidden = false;
    byId('settings-group-form').addEventListener('submit', event => {
      event.preventDefault();
      save(event.currentTarget, { adminGroupJid: byId('settings-group').value }, 'Admin group saved.');
    });
    byId('settings-role-form').addEventListener('submit', event => {
      event.preventDefault();
      save(event.currentTarget, { defaultRoleId: Number(byId('settings-role').value) }, 'Default role saved.');
    });
    byId('settings-expiry-form').addEventListener('submit', event => {
      event.preventDefault();
      save(event.currentTarget, { expiryHours: Number(byId('settings-expiry').value) }, 'Expiry period saved.');
    });
    byId('settings-members-load').addEventListener('click', () => showMembers());
    byId('tab-settings').addEventListener('click', () => loadGroups());
    await loadGroups();
  }
  byId('tab-settings').addEventListener('click', () => load());
}
