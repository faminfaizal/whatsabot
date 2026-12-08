// JSON calls to the admin API (contracts/admin-api.md). Every request carries X-Requested-With: alphabot; the
// browser adds the same-origin Origin header on writes (FR-016). Tokens live in HttpOnly cookies, never here.
// Result: { ok: true, status, data } or { ok: false, status, error, ref, data } (ref is null when there was no reply;
// data is the parsed error body, e.g. a 409's stored outcome).

const NETWORK_ERROR = 'Can\'t reach the server. Check your connection and try again.';
const GENERIC_ERROR = 'Something went wrong. Try again.';

export async function api(method, path, body) {
  const init = { method, headers: { 'X-Requested-With': 'alphabot' }, credentials: 'same-origin', cache: 'no-store' };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    return { ok: false, status: 0, error: NETWORK_ERROR, ref: null, data: null };
  }
  let data = null;
  if (res.status !== 204) {
    try { data = await res.json(); } catch { data = null; }
  }
  if (res.ok) return { ok: true, status: res.status, data };
  const error = data && typeof data.error === 'string' ? data.error : GENERIC_ERROR;
  const ref = data && typeof data.ref === 'string' ? data.ref : null;
  return { ok: false, status: res.status, error, ref, data };
}

export const get = path => api('GET', path);
export const post = (path, body = {}) => api('POST', path, body);

// Where each `next` value from the sign-in flow leads.
export function pageFor(next) {
  if (next === 'done') return 'app.html';
  if (next === 'change_password') return 'password.html?first=1';
  if (next === 'enrol') return 'enrol.html';
  return 'index.html';
}
