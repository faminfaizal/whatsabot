// The Commands tab (feature 004 US4, US5; FR-023 to FR-031; contracts/admin-api.md). Everyone signed in sees the
// catalog; owners and admins also get the controls, import and test runs, and the server checks the role anyway. Every
// catalog and upstream string goes in through textContent only.
import { api, get, post } from './api.js';
import { byId, el, showError, clearAlert, setBusy } from './dom.js';

const CELL = 'border-t border-ab-border px-3 py-2 align-top';
const SMALL_BUTTON = 'rounded-md border border-ab-border bg-ab-surface px-2 py-1 text-sm text-ab-ink hover:bg-ab-page focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2';
const MUTED = 'mt-1 block text-xs text-ab-muted';
const FLAG = 'mt-1 block text-xs font-semibold text-ab-error';
const BLOCKED = { blocked_path: 'path not allowed', iface_off: 'interface commands are off' };
const WHY = { usage: 'wrong number of values', bad_value: 'a value is not valid', unknown_value: 'a value is not known',
  blocked_path: 'the path is not allowed', device_busy: 'the device is busy', busy: 'the bot is busy', timeout: 'the upstream timed out',
  upstream: 'the upstream failed', too_large: 'the answer is too large', bad_data: 'the answer was not usable' };

let alertBox;
let canWrite = false;
let upstreams = [];
let editingCommand = null;   // an id, or null for a new one
let editingList = null;      // { id, items } or null for a new one
let testing = null;          // the command under test

const notice = () => byId('commands-notice');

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

function button(text, label, onClick) {
  const b = el('button', { className: SMALL_BUTTON, text, attrs: { type: 'button', 'aria-label': label } });
  b.addEventListener('click', () => onClick(b));
  return b;
}

const row = cells => el('tr', {}, cells);
const cell = (text, children = []) => el('td', { className: CELL, text }, children);
const head = (text, children = []) => el('th', { className: CELL, text, attrs: { scope: 'row' } }, children);
const actions = buttons => el('td', { className: CELL }, [el('div', { className: 'flex flex-wrap gap-2' }, buttons)]);
const emptyRow = (text, columns) => row([el('td', { className: CELL, text, attrs: { colspan: String(columns) } })]);
const numberOrNull = id => (byId(id).value.trim() === '' ? null : Number(byId(id).value));

async function run(promise, done) {
  const result = await promise;
  if (!result.ok) {
    failed(result);
    return false;
  }
  if (done) say(done);
  return true;
}

// ---- commands ----

async function loadCommands() {
  const result = await get('/api/commands');
  if (!result.ok) {
    failed(result);
    return;
  }
  const rows = result.data.items.map(c => {
    const status = cell(c.enabled ? 'On' : 'Off');
    if (c.blocked) status.append(el('span', { className: FLAG, text: BLOCKED[c.blocked] || c.blocked }));
    const first = head(c.keyword);
    first.append(el('span', { className: MUTED, text: c.descriptionEn }));
    if (c.aliases.length) first.append(el('span', { className: MUTED, text: `also: ${c.aliases.join(', ')}` }));
    const count = Array.isArray(c.granted) ? c.granted.length : c.granted;
    const cells = [first, cell(c.upstreamName), status, cell(String(count))];
    cells.push(canWrite ? actions([
      button('Edit', `Edit ${c.keyword}`, () => openCommand(c.id)),
      button(c.enabled ? 'Switch off' : 'Switch on', `${c.enabled ? 'Switch off' : 'Switch on'} ${c.keyword}`, async () => {
        if (await run(post(`/api/commands/${c.id}/enabled`, { enabled: !c.enabled }), 'Saved.')) await loadCommands();
      }),
      button('Test', `Test ${c.keyword}`, () => openTest(c)),
      button('Delete', `Delete ${c.keyword}`, async () => {
        if (!window.confirm(`Delete the command ${c.keyword}? Its role access goes with it.`)) return;
        if (await run(api('DELETE', `/api/commands/${c.id}`), 'Deleted.')) await reload();
      }),
    ]) : cell('-'));
    return row(cells);
  });
  byId('commands-body').replaceChildren(...(rows.length ? rows : [emptyRow('No commands yet.', 5)]));
}

function fillUpstreamSelect(selected) {
  byId('command-upstream').replaceChildren(...upstreams.map(u => el('option', { text: u.name, attrs: { value: String(u.id) } })));
  if (selected) byId('command-upstream').value = String(selected);
}

function showCommandForm(title, values) {
  byId('command-form-text').textContent = title;
  fillUpstreamSelect(values.upstreamId);
  byId('command-keywords').value = (values.keywords || []).join(', ');
  byId('command-path').value = values.pathTemplate || '';
  byId('command-desc-en').value = values.descriptionEn || '';
  byId('command-desc-ms').value = values.descriptionMs || '';
  byId('command-example').value = values.example || '';
  byId('command-params').value = JSON.stringify(values.params || [], null, 2);
  byId('command-format').value = (values.output && values.output.format) || 'kv';
  byId('command-columns').value = ((values.output && values.output.columns) || []).join(', ');
  byId('command-cache').value = String(values.cacheTtlS || 0);
  byId('command-rate-min').value = values.ratePerMin === null || values.ratePerMin === undefined ? '' : String(values.ratePerMin);
  byId('command-rate-day').value = values.ratePerDay === null || values.ratePerDay === undefined ? '' : String(values.ratePerDay);
  byId('command-live').checked = Boolean(values.liveDevice);
  byId('command-sensitive').checked = Boolean(values.allowSensitivePath);
  byId('command-enabled').checked = Boolean(values.enabled);
  byId('command-form').hidden = false;
  byId('command-keywords').focus();
}

async function openCommand(id) {
  const result = await get(`/api/commands/${id}`);
  if (!result.ok) {
    failed(result);
    return;
  }
  editingCommand = id;
  showCommandForm(`Edit ${result.data.keywords[0]}`, result.data);
}

async function saveCommand(event) {
  event.preventDefault();
  let params;
  try {
    params = JSON.parse(byId('command-params').value || '[]');
  } catch {
    failed({ status: 400, error: 'The parameters are not valid JSON.' });
    return;
  }
  const columns = byId('command-columns').value.split(',').map(s => s.trim()).filter(Boolean);
  const output = { format: byId('command-format').value };
  if (columns.length) output.columns = columns;
  const body = {
    keywords: byId('command-keywords').value.split(',').map(s => s.trim()).filter(Boolean),
    upstreamId: Number(byId('command-upstream').value),
    pathTemplate: byId('command-path').value.trim(),
    descriptionEn: byId('command-desc-en').value.trim(),
    descriptionMs: byId('command-desc-ms').value.trim(),
    example: byId('command-example').value.trim(),
    params,
    output,
    cacheTtlS: Number(byId('command-cache').value || 0),
    ratePerMin: numberOrNull('command-rate-min'),
    ratePerDay: numberOrNull('command-rate-day'),
    liveDevice: byId('command-live').checked,
    allowSensitivePath: byId('command-sensitive').checked,
    enabled: byId('command-enabled').checked,
  };
  const form = byId('command-form');
  setBusy(form, true);
  const ok = await run(post(editingCommand ? `/api/commands/${editingCommand}` : '/api/commands', body), 'Command saved.');
  setBusy(form, false);
  if (!ok) return;
  form.hidden = true;
  await reload();
}

// ---- test run (US5) ----

function openTest(command) {
  testing = command;
  byId('test-form-text').textContent = `Test ${command.keyword}${command.example ? ` (e.g. ${command.example})` : ''}`;
  byId('test-values').value = '';
  byId('test-result').hidden = true;
  byId('test-form').hidden = false;
  byId('test-values').focus();
}

async function testRun(event) {
  event.preventDefault();
  const form = byId('test-form');
  const values = byId('test-values').value.trim().split(/\s+/).filter(Boolean);
  setBusy(form, true);
  const result = await post(`/api/commands/${testing.id}/test`, { values });
  setBusy(form, false);
  if (!result.ok) {
    failed(result);
    return;
  }
  const d = result.data;
  const out = byId('test-result');
  if (d.ok) {
    out.textContent = `${d.attachment ? `(Sent as a .${d.attachment} file in WhatsApp)\n` : ''}${d.text}\n\n${d.bytes} bytes, ${d.ms} ms, ref ${d.ref}`;
  } else {
    out.textContent = `Failed: ${WHY[d.why] || d.why}. Ref ${d.ref}.`;
  }
  out.hidden = false;
}

// ---- upstreams and reading their descriptions (US5) ----

function prefill(upstream, endpoint) {
  const params = endpoint.params.map(p => ({ name: p.name, in: p.in, type: p.type, label_en: p.name, label_ms: p.name }));
  const words = endpoint.path.split('/').filter(s => s && s !== 'api' && !s.startsWith('{'));
  editingCommand = null;
  showCommandForm(`New command from ${endpoint.path}`, {
    upstreamId: upstream.id, keywords: [words.slice(-2).join(' ').toUpperCase()], pathTemplate: endpoint.path,
    descriptionEn: endpoint.summary, descriptionMs: endpoint.summary, params, output: { format: 'kv' }, allowSensitivePath: false, enabled: false,
  });
}

async function readSpec(upstream, opener) {
  opener.disabled = true;
  const result = await post(`/api/upstreams/${upstream.id}/spec`);
  opener.disabled = false;
  if (!result.ok) {
    failed(result);
    return;
  }
  const { endpoints, hidden } = result.data;
  byId('spec-heading').textContent = `${upstream.name}: ${endpoints.length} read endpoints (${hidden} not offered)`;
  byId('spec-list').replaceChildren(...endpoints.map(e => el('li', { className: 'flex flex-wrap items-center gap-2' }, [
    button('Use', `Use ${e.path}`, () => prefill(upstream, e)),
    el('span', { className: 'font-mono', text: e.path }),
    el('span', { className: 'text-ab-muted', text: e.soft ? `${e.summary} (off unless allowed)` : e.summary }),
  ])));
  byId('spec-box').hidden = false;
}

async function loadUpstreams() {
  const result = await get('/api/upstreams');
  if (!result.ok) {
    failed(result);
    return;
  }
  upstreams = result.data.items;
  const rows = upstreams.map(u => row([
    head(u.name),
    cell(u.baseUrl),
    cell(u.enabled ? 'On' : 'Off'),
    cell(String(u.commandCount)),
    canWrite ? actions([
      button('Read API', `Read the API description of ${u.name}`, b => readSpec(u, b)),
      button(u.enabled ? 'Switch off' : 'Switch on', `${u.enabled ? 'Switch off' : 'Switch on'} ${u.name}`, async () => {
        if (await run(post(`/api/upstreams/${u.id}`, { enabled: !u.enabled }), 'Saved.')) await reload();
      }),
      button('Delete', `Delete ${u.name}`, async () => {
        if (!window.confirm(`Delete the upstream ${u.name}?`)) return;
        if (await run(api('DELETE', `/api/upstreams/${u.id}`), 'Deleted.')) await reload();
      }),
    ]) : cell('-'),
  ]));
  byId('upstreams-body').replaceChildren(...(rows.length ? rows : [emptyRow('No upstreams yet.', 5)]));
}

async function addUpstream(event) {
  event.preventDefault();
  const ok = await run(post('/api/upstreams', { name: byId('upstream-name').value, baseUrl: byId('upstream-url').value.trim() }), 'Upstream added.');
  if (!ok) return;
  byId('upstream-form').reset();
  await reload();
}

// ---- value lists ----

function resetListForm() {
  editingList = null;
  byId('list-form').reset();
  byId('list-form-text').textContent = 'New list';
  byId('list-form-cancel').hidden = true;
}

async function openList(list) {
  const result = await get(`/api/value-lists/${list.id}`);
  if (!result.ok) {
    failed(result);
    return;
  }
  editingList = { id: list.id, items: result.data.items };
  byId('list-form-text').textContent = `Edit ${list.name}`;
  byId('list-name').value = list.name;
  byId('list-items').value = result.data.items.join('\n');
  byId('list-form-cancel').hidden = false;
  byId('list-items').focus();
}

async function saveList(event) {
  event.preventDefault();
  const items = byId('list-items').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const name = byId('list-name').value.trim();
  let request;
  if (editingList) {
    const before = new Set(editingList.items);
    const after = new Set(items);
    request = post(`/api/value-lists/${editingList.id}`, { name, add: items.filter(v => !before.has(v)), remove: editingList.items.filter(v => !after.has(v)) });
  } else {
    request = post('/api/value-lists', { name, items });
  }
  if (!await run(request, 'List saved.')) return;
  resetListForm();
  await reload();
}

async function loadLists() {
  const result = await get('/api/value-lists');
  if (!result.ok) {
    failed(result);
    return;
  }
  const rows = result.data.items.map(l => row([
    head(l.name),
    cell(String(l.itemCount)),
    cell(`${l.commands} command(s)`),
    canWrite ? actions([
      button('Edit', `Edit ${l.name}`, () => openList(l)),
      button('Delete', `Delete ${l.name}`, async () => {
        if (!window.confirm(`Delete the list ${l.name}?`)) return;
        if (await run(api('DELETE', `/api/value-lists/${l.id}`), 'Deleted.')) await reload();
      }),
    ]) : cell('-'),
  ]));
  byId('lists-body').replaceChildren(...(rows.length ? rows : [emptyRow('No value lists yet.', 4)]));
}

async function reload() {
  await loadUpstreams();
  await Promise.all([loadCommands(), loadLists()]);
}

export async function initCommands(me, alert) {
  alertBox = alert;
  canWrite = me.role === 'owner' || me.role === 'admin';
  byId('command-format').replaceChildren(...[['kv', 'Name: value lines'], ['table', 'Table'], ['raw', 'Plain text']]
    .map(([value, text]) => el('option', { text, attrs: { value } })));
  byId('command-new').hidden = !canWrite;
  byId('upstream-form').hidden = !canWrite;
  byId('list-form').hidden = !canWrite;
  byId('command-new').addEventListener('click', () => {
    editingCommand = null;
    showCommandForm('New command', { enabled: false });
  });
  byId('command-form').addEventListener('submit', saveCommand);
  byId('command-form-cancel').addEventListener('click', () => { byId('command-form').hidden = true; });
  byId('test-form').addEventListener('submit', testRun);
  byId('test-form-cancel').addEventListener('click', () => { byId('test-form').hidden = true; });
  byId('upstream-form').addEventListener('submit', addUpstream);
  byId('list-form').addEventListener('submit', saveList);
  byId('list-form-cancel').addEventListener('click', resetListForm);
  await reload();
}
