// The dashboard's only colours (research R17, SC-009). Each one is defined once in admin/src/app.css as
// --color-ab-<name>, which gives the Tailwind utilities bg-ab-<name>, text-ab-<name>, border-ab-<name> and so on.
// Pages use no other colour classes. test/unit/contrast.test.js checks that app.css matches these values, that
// every pair below meets WCAG 2.1 AA (text 4.5:1, ui 3:1), and that no page uses a colour outside this list.
// Not loaded by any page: it is the checked record of the palette.

export const COLORS = Object.freeze({
  page: '#f8fafc',          // page background
  surface: '#ffffff',       // cards, inputs
  ink: '#0f172a',           // body text
  muted: '#475569',         // secondary text, hints
  border: '#64748b',        // input and card borders
  accent: '#1d4ed8',        // buttons, links, selected tab
  'accent-hover': '#1e40af',
  'on-accent': '#ffffff',   // text on accent
  focus: '#1d4ed8',         // focus rings
  error: '#b91c1c',         // error text
  'error-bg': '#fef2f2',    // error box background
  ok: '#15803d',            // success text
  'ok-bg': '#f0fdf4',       // success box background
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
