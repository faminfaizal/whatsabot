'use strict';
// Path templates (feature 004, research G3; constitution II). A command's address is its upstream's base URL plus a
// template such as `/api/ont/huawei/{hostname}/ont-info/{frame}/{slot}/{port}/{ont_id}`. Placeholders are whole segments.
// Values are put in by `build`, which accepts only already-validated values: a path value must be plain unreserved
// characters (letters, digits, `.`, `_`, `~`, `-`), a query value is encoded with encodeURIComponent (an interface name's
// `/` becomes %2F: data, never a separator). Anything else throws, so a bug can't build a different address.
//
//   parse(template)                          → { ok: true, placeholders } | { ok: false, why }
//   placeholders(template)                   → names, in order
//   build(base, template, values, query)     → URL string; values: { name: value }; query: [[name, value], …]

const STATIC_SEGMENT = /^[A-Za-z0-9._~-]{1,60}$/;
const PLACEHOLDER = /^\{([A-Za-z_][A-Za-z0-9_]{0,29})\}$/;
const PATH_VALUE = /^[A-Za-z0-9._~-]{1,64}$/;
const QUERY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,29}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

function parse(template) {
  const bad = why => ({ ok: false, why });
  if (typeof template !== 'string' || template.length < 2 || template.length > 300 || !template.startsWith('/')) return bad('shape');
  if (template.includes('..') || /[?#%\s\\]/.test(template)) return bad('chars');
  const names = [];
  for (const segment of template.slice(1).split('/')) {
    const ph = PLACEHOLDER.exec(segment);
    if (ph) {
      if (names.includes(ph[1])) return bad('duplicate');
      names.push(ph[1]);
    } else if (!STATIC_SEGMENT.test(segment)) {
      return bad('segment');
    }
  }
  return { ok: true, placeholders: names };
}

function placeholders(template) {
  const out = parse(template);
  if (!out.ok) throw new Error('template: invalid');
  return out.placeholders;
}

function build(base, template, values = {}, query = []) {
  const parsed = parse(template);
  if (!parsed.ok) throw new Error('template: invalid');
  const path = template.slice(1).split('/').map(segment => {
    const ph = PLACEHOLDER.exec(segment);
    if (!ph) return segment;
    const value = values[ph[1]];
    if (typeof value !== 'string' || !PATH_VALUE.test(value) || value.includes('..')) throw new Error('template: bad value');
    return encodeURIComponent(value);
  }).join('/');
  const pairs = query.map(([name, value]) => {
    if (!QUERY_NAME.test(name) || typeof value !== 'string' || !value.length || value.length > 200 || CONTROL.test(value)) {
      throw new Error('template: bad value');
    }
    return `${encodeURIComponent(name)}=${encodeURIComponent(value)}`;
  });
  return `${base}/${path}${pairs.length ? `?${pairs.join('&')}` : ''}`;
}

module.exports = { parse, placeholders, build };
