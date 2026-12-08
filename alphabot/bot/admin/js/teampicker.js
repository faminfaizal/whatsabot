// A list of labelled checkboxes, one per team, shared by the Users "Teams" action and the Teams tab's send form
// (feature 003; FR-005, FR-010). Team names go in through textContent only. Class names are complete literals.
import { el } from './dom.js';

const BOX = 'h-4 w-4 rounded border border-ab-border bg-ab-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ab-focus focus-visible:ring-offset-2';
const ROW = 'flex items-center gap-2';
const LABEL = 'text-sm';
const NONE = 'text-sm text-ab-muted';

// container: the element to fill. teams: [{ id, name }]. checked: a Set of ids. prefix: a unique id prefix.
export function fillTeamPicker(container, teams, checked, prefix, onChange = null) {
  if (!teams.length) {
    container.replaceChildren(el('p', { className: NONE, text: 'There are no teams yet.' }));
    return;
  }
  container.replaceChildren(...teams.map(t => {
    const input = el('input', { className: BOX, attrs: { type: 'checkbox', id: `${prefix}-${t.id}`, value: String(t.id) } });
    input.checked = checked.has(t.id);
    if (onChange) input.addEventListener('change', onChange);
    return el('div', { className: ROW }, [input, el('label', { className: LABEL, text: t.name, attrs: { for: `${prefix}-${t.id}` } })]);
  }));
}

// The ids ticked, in the order the boxes are shown.
export function pickedIds(container) {
  return [...container.querySelectorAll('input[type="checkbox"]')].filter(i => i.checked).map(i => Number(i.value));
}
