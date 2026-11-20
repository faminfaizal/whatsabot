// The Admins tab (FR-018 to FR-021; contracts/admin-api.md "Admins"). Every role sees the list. Only an owner
// gets the controls, and the server checks the role on every change anyway (FR-020). Disable, enable, reset and
// revoke go through a confirm step, which also takes the one-time password where one is needed.
import { get, post } from './api.js';
import { byId, el, showAlert, showError, clearAlert, setBusy } from './dom.js';

const ROLES = ['owner', 'admin', 'auditor'];
const OTP_STATE = { none: 'None', pending: 'Pending', expired: 'Expired' };
const CELL = 'border-t border-ab-border px-3 py-2 align-top';
const SMALL_BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2';
const SMALL_SELECT = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2';
const ACTIONS_BOX = 'flex flex-wrap items-center gap-2';
const HIDDEN_LABEL = 'sr-only';

let alertBox;
let isOwner = false;
let pending = null;   // the action waiting in the confirm step: { path, needsOtp, done, opener }

const notice = () => byId('notice');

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
  return iso ? new Date(iso).toLocaleString() : 'Never';
}

async function load() {
  const result = await get('/api/admins');
  if (!result.ok) {
    failed(result);
    return;
  }
  byId('admins-body').replaceChildren(...result.data.admins.map(row));
}

function row(a) {
  const cells = [
    el('th', { className: CELL, text: a.username, attrs: { scope: 'row' } }),
    el('td', { className: CELL, text: a.role }),
    el('td', { className: CELL, text: a.status === 'active' ? 'Active' : 'Disabled' }),
    el('td', { className: CELL, text: a.enrolled ? 'Enrolled' : 'Not enrolled' }),
    el('td', { className: CELL, text: OTP_STATE[a.oneTimePassword] || a.oneTimePassword }),
    el('td', { className: CELL, text: when(a.lastLoginAt) }),
  ];
  if (isOwner) cells.push(el('td', { className: CELL }, [controls(a)]));
  return el('tr', {}, cells);
}

function button(label, onClick) {
  const b = el('button', { className: SMALL_BUTTON, text: label, attrs: { type: 'button' } });
  b.addEventListener('click', () => onClick(b));
  return b;
}

function controls(a) {
  const selectId = `role-${a.id}`;
  const select = el('select', { className: SMALL_SELECT, attrs: { id: selectId } },
    ROLES.map(r => el('option', { text: r, attrs: { value: r } })));
  select.value = a.role;
  const save = button('Change role', async b => {
    if (select.value === a.role) return;
    b.disabled = true;
    const result = await post(`/api/admins/${a.id}/role`, { role: select.value });
    b.disabled = false;
    if (!result.ok) {
      select.value = a.role;
      failed(result);
      return;
    }
    say(`${a.username} is now ${select.value}.`);
    await load();
    byId(selectId).focus();
  });

  const items = [el('label', { className: HIDDEN_LABEL, text: `Role for ${a.username}`, attrs: { for: selectId } }), select, save];
  if (a.status === 'active') {
    items.push(button('Disable', b => ask(b, `Disable ${a.username}? Their sessions end now.`,
      `/api/admins/${a.id}/disable`, false, `${a.username} is disabled and signed out.`)));
  } else {
    items.push(button('Enable', b => ask(b, `Enable ${a.username}? They choose a new password and set up their authenticator again.`,
      `/api/admins/${a.id}/enable`, true, `${a.username} is enabled. Give them the one-time password you typed.`)));
  }
  items.push(
    button('Reset 2FA', b => ask(b, `Reset the authenticator of ${a.username}? They set it up again at their next sign-in, and their sessions end now.`,
      `/api/admins/${a.id}/reset-2fa`, false, `The authenticator of ${a.username} is reset.`)),
    button('Reset password', b => ask(b, `Reset the password of ${a.username}? Their sessions end now; their authenticator stays.`,
      `/api/admins/${a.id}/reset-password`, true, `The password of ${a.username} is reset. Give them the one-time password you typed.`)),
    button('Revoke sessions', b => ask(b, `Sign ${a.username} out everywhere?`,
      `/api/admins/${a.id}/revoke-sessions`, false, `${a.username} is signed out.`)),
  );
  return el('div', { className: ACTIONS_BOX }, items);
}

// The confirm step: shows the question (and the one-time password field when needed) and moves focus into it.
function ask(opener, question, path, needsOtp, done) {
  clearAlert(alertBox);
  notice().hidden = true;
  pending = { path, needsOtp, done, opener };
  byId('confirm-text').textContent = question;
  byId('confirm-otp').value = '';
  byId('confirm-otp-field').hidden = !needsOtp;
  byId('confirm-form').hidden = false;
  (needsOtp ? byId('confirm-otp') : byId('confirm-ok')).focus();
}

function closeConfirm({ restoreFocus }) {
  byId('confirm-form').hidden = true;
  byId('confirm-otp').value = '';
  const opener = pending && pending.opener;
  pending = null;
  if (restoreFocus && opener && opener.isConnected) opener.focus();
}

async function confirmPending(event) {
  event.preventDefault();
  if (!pending) return;
  const form = byId('confirm-form');
  const otp = byId('confirm-otp').value;
  if (pending.needsOtp && (otp.length < 12 || otp.length > 128)) {
    showAlert(alertBox, 'The one-time password must be 12 to 128 characters long.');
    byId('confirm-otp').focus();
    return;
  }
  setBusy(form, true);
  const result = await post(pending.path, pending.needsOtp ? { oneTimePassword: otp } : {});
  setBusy(form, false);
  if (!result.ok) {
    failed(result);
    if (result.status === 400 && pending.needsOtp) {
      byId('confirm-otp').focus();   // the password rules: let them try another
      return;
    }
    closeConfirm({ restoreFocus: true });
    return;
  }
  const done = pending.done;
  closeConfirm({ restoreFocus: false });
  say(done);
  await load();
  if (result.status !== 401) byId('admins-heading').focus();
}

async function addAdmin(event) {
  event.preventDefault();
  const form = byId('add-form');
  const username = byId('add-username').value.trim();
  const otp = byId('add-otp').value;
  if (!username) {
    showAlert(alertBox, 'Enter a username.');
    byId('add-username').focus();
    return;
  }
  if (otp.length < 12 || otp.length > 128) {
    showAlert(alertBox, 'The one-time password must be 12 to 128 characters long.');
    byId('add-otp').focus();
    return;
  }
  setBusy(form, true);
  const result = await post('/api/admins', { username, role: byId('add-role').value, oneTimePassword: otp });
  setBusy(form, false);
  byId('add-otp').value = '';
  if (!result.ok) {
    failed(result);
    byId(result.status === 409 ? 'add-username' : 'add-otp').focus();
    return;
  }
  byId('add-username').value = '';
  say(`${username} is added. Give them the one-time password you typed; it expires in 72 hours.`);
  await load();
  byId('admins-heading').focus();
}

// me: { username, role } from GET /api/me; alertRegion: the page's role="alert" element.
export async function initAdmins(me, alertRegion) {
  alertBox = alertRegion;
  isOwner = me.role === 'owner';
  if (isOwner) {
    byId('col-actions').hidden = false;
    byId('add-form').hidden = false;
    byId('add-form').addEventListener('submit', addAdmin);
    byId('confirm-form').addEventListener('submit', confirmPending);
    byId('confirm-cancel').addEventListener('click', () => closeConfirm({ restoreFocus: true }));
    byId('confirm-form').addEventListener('keydown', event => {
      if (event.key === 'Escape') closeConfirm({ restoreFocus: true });
    });
  }
  await load();
}
