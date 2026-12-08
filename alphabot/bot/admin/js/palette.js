// The dashboard's only colours (research R17, SC-009). Each one is defined once in admin/src/app.css as
// --color-ab-<name>, which gives the Tailwind utilities bg-ab-<name>, text-ab-<name>, border-ab-<name> and so on.
// Pages use no other colour classes. test/unit/contrast.test.js checks that app.css matches these values, that
// every pair below meets WCAG 2.1 AA (text 4.5:1, ui 3:1), and that no page uses a colour outside this list.
// Not loaded by any page: it is the checked record of the palette. Dark theme since 2026-12-08 (Min).

export const COLORS = Object.freeze({
  page: '#0f172a',          // page background
  surface: '#1e293b',       // cards, inputs
  ink: '#f1f5f9',           // body text
  muted: '#a3b1c6',         // secondary text, hints
  border: '#8291a8',        // input and card borders
  accent: '#60a5fa',        // buttons, links, selected tab
  'accent-hover': '#93c5fd',
  'on-accent': '#0f172a',   // text on accent
  focus: '#93c5fd',         // focus rings
  error: '#fca5a5',         // error text
  'error-bg': '#450a0a',    // error box background
  ok: '#86efac',            // success text
  'ok-bg': '#052e16',       // success box background
});

// [foreground, background, kind]: kind 'text' needs 4.5:1, 'ui' needs 3:1 (WCAG 1.4.3, 1.4.11).
export const PAIRS = Object.freeze([
  ['ink', 'page', 'text'],
  ['ink', 'surface', 'text'],
  ['muted', 'page', 'text'],
  ['muted', 'surface', 'text'],
  ['accent', 'surface', 'text'],
  ['accent', 'page', 'text'],
  ['on-accent', 'accent', 'text'],
  ['on-accent', 'accent-hover', 'text'],
  ['error', 'error-bg', 'text'],
  ['error', 'surface', 'text'],
  ['ok', 'ok-bg', 'text'],
  ['ok', 'surface', 'text'],
  ['border', 'surface', 'ui'],
  ['border', 'page', 'ui'],
  ['focus', 'surface', 'ui'],
  ['focus', 'page', 'ui'],
  ['accent', 'surface', 'ui'],
]);
