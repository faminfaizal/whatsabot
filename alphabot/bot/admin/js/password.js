// Choose-a-password page, two modes (contracts/admin-api.md):
// - password.html?first=1: first sign-in, POST /api/auth/first-password with the pending cookie, then follow `next`.
// - password.html: signed-in change, POST /api/me/password with the current password; the session stays (FR-009b).
import { get, post, pageFor } from './api.js';
import { byId, showAlert, showError, clearAlert, setBusy } from './dom.js';

const first = new URLSearchParams(window.location.search).get('first') === '1';
const form = byId('password-form');
const alert = byId('alert');
const current = byId('current');
const fresh = byId('new');
const confirm = byId('confirm');

async function init() {
  if (first) {
    byId('intro-first').hidden = false;
    fresh.focus();
    return;
  }
  const me = await get('/api/me');
  if (me.status === 401) {
    window.location.assign('index.html');
    return;
  }
  byId('intro-change').hidden = false;
  byId('current-field').hidden = false;
  byId('back').hidden = false;
  current.required = true;
  if (!me.ok) showError(alert, me);
  current.focus();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  clearAlert(alert);
  byId('saved').hidden = true;
  if (!first && !current.value) {
    showAlert(alert, 'Enter your current password.');
    current.focus();
    return;
  }
  if (fresh.value.length < 12 || fresh.value.length > 128) {
    showAlert(alert, 'The new password must be 12 to 128 characters long.');
    fresh.focus();
    return;
  }
  if (fresh.value !== confirm.value) {
    showAlert(alert, 'The two new passwords don\'t match.');
    confirm.focus();
    return;
  }

  setBusy(form, true);
  const result = first
    ? await post('/api/auth/first-password', { newPassword: fresh.value })
    : await post('/api/me/password', { currentPassword: current.value, newPassword: fresh.value });

  if (result.ok && first) {
    window.location.assign(pageFor(result.data.next));
    return;
  }
  setBusy(form, false);
  current.value = '';
  fresh.value = '';
  confirm.value = '';
  if (result.ok) {
    byId('saved').hidden = false;
    current.focus();
    return;
  }
  showError(alert, result);
  if (first && result.status === 401) byId('restart').hidden = false;   // the pending step expired (10 min)
  (first ? fresh : current).focus();
});

init();
