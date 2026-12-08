'use strict';
// T040 / SC-009: the palette in admin/js/palette.js meets WCAG 2.1 AA, admin/src/app.css defines exactly those
// colours, and no page or script uses a colour class from outside the palette.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADMIN = path.join(__dirname, '..', '..', 'admin');
const read = rel => fs.readFileSync(path.join(ADMIN, rel), 'utf8');

// palette.js is a browser ES module; load it as one regardless of the package's module type.
const loadPalette = () => import(`data:text/javascript,${encodeURIComponent(read('js/palette.js'))}`);

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('the ratio function matches known WCAG values', () => {
  assert.equal(Math.round(ratio('#000000', '#ffffff') * 100) / 100, 21);
  assert.equal(Math.round(ratio('#777777', '#ffffff') * 100) / 100, 4.48);
});

test('SC-009: every palette pair meets AA (text 4.5:1, ui 3:1)', async () => {
  const { COLORS, PAIRS } = await loadPalette();
  assert.ok(PAIRS.length > 0);
  for (const [fg, bg, kind] of PAIRS) {
    assert.ok(COLORS[fg] && COLORS[bg], `unknown colour in pair ${fg}/${bg}`);
    const need = kind === 'text' ? 4.5 : 3;
    const got = ratio(COLORS[fg], COLORS[bg]);
    assert.ok(got >= need, `${fg} on ${bg} (${kind}) is ${got.toFixed(2)}:1, needs ${need}:1`);
  }
});

test('app.css defines exactly the palette colours, and nothing else', async () => {
  const { COLORS } = await loadPalette();
  const css = read('src/app.css');
  const defined = Object.fromEntries([...css.matchAll(/--color-ab-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map(m => [m[1], m[2]]));
  assert.deepEqual(defined, { ...COLORS });
  assert.equal((css.match(/--color-[a-z0-9-]+\s*:/g) || []).length, Object.keys(COLORS).length, 'no other colour variables defined');
});

const PREFIX = '(?:bg|text|border(?:-[trblxy])?|ring(?:-offset)?|outline|divide|fill|stroke|decoration|placeholder|caret|shadow|from|via|to)';
const TAILWIND_COLOR = new RegExp(`\\b${PREFIX}-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\\d{2,3}|white|black|transparent|current|inherit)\\b`, 'g');
const AB_COLOR = new RegExp(`\\b${PREFIX}-ab-([a-z]+(?:-[a-z]+)*)`, 'g');

test('pages and scripts use only palette colours', async () => {
  const { COLORS } = await loadPalette();
  const files = [
    ...fs.readdirSync(ADMIN).filter(f => f.endsWith('.html')),
    ...fs.readdirSync(path.join(ADMIN, 'js')).filter(f => f.endsWith('.js') && f !== 'palette.js').map(f => `js/${f}`),
  ];
  let used = 0;
  for (const f of files) {
    const text = read(f);
    assert.deepEqual(text.match(TAILWIND_COLOR) || [], [], `${f}: colour classes outside the palette`);
    for (const m of text.matchAll(AB_COLOR)) {
      used++;
      assert.ok(Object.prototype.hasOwnProperty.call(COLORS, m[1]), `${f}: ${m[0]} is not in the palette`);
    }
  }
  assert.ok(used > 0, 'the pages use the palette');
});
