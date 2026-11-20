// DOM helpers. Untrusted text goes in through textContent only, never as HTML (constitution VI).
// Class names are passed as complete literal strings so Tailwind can find them.

export function byId(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node;
}

// el('p', { className: 'text-sm', text: 'Hi' }, [child, ...])
export function el(tag, { className, text, attrs } = {}, children = []) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) node.append(c);
  return node;
}

// The page's role="alert" region: set a message (announced by screen readers) or clear it.
export function showAlert(region, message, ref = null) {
  region.textContent = ref ? `${message} Reference: ${ref}` : message;
  region.hidden = false;
}

export function clearAlert(region) {
  region.textContent = '';
  region.hidden = true;
}

export function showError(region, result) {
  showAlert(region, result.error, result.ref);
}

// Disables a form's controls while a request is in flight, so a double submit can't send twice.
export function setBusy(form, busy) {
  for (const control of form.elements) control.disabled = busy;
  form.setAttribute('aria-busy', busy ? 'true' : 'false');
}
