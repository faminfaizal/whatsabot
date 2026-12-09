// App shell: who is signed in (GET /api/me), tab navigation, and a 401 anywhere returns to sign-in.
import { get, post } from './api.js';
import { byId, showError } from './dom.js';
import { initAdmins } from './admins.js';
import { initWhatsapp } from './whatsapp.js';
import { initRegistrations } from './registrations.js';
import { initUsers } from './users.js';
import { initTeams } from './teams.js';
import { initRoles } from './roles.js';
import { initSettings } from './settings.js';
import { initCommands } from './commands.js';
import { initRoleAccess } from './roleaccess.js';
import { initOverview } from './overview.js';
import { initActivity } from './activity.js';
import { initAuditLog } from './auditlog.js';

const alert = byId('alert');

// WAI-ARIA tabs pattern: Left/Right move between tabs (wrapping), Home/End jump to the ends; the selected tab is
// the only one in the tab order. Selecting a tab shows its panel and hides the others.
// Hidden tabs (a section this role can't open) are skipped.
function setupTabs(list) {
  const all = [...list.querySelectorAll('[role="tab"]')];
  const select = tab => {
    for (const t of all) {
      const on = t === tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      byId(t.getAttribute('aria-controls')).hidden = !on;
    }
    tab.focus();
  };
  list.addEventListener('keydown', event => {
    const tabs = all.filter(t => !t.hidden);
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    let next = null;
    if (event.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
    else if (event.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
    else if (event.key === 'Home') next = tabs[0];
    else if (event.key === 'End') next = tabs[tabs.length - 1];
    if (!next) return;
    event.preventDefault();
    select(next);
  });
  for (const t of all) t.addEventListener('click', () => select(t));
}

async function init() {
  const me = await get('/api/me');
  if (me.status === 401) {
    window.location.assign('index.html');
    return;
  }
  if (!me.ok) {
    showError(alert, me);
    return;
  }
  byId('username').textContent = me.data.username;
  byId('role').textContent = me.data.role;
  byId('who').hidden = false;
  await Promise.all([initAdmins(me.data, alert), initWhatsapp(me.data, alert), initRegistrations(me.data, alert),
    initUsers(me.data, alert), initTeams(me.data, alert), initRoles(me.data, alert), initSettings(me.data, alert), initCommands(me.data, alert),
    initRoleAccess(me.data, alert), initOverview(me.data, alert), initActivity(me.data, alert), initAuditLog(me.data, alert)]);
}

// Sign out: the server ends the session even if its audit write fails, so go back to sign-in either way.
byId('signout').addEventListener('click', async () => {
  await post('/api/auth/logout');
  window.location.assign('index.html');
});

setupTabs(document.querySelector('[role="tablist"]'));
init();
