// The Overview tab (feature 005 US4; FR-017 to FR-022, FR-031): WhatsApp, database and upstream health in words, today's
// figures (Malaysia day), the hourly chart with its text table, and the most used commands. Refreshes every 30 s while shown,
// and once more shortly after a response that shows an upstream check still running. Text via textContent only.
import { get } from './api.js';
import { byId, el } from './dom.js';
import { barChart } from './chart.js';
import { CELL, NOTICE_ERROR, SMALL_BUTTON, autoRefresh, malaysiaHour, malaysiaTime, table, withName } from './ui.js';

const REFRESH_MS = 30_000;
const CHECKING_MS = 6000;

const WA_WORDS = { not_linked: 'Not linked', waiting_for_scan: 'Waiting for the QR scan', connected: 'Connected', reconnecting: 'Reconnecting',
  logged_out: 'Logged out', replaced: 'Replaced by another device', refused: 'Refused by WhatsApp' };
const STATE_WORDS = { healthy: '✔ Healthy', unreachable: '✖ Not reachable', off: '○ Switched off', unknown: '… Not checked yet' };

let busy = false;
let extra = null;

const card = (heading, children) => el('section', { className: 'rounded-md border border-ab-border bg-ab-page p-4' },
  [el('h2', { className: 'font-semibold', text: heading }), ...children]);

function statusLine(label, text) {
  return el('p', { className: 'mt-2 text-sm' }, [el('span', { className: 'font-medium', text: `${label}: ` }), el('span', { text })]);
}

export async function initOverview() {
  const body = byId('overview-body');
  const message = el('p', { className: NOTICE_ERROR, attrs: { role: 'status' } });
  message.hidden = true;
  const grid = el('div', { className: 'grid gap-4 md:grid-cols-2' });
  const chartBox = el('div', { className: 'mt-4' });
  const peopleBox = el('div', { className: 'mt-6' });
  const stamp = el('p', { className: 'mt-3 text-xs text-ab-muted' });
  body.append(message, grid, chartBox, peopleBox, stamp);

  // Each user's requests today (Malaysia day), busiest first.
  function people(t, limits) {
    peopleBox.replaceChildren();
    if (!t || !Array.isArray(t.users)) return;
    const list = table('Requests by each person today, busiest first. Unknown senders are not listed.',
      ['Person', 'Requests', 'Done', 'Failed', 'Refused', 'Rate limited', 'Last request']);
    const rows = t.users.map(u => el('tr', {}, [
      el('td', { className: CELL, text: withName(u.user, u.userName) }),
      el('td', { className: CELL, text: String(u.total) }),
      el('td', { className: CELL, text: String(u.ok) }),
      el('td', { className: CELL, text: String(u.error) }),
      el('td', { className: CELL, text: String(u.refused) }),
      el('td', { className: CELL, text: String(u.rateLimited) }),
      el('td', { className: CELL, text: u.lastAt ? malaysiaTime(u.lastAt) : '-' })]));
    list.body.replaceChildren(...(rows.length ? rows
      : [el('tr', {}, [el('td', { className: CELL, text: 'No requests yet today.', attrs: { colspan: '7' } })])]));
    const notes = [];
    if (t.usersMore) notes.push(el('p', { className: 'mt-1 text-xs text-ab-muted', text: `Only the ${t.users.length} busiest people are shown. Use the Activity tab for the rest.` }));
    if (limits) notes.push(el('p', { className: 'mt-1 text-xs text-ab-muted', text: `Daily limit for each person: ${limits.commandsPerDay} commands (the default; a role or a command can set its own).` }));
    peopleBox.append(el('h2', { className: 'font-semibold', text: 'People today (Malaysia time)' }), list.node, ...notes);
  }

  function render(data) {
    const wa = data.wa || {};
    const openWa = el('button', { className: SMALL_BUTTON, text: 'Open the WhatsApp tab', attrs: { type: 'button' } });
    openWa.addEventListener('click', () => byId('tab-whatsapp').click());
    const waCard = card('WhatsApp', [statusLine('Status', WA_WORDS[wa.status] || String(wa.status || 'Unknown')),
      statusLine('Number', wa.number || '-'), el('div', { className: 'mt-3' }, [openWa])]);

    const dbCard = card('Database', [statusLine('State', data.db && data.db.healthy ? `✔ Healthy (${data.db.ms} ms)` : '✖ Not healthy')]);

    const upstreamItems = (data.upstreams || []).map(u => {
      const words = `${STATE_WORDS[u.state] || u.state}${u.checking ? ' (checking…)' : ''}`;
      const note = u.state === 'healthy' ? ' API answering (devices not checked).' : '';
      const when = u.checkedAt ? ` Last checked ${malaysiaTime(u.checkedAt)}.` : '';
      return el('li', { className: 'mt-2' }, [el('span', { className: 'font-medium', text: `${u.name}: ` }), el('span', { text: `${words}.${note}${when}` })]);
    });
    const upstreamCard = card('Upstream APIs', [el('ul', { className: 'text-sm' }, upstreamItems.length ? upstreamItems
      : [el('li', { className: 'mt-2', text: 'No upstream APIs are set up.' })]),
    el('p', { className: 'mt-3 text-xs text-ab-muted', text: 'A check reads the API\'s description only. It shows the API is up, not that its devices answer.' })]);

    const t = data.today;
    let todayCard;
    if (!t) {
      todayCard = card('Today', [el('p', { className: 'mt-2 text-sm', text: 'Figures are unavailable right now.' })]);
    } else {
      const rate = t.errorRate === null ? 'No data' : `${(t.errorRate * 100).toFixed(1)}%`;
      const top = t.top.length
        ? el('ol', { className: 'mt-1 list-decimal pl-5 text-sm' }, t.top.map(c => el('li', { text: `${c.command}: ${c.count}` })))
        : el('p', { className: 'mt-1 text-sm', text: 'No data' });
      todayCard = card('Today (Malaysia time)', [
        statusLine('Requests', String(t.total)),
        statusLine('Done / failed', `${t.byResult.ok} / ${t.byResult.error}`),
        statusLine('Error rate', rate),
        statusLine('Refused attempts', String(t.refused)),
        statusLine('Rate limited', String(t.rateLimited)),
        ...(data.limits ? [statusLine('Team sends', `${data.limits.teamSendsToday} of ${data.limits.teamSendsPerDay} allowed today`)] : []),
        el('p', { className: 'mt-2 text-sm font-medium', text: 'Most used commands' }), top]);
    }
    grid.replaceChildren(waCard, dbCard, upstreamCard, todayCard);

    chartBox.replaceChildren();
    if (data.hourly) {
      const { chart, table: hidden } = barChart(data.hourly.map(h => ({ label: malaysiaHour(h.hourStart), count: h.count })),
        { title: 'Staff requests per hour, last 24 hours (Malaysia time)', valueHeading: 'Requests' });
      const caption = data.limits
        ? el('p', { className: 'mt-1 text-xs text-ab-muted', text: `Current limit for each person: ${data.limits.commandsPerMin} commands a minute and ${data.limits.commandsPerDay} a day (the default; a role or a command can set its own). The bars count all staff together.` })
        : null;
      chartBox.append(el('h2', { className: 'font-semibold', text: 'Requests per hour, last 24 hours' }), chart, hidden, ...(caption ? [caption] : []));
    }
    people(data.today, data.limits);
    stamp.textContent = data.generatedAt ? `Figures computed ${malaysiaTime(data.generatedAt)}.` : '';
  }

  async function refresh(background = false) {
    if (busy) return;
    busy = true;
    let checking = false;
    try {
      const out = await get('/api/overview', { background });
      if (out.status === 401) { window.location.assign('index.html'); return; }
      if (!out.ok) { message.textContent = out.error; message.hidden = false; return; }
      message.hidden = true;
      render(out.data);
      checking = (out.data.upstreams || []).some(u => u.checking);
    } finally {
      busy = false;
    }
    if (checking) {   // a check was still running: look once more, soon, so a change shows within 2 minutes (FR-022)
      clearTimeout(extra);
      extra = setTimeout(() => { if (!byId('panel-overview').hidden && document.visibilityState === 'visible') refresh(true); }, CHECKING_MS);
    }
  }

  autoRefresh({ panel: byId('panel-overview'), tab: byId('tab-overview'), ms: REFRESH_MS, refresh });
  await refresh(false);
}
