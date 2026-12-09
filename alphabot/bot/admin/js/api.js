// JSON calls to the admin API (contracts/admin-api.md). Every request carries X-Requested-With: alphabot; the
// browser adds the same-origin Origin header on writes (FR-016). Tokens live in HttpOnly cookies, never here.
// Result: { ok: true, status, data } or { ok: false, status, error, ref, data } (ref is null when there was no reply;
// data is the parsed error body, e.g. a 409's stored outcome).

const NETWORK_ERROR = 'Can\'t reach the server. Check your connection and try again.';
const GENERIC_ERROR = 'Something went wrong. Try again.';

// options.background marks a timer-driven refresh: the server then doesn't renew the idle timer (FR-031).
export async function api(method, path, body, options = {}) {
  const init = { method, headers: { 'X-Requested-With': 'alphabot' }, credentials: 'same-origin', cache: 'no-store' };
  if (options.background) init.headers['X-Alphabot-Background'] = '1';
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

// Saves the response of a POST as a file (feature 005 export): the body is read as a Blob and handed to the browser through a
// temporary object URL that is revoked straight after. A rejected request, or a stream the server cut off, saves nothing.
export async function download(path, body, fallbackName = 'download.csv') {
  let res;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'X-Requested-With': 'alphabot', 'Content-Type': 'application/json' },
      body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' });
  } catch {
    return { ok: false, status: 0, error: NETWORK_ERROR, ref: null };
  }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: false, status: res.status, error: data && typeof data.error === 'string' ? data.error : GENERIC_ERROR,
      ref: data && typeof data.ref === 'string' ? data.ref : null, data };
  }
  let blob;
  try {
    blob = await res.blob();
  } catch {
    return { ok: false, status: 0, error: 'The download was interrupted. Nothing was saved.', ref: null };
  }
  const named = /filename="([A-Za-z0-9._-]{1,80})"/.exec(res.headers.get('Content-Disposition') || '');
  const name = named ? named[1] : fallbackName;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return { ok: true, status: res.status, name };
}

export const get = (path, options) => api('GET', path, undefined, options);
export const post = (path, body = {}, options) => api('POST', path, body, options);

// Where each `next` value from the sign-in flow leads.
export function pageFor(next) {
  if (next === 'done') return 'app.html';
  if (next === 'change_password') return 'password.html?first=1';
  if (next === 'enrol') return 'enrol.html';
  return 'index.html';
}
