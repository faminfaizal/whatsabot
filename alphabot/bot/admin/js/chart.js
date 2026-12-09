// An SVG bar chart built with DOM APIs (constitution VI: charts are inline SVG styled with classes), plus a visually
// hidden table with the same numbers for screen readers and keyboard users (feature 005 FR-019, US4 scenario 4).
// Colours come only from the palette (admin/js/palette.js) through literal Tailwind classes.
import { el } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
const WIDTH = 720;
const HEIGHT = 220;
const LEFT = 36;
const TOP = 12;
const BOTTOM = 28;

function node(tag, attrs, classes = []) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

// buckets: [{ label, count }] oldest first. Returns { chart, table }: the SVG and the hidden table.
export function barChart(buckets, { title, valueHeading }) {
  const max = Math.max(1, ...buckets.map(b => b.count));
  const plotW = WIDTH - LEFT - 8;
  const plotH = HEIGHT - TOP - BOTTOM;
  const slot = plotW / buckets.length;
  const bar = slot * 0.7;

  const svg = node('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, role: 'img', 'aria-label': title, width: '100%', preserveAspectRatio: 'xMidYMid meet' });
  svg.append(node('title', {}));
  svg.lastChild.textContent = title;

  const axis = node('line', { x1: LEFT, y1: TOP + plotH, x2: WIDTH - 8, y2: TOP + plotH });
  axis.classList.add('stroke-ab-border');
  svg.append(axis);
  for (const [value, y] of [[0, TOP + plotH], [max, TOP]]) {
    const t = node('text', { x: LEFT - 6, y: y + 4, 'text-anchor': 'end', 'font-size': 11 });
    t.classList.add('fill-ab-muted');
    t.textContent = String(value);
    svg.append(t);
  }
  buckets.forEach((b, i) => {
    const h = Math.round((b.count / max) * plotH);
    const x = LEFT + i * slot + (slot - bar) / 2;
    if (b.count > 0) {
      const rect = node('rect', { x, y: TOP + plotH - h, width: bar, height: h, rx: 2 });
      rect.classList.add('fill-ab-accent');
      svg.append(rect);
    }
    if (i % 3 === 0) {
      const t = node('text', { x: x + bar / 2, y: HEIGHT - 8, 'text-anchor': 'middle', 'font-size': 11 });
      t.classList.add('fill-ab-muted');
      t.textContent = b.label;
      svg.append(t);
    }
  });

  const table = el('table', { className: 'sr-only' }, [
    el('caption', { text: title }),
    el('thead', {}, [el('tr', {}, [el('th', { text: 'Hour (Malaysia time)', attrs: { scope: 'col' } }), el('th', { text: valueHeading, attrs: { scope: 'col' } })])]),
    el('tbody', {}, buckets.map(b => el('tr', {}, [el('th', { text: b.label, attrs: { scope: 'row' } }), el('td', { text: String(b.count) })]))),
  ]);
  return { chart: svg, table };
}
