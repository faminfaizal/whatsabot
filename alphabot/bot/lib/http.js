'use strict';
// Admin HTTP app (contracts/admin-api.md; research R8). Security headers and CSP adapted from parking-permit's
// server.js. Unlike parking-permit's wrap(), errors never echo e.message (FR-029): clients get a generic
// message plus a request ref, and stdout gets the ref.

const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const { newRef } = require('./requestRef');

const CSP = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const DEFAULT_ADMIN_DIR = path.join(__dirname, '..', 'admin');
const SAFE_METHODS = new Set(['GET', 'HEAD']);

// For async route handlers: a rejected promise goes to the error handler instead of hanging the request.
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function fail(res, status, error) {
  res.status(status).json({ error, ref: res.locals.ref });
}

// registerRoutes(app) adds the feature routes between the base middleware and the 404/error handlers.
function createApp({ config, log, adminDir = DEFAULT_ADMIN_DIR, ping = null, healthTimeoutMs = 2000 }, registerRoutes = () => {}) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy', false);

  app.use((req, res, next) => {
    res.locals.ref = newRef();
    res.set({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });

  // FR-035: public health check. 200 only when the process is up and the DB answered SELECT 1 within 2 s;
  // otherwise 503. The body is that one key and nothing else: no version, path, host or error text.
  app.get('/healthz', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let timer;
    try {
      if (typeof ping !== 'function') throw new Error('no ping');
      await Promise.race([
        Promise.resolve().then(ping),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), healthTimeoutMs); timer.unref(); }),
      ]);
      return res.status(200).json({ status: 'ok' });
    } catch (err) {
      log.warn(`health check failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return res.status(503).json({ status: 'unhealthy' });
    } finally {
      clearTimeout(timer);
    }
  });

  // FR-016: every write needs the dashboard's header and its exact origin. Checked before the body is read,
  // so a refused request never reaches a route.
  app.use((req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (req.get('x-requested-with') === 'alphabot' && req.get('origin') === config.adminOrigin) return next();
    log.warn(`request refused: missing dashboard header or foreign origin on ${req.method}`, res.locals.ref);
    return fail(res, 403, 'Request refused.');
  });

  app.use('/api', express.json({ limit: '16kb', strict: true }));

  registerRoutes(app);

  app.use('/api', (req, res) => fail(res, 404, 'Not found.'));
  app.use(express.static(adminDir, { index: 'index.html', dotfiles: 'ignore', etag: false, redirect: false }));
  app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

  app.use((err, req, res, next) => {
    const ref = res.locals.ref || newRef();
    res.locals.ref = ref;
    if (err && (err.type === 'entity.parse.failed' || err.type === 'encoding.unsupported' || err.type === 'charset.unsupported')) {
      return fail(res, 400, 'Invalid request.');
    }
    if (err && err.type === 'entity.too.large') return fail(res, 413, 'Invalid request.');
    const route = req.route && req.route.path ? req.route.path : 'unmatched route';
    log.error(`unhandled error (${(err && err.code) || (err && err.name) || 'unknown'}) on ${req.method} ${route}`, ref);
    if (res.headersSent) return res.end();
    return fail(res, 500, 'Something went wrong. Try again.');
  });

  return app;
}

// ---- Auth (T037, T038; contracts/admin-api.md "Sign-in flow"; research R7) ----

const SESSION_COOKIE = 'ab_session';
const PENDING_COOKIE = 'ab_pending';
const PENDING_MAX_AGE_S = 600;   // matches the pending flow's 10 min TTL in sessions.js
const SIGN_IN_FAILED = 'Sign-in failed. Check your details and try again.';
const BAD_PASSWORD = 'Password doesn\'t meet the rules.';
const COULDNT_SAVE = 'Couldn\'t save. Try again.';
const QR_PATH = '/api/auth/enrol/qr.svg';

// Plain HTTP on the LAN, so no Secure flag yet (research R7). Tokens only ever travel in these cookies.
const COOKIE_ATTRS = 'HttpOnly; SameSite=Strict; Path=/';

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}

function setCookie(res, name, value, maxAgeS) {
  const age = maxAgeS === undefined ? '' : `; Max-Age=${maxAgeS}`;
  res.append('Set-Cookie', `${name}=${value}${age}; ${COOKIE_ATTRS}`);
}
const clearCookie = (res, name) => setCookie(res, name, '', 0);

function clientIp(req) {
  const ip = req.socket.remoteAddress || null;
  return ip && ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

// The body must be an object whose named fields are strings (optional ones may be absent). Anything else is a
// malformed request: 400, not audited, and no service is called.
function stringFields(body, required, optional = []) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const out = {};
  for (const k of required) {
    if (typeof body[k] !== 'string') return null;
    out[k] = body[k];
  }
  for (const k of optional) {
    if (body[k] === undefined) continue;
    if (typeof body[k] !== 'string') return null;
    out[k] = body[k];
  }
  return out;
}

// session: the ab_session cookie, revalidated against the admin row on every request (authService.authenticate
// re-reads it, checks status and session_version, and updates lastSeenAt). Sets req.admin.
// pending(step): the ab_pending cookie must belong to a flow at exactly that step. Sets req.pendingToken.
// owner: after session; the role in the freshly read row must be owner.
function authMiddleware({ auth, sessions, log }) {
  const session = wrap(async (req, res, next) => {
    const token = readCookie(req, SESSION_COOKIE);
    let found = null;
    if (token) {
      try {
        found = await auth.authenticate(token);
      } catch (err) {
        log.error(`session check failed (${err.code || err.name})`, res.locals.ref);
        return fail(res, 503, 'Service unavailable. Try again.');
      }
    }
    if (!found) return fail(res, 401, 'Sign in again.');
    req.admin = found.admin;
    return next();
  });

  const pending = step => (req, res, next) => {
    const token = readCookie(req, PENDING_COOKIE);
    if (!token || !sessions.getPending(token, step)) return fail(res, 401, SIGN_IN_FAILED);
    req.pendingToken = token;
    return next();
  };

  const owner = (req, res, next) => {
    if (!req.admin || req.admin.role !== 'owner') return fail(res, 403, 'Not allowed.');
    return next();
  };

  return { session, pending, owner };
}

function registerAuthRoutes(app, { auth, mw }) {
  const invalid = res => fail(res, 400, 'Invalid request.');

  // Maps an authService result to the response. `unavailableText` is the 503 message for this route.
  function reply(res, out, unavailableText) {
    if (out.ok) {
      if (out.sessionToken) {
        setCookie(res, SESSION_COOKIE, out.sessionToken);
        clearCookie(res, PENDING_COOKIE);
      } else if (out.pendingToken) {
        setCookie(res, PENDING_COOKIE, out.pendingToken, PENDING_MAX_AGE_S);
      }
      return res.json({ next: out.next });
    }
    if (out.code === 'invalid_password') return fail(res, 400, BAD_PASSWORD);
    if (out.code === 'unavailable') return fail(res, 503, unavailableText);
    return fail(res, 401, SIGN_IN_FAILED);
  }

  app.post('/api/auth/login', wrap(async (req, res) => {
    const b = stringFields(req.body, ['username', 'password'], ['code']);
    if (!b) return invalid(res);
    const out = await auth.login({ ...b, ip: clientIp(req), ref: res.locals.ref });
    return reply(res, out, SIGN_IN_FAILED);
  }));

  app.post('/api/auth/first-password', mw.pending('change_password'), wrap(async (req, res) => {
    const b = stringFields(req.body, ['newPassword']);
    if (!b) return invalid(res);
    const out = await auth.firstPassword({ pendingToken: req.pendingToken, newPassword: b.newPassword,
      ip: clientIp(req), ref: res.locals.ref });
    return reply(res, out, COULDNT_SAVE);
  }));

  app.get('/api/auth/enrol', mw.pending('enrol'), (req, res) => {
    const out = auth.enrolStart(req.pendingToken);
    if (!out.ok) return fail(res, 401, SIGN_IN_FAILED);
    // FR-004: the only response that ever carries a secret.
    return res.json({ issuer: out.issuer, account: out.account, manualKey: out.manualKey, qr: QR_PATH });
  });

  app.get(QR_PATH, mw.pending('enrol'), wrap(async (req, res) => {
    const out = auth.enrolStart(req.pendingToken);
    if (!out.ok) return fail(res, 401, SIGN_IN_FAILED);
    const svg = await QRCode.toString(out.uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    return res.type('image/svg+xml').send(svg);
  }));

  app.post('/api/auth/enrol', mw.pending('enrol'), wrap(async (req, res) => {
    const b = stringFields(req.body, ['code']);
    if (!b) return invalid(res);
    const out = await auth.enrolConfirm({ pendingToken: req.pendingToken, code: b.code, ip: clientIp(req), ref: res.locals.ref });
    return reply(res, out, COULDNT_SAVE);
  }));

  // The session ends even if the audit write fails; the answer is always 204 (spec Assumptions).
  app.post('/api/auth/logout', mw.session, wrap(async (req, res) => {
    await auth.logout({ token: readCookie(req, SESSION_COOKIE), admin: req.admin, ip: clientIp(req), ref: res.locals.ref });
    clearCookie(res, SESSION_COOKIE);
    return res.status(204).end();
  }));

  app.get('/api/me', mw.session, (req, res) => res.json({ username: req.admin.username, role: req.admin.role }));

  app.post('/api/me/password', mw.session, wrap(async (req, res) => {
    const b = stringFields(req.body, ['currentPassword', 'newPassword']);
    if (!b) return invalid(res);
    const out = await auth.changeOwnPassword({ adminId: req.admin.id, ...b, ip: clientIp(req), ref: res.locals.ref });
    if (out.ok) return res.status(204).end();
    return reply(res, out, COULDNT_SAVE);
  }));
}

// ---- Admins (T057; contracts/admin-api.md "Admins") ----
// Every route needs a session. The owner check is in adminService, so a refused attempt is audited as denied
// (FR-020). Bodies are passed through as strings or undefined; the service validates them after the owner check.

const ADMIN_ERRORS = Object.freeze({
  forbidden: [403, 'Not allowed.'],
  last_owner: [409, 'The last active owner can\'t be disabled or demoted.'],
  taken: [409, 'That username is taken.'],
  not_found: [404, 'Not found.'],
  invalid: [400, 'Invalid request.'],
  invalid_password: [400, BAD_PASSWORD],
  unavailable: [503, COULDNT_SAVE],
});
const ID_RE = /^[1-9][0-9]{0,9}$/;

function registerAdminRoutes(app, { admins, mw, log }) {
  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null);
  const str = v => (typeof v === 'string' ? v : undefined);
  const actor = (req, res) => ({ ...req.admin, ref: res.locals.ref });

  function answer(res, out, okStatus) {
    if (out.ok) return okStatus === 201 ? res.status(201).json({ id: out.id }) : res.status(204).end();
    const [status, text] = ADMIN_ERRORS[out.code] || ADMIN_ERRORS.unavailable;
    return fail(res, status, text);
  }

  app.get('/api/admins', mw.session, wrap(async (req, res) => {
    try {
      return res.json({ admins: await admins.list() });
    } catch (err) {
      log.error(`admin list failed (${err.code || err.name})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));

  app.post('/api/admins', mw.session, wrap(async (req, res) => {
    const b = body(req);
    if (!b) return fail(res, 400, 'Invalid request.');
    const out = await admins.addAdmin(actor(req, res),
      { username: str(b.username), role: str(b.role), oneTimePassword: str(b.oneTimePassword) });
    return answer(res, out, 201);
  }));

  // POST /api/admins/:id/<action>, all answering 204.
  const actions = {
    role: (a, id, b) => admins.changeRole(a, id, { role: str(b.role) }),
    disable: (a, id) => admins.disable(a, id),
    enable: (a, id, b) => admins.enable(a, id, { oneTimePassword: str(b.oneTimePassword) }),
    'reset-2fa': (a, id) => admins.reset2fa(a, id),
    'reset-password': (a, id, b) => admins.resetPassword(a, id, { oneTimePassword: str(b.oneTimePassword) }),
    'revoke-sessions': (a, id) => admins.revokeSessions(a, id),
  };
  for (const [name, run] of Object.entries(actions)) {
    app.post(`/api/admins/:id/${name}`, mw.session, wrap(async (req, res) => {
      const b = body(req);
      if (!b) return fail(res, 400, 'Invalid request.');
      if (!ID_RE.test(req.params.id)) return fail(res, 404, 'Not found.');
      return answer(res, await run(actor(req, res), Number(req.params.id), b), 204);
    }));
  }
}

module.exports = { createApp, wrap, CSP, authMiddleware, registerAuthRoutes, registerAdminRoutes, readCookie };
