'use strict';
// T032: the dashboard files keep to the strict CSP and the constitution VI rules: no inline script or style,
// no HTML sinks, class names as complete literals, no CDN, labelled inputs, and only the FR-037 pages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADMIN = path.join(__dirname, '..', '..', 'admin');
const PAGES = ['app.html', 'enrol.html', 'index.html', 'password.html'];
const read = rel => fs.readFileSync(path.join(ADMIN, rel), 'utf8');
const htmlFiles = () => fs.readdirSync(ADMIN).filter(f => f.endsWith('.html')).sort();
const jsFiles = () => fs.readdirSync(path.join(ADMIN, 'js')).filter(f => f.endsWith('.js')).map(f => `js/${f}`);

test('FR-037: exactly the sign-in, password, enrolment and app pages exist', () => {
  assert.deepEqual(htmlFiles(), PAGES);
});

test('CSP: no inline script, inline style, style attribute or inline event handler in any page', () => {
  for (const f of htmlFiles()) {
    const html = read(f);
    const scripts = html.match(/<script\b[^>]*>/gi) || [];
    assert.ok(scripts.length >= 1, `${f} loads its module`);
    for (const tag of scripts) {
      assert.match(tag, /\bsrc="js\/[a-z]+\.js"/, `${f}: every script has a local src: ${tag}`);
      assert.match(tag, /\btype="module"/, `${f}: scripts are ES modules: ${tag}`);
    }
    assert.doesNotMatch(html, /<script\b[^>]*>(?!\s*<\/script>)/i, `${f}: no code inside a script tag`);
    assert.doesNotMatch(html, /<style\b/i, `${f}: no <style>`);
    assert.doesNotMatch(html, /\sstyle\s*=/i, `${f}: no style attribute`);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${f}: no inline event handler`);
    assert.doesNotMatch(html, /javascript:/i, `${f}: no javascript: URL`);
    assert.match(html, /<link rel="stylesheet" href="assets\/app\.css">/, `${f}: uses the compiled stylesheet`);
  }
});

test('no CDN: pages and scripts reference only same-origin files', () => {
  for (const f of [...htmlFiles(), ...jsFiles()]) {
    assert.doesNotMatch(read(f), /(src|href)\s*=\s*["'](https?:)?\/\//i, `${f}: no external src or href`);
    assert.doesNotMatch(read(f), /\bimport\s[^;]*from\s*["'](https?:)?\/\//, `${f}: no external import`);
  }
});

test('constitution VI: no innerHTML, outerHTML, insertAdjacentHTML, document.write, eval or new Function', () => {
  for (const f of jsFiles()) {
    const js = read(f);
    for (const sink of [/\.innerHTML\b/, /\.outerHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new\s+Function\b/]) {
      assert.doesNotMatch(js, sink, `${f}: ${sink}`);
    }
  }
});

test('constitution VI: class names are complete literals, never concatenated or templated', () => {
  for (const f of jsFiles()) {
    const js = read(f);
    for (const m of js.matchAll(/className\s*[=:]\s*([^;,\n}]+)/g)) {
      assert.doesNotMatch(m[1], /[+`]/, `${f}: className built from parts: ${m[0]}`);
    }
    for (const m of js.matchAll(/classList\.(?:add|remove|toggle|replace)\(([^)]*)\)/g)) {
      assert.match(m[1], /^\s*'[^'`+]*'(\s*,\s*'[^'`+]*')*\s*$/, `${f}: classList takes literal strings: ${m[0]}`);
    }
    assert.doesNotMatch(js, /setAttribute\(\s*['"](class|style)['"]/, `${f}: no class or style via setAttribute`);
  }
  for (const f of htmlFiles()) {
    for (const m of read(f).matchAll(/\sclass="([^"]*)"/g)) {
      assert.doesNotMatch(m[1], /\$\{|\{\{/, `${f}: templated class attribute`);
    }
  }
});

test('every visible input has a label, and code inputs are numeric one-time-code fields', () => {
  for (const f of htmlFiles()) {
    const html = read(f);
    for (const m of html.matchAll(/<input\b[^>]*>/g)) {
      const tag = m[0];
      if (/type="hidden"/.test(tag)) continue;
      const id = (tag.match(/\sid="([^"]+)"/) || [])[1];
      assert.ok(id, `${f}: input without id: ${tag}`);
      assert.match(html, new RegExp(`<label for="${id}"`), `${f}: #${id} has a <label>`);
      if (id === 'code') {
        assert.match(tag, /inputmode="numeric"/, `${f}: #code is numeric`);
        assert.match(tag, /autocomplete="one-time-code"/, `${f}: #code autocompletes a one-time code`);
      }
    }
  }
});

test('every page has an alert region, and every control shows a focus-visible ring', () => {
  for (const f of htmlFiles()) {
    const html = read(f);
    assert.match(html, /<div id="alert" role="alert"/, `${f}: role="alert" region`);
    for (const m of html.matchAll(/<(input|button|a|select|textarea)\b[^>]*>/g)) {
      assert.match(m[0], /focus-visible:ring-2/, `${f}: no visible focus on ${m[0].slice(0, 60)}`);
    }
  }
});

test('the app shell has a tablist: the feature 005 tabs first (Overview, Activity, Audit), then Admins, feature 002\'s tabs, 003\'s Teams and 004\'s Commands', () => {
  const html = read('app.html');
  assert.match(html, /role="tablist"/);
  const tabs = [...html.matchAll(/role="tab"[^>]*>([^<]*)</g)].map(m => m[1]);
  assert.deepEqual(tabs, ['Overview', 'Activity', 'Audit', 'Admins', 'WhatsApp', 'Registrations', 'Users', 'Teams', 'Commands', 'Roles', 'Settings']);
  assert.match(html, /<button id="tab-overview"[^>]*aria-selected="true"/, 'Overview opens first');
});

// ---- T057 (feature 002; FR-045a, FR-046, SC-009): the five new tabs are in the scanned files above, and the auditor
// view never offers Registrations or Users: their tabs start hidden and their scripts return before any request. ----
test('feature 002: Registrations and Users are hidden from auditors; every new tab has its script', () => {
  const html = read('app.html');
  for (const id of ['tab-registrations', 'tab-users']) {
    assert.match(html, new RegExp(`<button id="${id}"[^>]*\\shidden[\\s>]`), `#${id} starts hidden`);
  }
  for (const id of ['tab-whatsapp', 'tab-roles', 'tab-settings']) {
    assert.doesNotMatch(html, new RegExp(`<button id="${id}"[^>]*\\shidden[\\s>]`), `#${id} is shown to every role`);
  }
  for (const f of ['js/registrations.js', 'js/users.js']) {
    assert.match(read(f), /if \(me\.role !== 'owner' && me\.role !== 'admin'\) return;/, `${f} does nothing for an auditor`);
  }
  const files = jsFiles();
  for (const f of ['js/whatsapp.js', 'js/registrations.js', 'js/users.js', 'js/roles.js', 'js/settings.js']) {
    assert.ok(files.includes(f), `${f} is covered by the CSP, sink and class-name checks above`);
  }
  for (const panel of ['panel-whatsapp', 'panel-registrations', 'panel-users', 'panel-roles', 'panel-settings']) {
    assert.match(html, new RegExp(`<section id="${panel}" role="tabpanel"[^>]*tabindex="0"`), `#${panel} is keyboard reachable`);
  }
});

// ---- T032 (feature 003; FR-003, FR-020, constitution VI): the Teams tab is shown to every role, but an auditor gets no
// controls (the send form, the new-team button and the recipients column start hidden and the script keeps them so);
// the new scripts are in the scanned files above. ----
test('feature 003: Teams is shown to every role, its controls start hidden, and its scripts are scanned', () => {
  const html = read('app.html');
  assert.doesNotMatch(html, /<button id="tab-teams"[^>]*\shidden[\s>]/, '#tab-teams is shown to every role');
  assert.match(html, /<section id="panel-teams" role="tabpanel"[^>]*tabindex="0"/, '#panel-teams is keyboard reachable');
  assert.match(html, /<div id="send-box" hidden>/, 'the send form starts hidden');
  assert.match(html, /<button id="team-new" type="button" hidden/, 'New team starts hidden');
  for (const id of ['teams-col-actions', 'sends-col-actions']) assert.match(html, new RegExp(`<th id="${id}"[^>]*\\shidden[\\s>]`), `#${id} starts hidden`);
  const js = read('js/teams.js');
  assert.match(js, /canWrite = me\.role === 'owner' \|\| me\.role === 'admin'/, 'the controls follow the role');
  assert.match(js, /byId\('send-box'\)\.hidden = !canWrite/);
  assert.match(js, /if \(canWrite\) cells\.push/, 'the recipients column is built only for owners and admins');
  const files = jsFiles();
  for (const f of ['js/teams.js', 'js/teampicker.js']) assert.ok(files.includes(f), `${f} is covered by the CSP, sink and class-name checks above`);
  assert.match(read('js/users.js'), /if \(me\.role !== 'owner' && me\.role !== 'admin'\) return;/, 'the Users tab (with its Teams column) is still owners and admins only');
});

// ---- T041 (feature 004; FR-024, constitution VI): Commands is shown to every role, its controls start hidden for
// auditors, and the new scripts are scanned by the checks above. ----
test('feature 004: Commands is shown to every role, its controls start hidden, and its scripts are scanned', () => {
  const html = read('app.html');
  assert.doesNotMatch(html, /<button id="tab-commands"[^>]*\shidden[\s>]/, '#tab-commands is shown to every role');
  assert.match(html, /<section id="panel-commands" role="tabpanel"[^>]*tabindex="0"/);
  for (const id of ['command-new', 'command-form', 'upstream-form', 'list-form', 'limits-save', 'access-form']) {
    assert.match(html, new RegExp(`<(button|form) id="${id}"[^>]*\\shidden[\\s>]`), `#${id} starts hidden`);
  }
  assert.match(read('js/commands.js'), /canWrite = me\.role === 'owner' \|\| me\.role === 'admin'/);
  assert.match(read('js/roleaccess.js'), /canWrite = me\.role === 'owner' \|\| me\.role === 'admin'/);
  const files = jsFiles();
  for (const f of ['js/commands.js', 'js/roleaccess.js']) assert.ok(files.includes(f), `${f} is covered by the checks above`);
});

// ---- T045 (feature 005; FR-017, FR-022, FR-031, constitution VI): the Overview, Activity and Audit tabs ----
test('feature 005: the three tabs are shown to every role, keyboard reachable, and their scripts are scanned', () => {
  const html = read('app.html');
  for (const name of ['overview', 'activity', 'audit']) {
    assert.doesNotMatch(html, new RegExp(`<button id="tab-${name}"[^>]*\\shidden[\\s>]`), `#tab-${name} is shown to every role`);
    assert.match(html, new RegExp(`<section id="panel-${name}" role="tabpanel"[^>]*tabindex="0"`), `#panel-${name} is keyboard reachable`);
    assert.match(html, new RegExp(`<div id="${name}-body"`), `#${name}-body exists`);
  }
  assert.match(html, /<div id="retention-box"/, 'the retention block is in Settings');
  const files = jsFiles();
  for (const f of ['js/overview.js', 'js/activity.js', 'js/auditlog.js', 'js/chart.js', 'js/ui.js']) {
    assert.ok(files.includes(f), `${f} is covered by the CSP, sink and class-name checks above`);
  }
});

test('feature 005: no script holds an external address (the SVG namespace is the one allowed string) and charts are built as elements', () => {
  for (const f of jsFiles()) {
    const js = read(f).replace('http://www.w3.org/2000/svg', '');
    assert.doesNotMatch(js, /https?:\/\//, `${f}: no external address`);
  }
  const chart = read('js/chart.js');
  assert.match(chart, /createElementNS\(/, 'the chart is built with createElementNS');
  assert.doesNotMatch(chart, /DOMParser|\.src\s*=|<svg/, 'no markup strings, no image source');
  assert.match(chart, /sr-only/, 'the chart has a table for screen readers');
});

test('feature 005: timer-driven refreshes are marked as background so they never renew the idle timer (FR-031)', () => {
  const ui = read('js/ui.js');
  assert.match(ui, /refresh\(true\)/, 'the timer and visibility refresh pass background');
  assert.match(ui, /refresh\(false\)/, 'a tab click is an ordinary request');
  assert.match(read('js/api.js'), /X-Alphabot-Background/);
  for (const f of ['js/overview.js', 'js/activity.js']) assert.match(read(f), /autoRefresh\(/, `${f} refreshes through autoRefresh`);
  assert.match(read('js/auditlog.js'), /get\('\/api\/audit\/verify', \{ background: true \}\)/, 'the check poll is background');
});

test('feature 005: the export is a POST that saves a Blob, and the retention save sends the confirmation only after the server asks', () => {
  assert.match(read('js/api.js'), /export async function download\(/);
  assert.match(read('js/api.js'), /method: 'POST'/);
  const audit = read('js/auditlog.js');
  assert.match(audit, /download\('\/api\/audit\/export'/);
  const settings = read('js/settings.js');
  assert.match(settings, /r\.status === 409/);
  assert.match(settings, /\{ days: n, confirm: true \}/);
  assert.match(settings, /\{ days: n \}/);
});

test('feature 005: the daily health summary is wired to the 00:00 UTC run and to a graceful stop', () => {
  const flows = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'wa', 'flows.js'), 'utf8');
  assert.match(flows, /health\.start\(health\.writeSummary\)/);
  assert.match(flows, /health\.stop\(\)/);
  assert.match(flows, /await health\.flush\(health\.writeSummary\)/);
});
