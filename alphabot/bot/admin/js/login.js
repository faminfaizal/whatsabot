// Sign-in page (contracts/admin-api.md POST /api/auth/login). The server's `next` decides the following page.
import { post, pageFor } from './api.js';
import { byId, showAlert, showError, clearAlert, setBusy } from './dom.js';

const form = byId('login-form');
const alert = byId('alert');
const code = byId('code');

form.addEventListener('submit', async event => {
  event.preventDefault();
  clearAlert(alert);
  const username = byId('username').value.trim();
  const password = byId('password').value;
  const typed = code.value.replace(/\s+/g, '');
  if (!username || !password) {
    showAlert(alert, 'Enter your username and password.');
    return;
  }
  if (typed && !/^\d{6}$/.test(typed)) {
    showAlert(alert, 'The authenticator code is 6 digits.');
    code.focus();
    return;
  }

  setBusy(form, true);
  const result = await post('/api/auth/login', typed ? { username, password, code: typed } : { username, password });
  if (result.ok) {
    window.location.assign(pageFor(result.data.next));
    return;
  }
  setBusy(form, false);
  byId('password').value = '';
  code.value = '';
  showError(alert, result);
  byId('password').focus();
});
