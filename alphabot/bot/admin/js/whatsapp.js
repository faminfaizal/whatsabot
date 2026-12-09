// The WhatsApp tab (feature 002 US1; FR-001 to FR-008; contracts/admin-api.md "WhatsApp link").
// Everyone signed in sees the status. Owners and admins get Link and Unlink and the QR; the server checks the role on
// every request anyway. The status is polled every 3 s, only while this tab is open and the page is visible, and the
// QR image is reloaded on each poll while waiting for a scan. All text goes in through textContent.
import { get, post } from './api.js';
import { byId, showError, clearAlert, setBusy } from './dom.js';

const POLL_MS = 3000;
const LABELS = {
  not_linked: 'Not linked',
  waiting_for_scan: 'Waiting for the QR code to be scanned',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  logged_out: 'Logged out from the phone',
  replaced: 'Replaced by another session',
  refused: 'Refused by WhatsApp',
};

let alertBox;
let canWrite = false;
let timer = null;
let current = null;

const panel = () => byId('panel-whatsapp');

function say(message) {
  clearAlert(alertBox);
  byId('wa-notice').textContent = message;
  byId('wa-notice').hidden = false;
}

function failed(result) {
  byId('wa-notice').hidden = true;
  if (result.status === 401) {
    window.location.assign('index.html');
    return;
  }
  showError(alertBox, result);
}

function render(s) {
  current = s.status;
  byId('wa-status').textContent = LABELS[s.status] || s.status;
  byId('wa-number').textContent = s.number || '-';
  byId('wa-since').textContent = s.since ? new Date(s.since).toLocaleString() : '-';
  const message = byId('wa-message');
  message.textContent = s.message || '';
  message.hidden = !s.message;

  const waiting = s.status === 'waiting_for_scan';
  const qrBox = byId('wa-qr-box');
  if (canWrite && waiting) {
    byId('wa-qr').src = `/api/wa/qr.svg?t=${Date.now()}`;
    qrBox.hidden = false;
  } else {
    qrBox.hidden = true;
    byId('wa-qr').removeAttribute('src');
  }
  if (canWrite) {
    byId('wa-link').disabled = s.status === 'connected' || s.status === 'reconnecting' || waiting;
    byId('wa-unlink').disabled = s.status === 'not_linked';
  }
}

async function refresh(background = false) {
  const result = await get('/api/wa/status', { background });
  if (!result.ok) {
    failed(result);
    return;
  }
  render(result.data);
}

function visible() {
  return !panel().hidden && document.visibilityState === 'visible';
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (visible()) await refresh(true);
    schedule();
  }, POLL_MS);
}

async function link() {
  const button = byId('wa-link');
  button.disabled = true;
  const result = await post('/api/wa/link');
  if (!result.ok) {
    failed(result);
    button.disabled = false;
    return;
  }
  say('Waiting for the QR code. Scan it with the bot\'s phone.');
  await refresh();
}

function openUnlink() {
  byId('wa-unlink-form').hidden = false;
  byId('wa-unlink-confirm').value = '';
  byId('wa-unlink-confirm').focus();
}

function closeUnlink() {
  byId('wa-unlink-form').hidden = true;
  byId('wa-unlink').focus();
}

async function unlink(event) {
  event.preventDefault();
  const form = byId('wa-unlink-form');
  const confirm = byId('wa-unlink-confirm').value.trim().toUpperCase();
  if (confirm !== 'UNLINK') {
    byId('wa-unlink-confirm').focus();
    return;
  }
  setBusy(form, true);
  const result = await post('/api/wa/unlink', { confirm });
  setBusy(form, false);
  if (!result.ok) {
    failed(result);
    return;
  }
  form.hidden = true;
  say('WhatsApp unlinked.');
  await refresh();
  byId('wa-link').focus();
}

export async function initWhatsapp(me, alertRegion) {
  alertBox = alertRegion;
  canWrite = me.role === 'owner' || me.role === 'admin';
  if (canWrite) {
    byId('wa-actions').hidden = false;
    byId('wa-link').addEventListener('click', link);
    byId('wa-unlink').addEventListener('click', openUnlink);
    byId('wa-unlink-form').addEventListener('submit', unlink);
    byId('wa-unlink-cancel').addEventListener('click', closeUnlink);
    byId('wa-unlink-form').addEventListener('keydown', event => {
      if (event.key === 'Escape') closeUnlink();
    });
    byId('wa-qr').addEventListener('error', () => { if (current === 'waiting_for_scan') byId('wa-qr-box').hidden = true; });
    byId('wa-qr').addEventListener('load', () => { if (current === 'waiting_for_scan') byId('wa-qr-box').hidden = false; });
  }
  // Refresh at once when the tab is opened or the page becomes visible again.
  byId('tab-whatsapp').addEventListener('click', () => refresh());
  document.addEventListener('visibilitychange', () => { if (visible()) refresh(); });
  await refresh();
  schedule();
}
