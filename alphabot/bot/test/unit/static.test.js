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

test('the app shell has a tablist with only the Admins tab (FR-037)', () => {
  const html = read('app.html');
  assert.match(html, /role="tablist"/);
  const tabs = [...html.matchAll(/role="tab"[^>]*>([^<]*)</g)].map(m => m[1]);
  assert.deepEqual(tabs, ['Admins']);
});
