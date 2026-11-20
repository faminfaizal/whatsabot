// Authenticator enrolment (contracts/admin-api.md GET/POST /api/auth/enrol, GET /api/auth/enrol/qr.svg).
// The key is shown once, from the only response that carries it (FR-004); the QR is an SVG file, not inline.
import { get, post, pageFor } from './api.js';
import { byId, showAlert, showError, clearAlert, setBusy } from './dom.js';

const form = byId('enrol-form');
const alert = byId('alert');
const code = byId('code');

function expired(result) {
  showError(alert, result);
  byId('restart').hidden = false;
}

async function init() {
  const start = await get('/api/auth/enrol');
  if (!start.ok) {
    if (start.status === 401) expired(start);
    else showError(alert, start);
    return;
  }
  byId('account').textContent = start.data.account;
  byId('manual-key').textContent = start.data.manualKey;
  byId('qr').src = start.data.qr;   // fetched only now, after the secret exists
  byId('setup').hidden = false;
  form.hidden = false;
  code.focus();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  clearAlert(alert);
  const typed = code.value.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(typed)) {
    showAlert(alert, 'Enter the 6-digit code from the app.');
    code.focus();
    return;
  }
  setBusy(form, true);
  const result = await post('/api/auth/enrol', { code: typed });
  if (result.ok) {
    window.location.assign(pageFor(result.data.next));
    return;
  }
  setBusy(form, false);
  code.value = '';
  if (result.status === 401) {
    // A wrong code and an ended step look the same (FR-008), so offer both ways forward.
    showAlert(alert, `${result.error} Check the code and the clock on your phone, then try the next code.`, result.ref);
    byId('restart').hidden = false;
  } else {
    showError(alert, result);
  }
  code.focus();
});

init();
