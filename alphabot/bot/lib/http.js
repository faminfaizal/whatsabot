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

  // Feature 004: a value list can hold 500 names of 64 characters; every other body stays within 16 kB.
  app.use('/api/value-lists', express.json({ limit: '64kb', strict: true }));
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
// Amended FR-008 (Min, 2026-12-08): the two sign-in refusals that reveal nothing about the account are named.
const LOCKED_OUT = 'Too many attempts. Wait 15 minutes, then try again.';
const SERVICE_DOWN = 'The service is unavailable. Try again shortly.';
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
// writer(event, targetOf?) (feature 002; contracts/admin-api.md "Auth levels"; FR-042a, research W11): after session;
// owners and admins pass. An auditor is refused 403, and the refusal is recorded first as the route's own event with
// result denied and detail.why not_allowed (in its own transaction). targetOf(req) names the target, or null.
// writerRead: after session, for GETs that only owners and admins may read (FR-045a). Refused reads are not audited.
const WRITER_ROLES = new Set(['owner', 'admin']);
function authMiddleware({ auth, sessions, log, audit = null, transaction = null }) {
  const session = wrap(async (req, res, next) => {
    const token = readCookie(req, SESSION_COOKIE);
    let found = null;
    if (token) {
      try {
        // X-Alphabot-Background: 1 marks a timer-driven refresh: it must not renew the 30 min idle timer (FR-031).
        // The header can only make a session end sooner, so a forged one gains nothing.
        found = await auth.authenticate(token, { touch: req.get('x-alphabot-background') !== '1' });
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

  const isWriter = req => Boolean(req.admin) && WRITER_ROLES.has(req.admin.role);

  const writer = (event, targetOf = () => null) => wrap(async (req, res, next) => {
    if (isWriter(req)) return next();
    if (req.admin && audit && transaction) {
      try {
        await transaction(tx => audit.append(tx, {
          request_id: res.locals.ref, actor_type: 'admin', actor_id: req.admin.username, event,
          target: targetOf(req) || null, result: 'denied', detail: { why: 'not_allowed' },
        }));
      } catch (err) {
        log.error(`refusal not recorded (${err.code || err.name})`, res.locals.ref);
      }
    }
    return fail(res, 403, 'Not allowed.');
  });

  const writerRead = (req, res, next) => (isWriter(req) ? next() : fail(res, 403, 'Not allowed.'));

  return { session, pending, owner, writer, writerRead };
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
    if (out.code === 'locked') return fail(res, 429, LOCKED_OUT);
    if (out.code === 'unavailable') return fail(res, 503, unavailableText);
    return fail(res, 401, SIGN_IN_FAILED);
  }

  app.post('/api/auth/login', wrap(async (req, res) => {
    const b = stringFields(req.body, ['username', 'password'], ['code']);
    if (!b) return invalid(res);
    const out = await auth.login({ ...b, ip: clientIp(req), ref: res.locals.ref });
    return reply(res, out, SERVICE_DOWN);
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

// ---- WhatsApp link (feature 002 T027; contracts/admin-api.md "WhatsApp link") ----
// status: any session. link, unlink: writer (an auditor's attempt is audited as denied). qr.svg: writer-read (an
// auditor is refused, not audited). The QR is never logged (FR-006); every /api response is no-store already.

const SETTINGS_ERRORS = Object.freeze({
  invalid: [400, 'Invalid request.'],
  not_found: [404, 'Not found.'],
  not_group: [409, 'Not a group the bot is in.'],
  not_connected: [409, 'Not connected.'],
  role_unavailable: [400, 'Role not available.'],
  stale: [409, 'That member is not in the current admin group. Refresh the list.'],
  hidden: [409, 'WhatsApp gives no number or ID for this member yet. Ask them to send any message in the group, then refresh.'],
  taken: [409, 'Already an approver.'],
  unavailable: [503, 'Service unavailable.'],
});
const settingsFail = (res, out) => {
  const [status, text] = SETTINGS_ERRORS[out.code] || SETTINGS_ERRORS.unavailable;
  return fail(res, status, text);
};

function registerWaRoutes(app, { wa, settings = null, mw, log }) {
  const WA = () => 'wa';

  app.get('/api/wa/status', mw.session, (req, res) => res.json(wa.status()));

  app.post('/api/wa/link', mw.session, mw.writer('wa_link_started', WA), wrap(async (req, res) => {
    const out = await wa.link(req.admin, res.locals.ref);
    if (out.ok) return res.status(202).json({ status: out.status });
    if (out.code === 'already') return fail(res, 409, 'Already linked.');
    return fail(res, 503, 'Service unavailable.');
  }));

  app.get('/api/wa/qr.svg', mw.session, mw.writerRead, wrap(async (req, res) => {
    let svg = null;
    try {
      svg = await wa.qrSvg();
    } catch (err) {
      log.error(`QR rendering failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Service unavailable.');
    }
    if (!svg) return fail(res, 404, 'Not found.');
    res.set('Cache-Control', 'no-store');
    return res.type('image/svg+xml').send(svg);
  }));

  app.post('/api/wa/unlink', mw.session, mw.writer('wa_unlinked', WA), wrap(async (req, res) => {
    if (!req.body || req.body.confirm !== 'UNLINK') return fail(res, 400, 'Invalid request.');
    const out = await wa.unlink(req.admin, res.locals.ref);
    if (out.ok) return res.json({ status: out.status });
    return fail(res, 503, 'Service unavailable.');
  }));

  // US6 (T052): the groups the linked number is in, and one group's members for the approver picker. Writer-read:
  // auditors are refused, not audited.
  app.get('/api/wa/groups', mw.session, mw.writerRead, wrap(async (req, res) => {
    let groups;
    try {
      groups = await wa.groups();
    } catch (err) {
      log.error(`group list failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Service unavailable.');
    }
    if (!groups) return fail(res, 409, 'Not connected.');
    return res.json({ groups });
  }));

  if (!settings) return;
  app.get('/api/wa/groups/:jid/members', mw.session, mw.writerRead, wrap(async (req, res) => {
    const out = await settings.members(req.params.jid);
    if (!out.ok) return settingsFail(res, out);
    return res.json({ members: out.members });
  }));
}

// ---- Registration settings (feature 002 T052; contracts/admin-api.md "Registration settings") ----
// Read: any signed-in admin (approver numbers masked for auditors, FR-045a). Changes: writer.

function registerSettingsRoutes(app, { settings, mw, log }) {
  const actor = (req, res) => ({ username: req.admin.username, ref: res.locals.ref });
  const setting = req => {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const keys = Object.keys(b).filter(k => ['adminGroupJid', 'defaultRoleId', 'expiryHours', 'teamSendsPerDay'].includes(k));
    if (keys.length !== 1) return null;
    return { adminGroupJid: 'admin_group_jid', defaultRoleId: 'default_role_id', expiryHours: 'registration_expiry_hours', teamSendsPerDay: 'team_sends_per_day' }[keys[0]];
  };

  app.get('/api/settings/registration', mw.session, wrap(async (req, res) => {
    try {
      return res.json(await settings.get(req.admin.role));
    } catch (err) {
      log.error(`settings read failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));

  app.post('/api/settings/registration', mw.session, mw.writer('setting_changed', setting), wrap(async (req, res) => {
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
    if (!b) return fail(res, 400, 'Invalid request.');
    const out = await settings.set(actor(req, res), { adminGroupJid: b.adminGroupJid, defaultRoleId: b.defaultRoleId, expiryHours: b.expiryHours,
      teamSendsPerDay: b.teamSendsPerDay });
    return out.ok ? res.json({ ok: true }) : settingsFail(res, out);
  }));

  app.post('/api/settings/approvers', mw.session, mw.writer('setting_changed', () => 'approvers'), wrap(async (req, res) => {
    const key = req.body && req.body.key;
    if (typeof key !== 'string' || key.length > 64) return fail(res, 400, 'Invalid request.');
    const out = await settings.addApprover(actor(req, res), key);
    return out.ok ? res.status(201).json({ id: out.id }) : settingsFail(res, out);
  }));

  app.delete('/api/settings/approvers/:id', mw.session, mw.writer('setting_changed', () => 'approvers'), wrap(async (req, res) => {
    if (!ID_RE.test(req.params.id)) return fail(res, 404, 'Not found.');
    const out = await settings.removeApprover(actor(req, res), Number(req.params.id));
    return out.ok ? res.json({ ok: true }) : settingsFail(res, out);
  }));
}

// ---- Registrations (feature 002 T038; contracts/admin-api.md "Registrations") ----
// List: writer-read (auditors can't see staff details, FR-045a). Approve and reject: writer, so an auditor's attempt is
// audited as denied. Decisions go through registrationService.decide with via 'dashboard' (first decision wins).

const REG_REF = /^RG-\d{4,9}$/;
const REG_STATUSES = new Set(['pending', 'approved', 'rejected', 'expired']);
const PAGE_SIZE = 200;
const iso = d => (d ? new Date(d).toISOString() : null);

function pageParam(req) {
  if (req.query.page === undefined) return 1;
  const n = typeof req.query.page === 'string' && /^[1-9][0-9]{0,5}$/.test(req.query.page) ? Number(req.query.page) : NaN;
  return Number.isSafeInteger(n) ? n : null;
}

function registerRegistrationRoutes(app, { registrations, store, reader, mw, log }) {
  const target = req => (REG_REF.test(req.params.ref) ? req.params.ref : null);

  function decisionReply(res, out) {
    if (out.ok) return res.json(out.status === 'approved' ? { status: out.status, userId: out.userId } : { status: out.status });
    if (out.code === 'not_found') return fail(res, 404, 'Not found.');
    if (out.code === 'role_refused') return fail(res, 400, 'Role not available.');
    if (out.code === 'already_decided') return res.status(409).json({ error: 'Already decided.', status: out.status || null, ref: res.locals.ref });
    return fail(res, 503, 'Service unavailable.');
  }

  app.get('/api/registrations', mw.session, mw.writerRead, wrap(async (req, res) => {
    const status = req.query.status === undefined ? 'pending' : req.query.status;
    const page = pageParam(req);
    if (typeof status !== 'string' || !REG_STATUSES.has(status) || !page) return fail(res, 400, 'Invalid request.');
    try {
      const { rows, total } = await store.listRegistrations(reader, { status, page, pageSize: PAGE_SIZE });
      const items = [];
      for (const r of rows) {
        items.push({
          ref: r.ref, name: r.name, staffId: r.staffId, department: r.department, reason: r.reason, lang: r.lang,
          number: `+${r.phone}`, status: r.status, createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt),
          decidedAt: iso(r.decidedAt), decidedVia: r.decidedVia, decidedBy: r.decidedBy, role: r.roleName || null,
          notified: r.notifyState || null, rejectReason: r.rejectReason || null,
          duplicateStaffId: r.status === 'pending' ? await store.staffIdInUse(reader, r.staffId, { exceptRegistrationId: r.id }) : false,
        });
      }
      return res.json({ items, page, more: total > page * PAGE_SIZE });
    } catch (err) {
      log.error(`registration list failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));

  app.post('/api/registrations/:ref/approve', mw.session, mw.writer('user_approved', target), wrap(async (req, res) => {
    if (!REG_REF.test(req.params.ref)) return fail(res, 404, 'Not found.');
    const roleId = req.body && req.body.roleId;
    if (!Number.isSafeInteger(roleId) || roleId < 1) return fail(res, 400, 'Invalid request.');
    const out = await registrations.decide(req.params.ref, 'approve', { type: 'admin', id: req.admin.username }, 'dashboard',
      { roleId }, res.locals.ref);
    return decisionReply(res, out);
  }));

  app.post('/api/registrations/:ref/reject', mw.session, mw.writer('user_rejected', target), wrap(async (req, res) => {
    if (!REG_REF.test(req.params.ref)) return fail(res, 404, 'Not found.');
    const reason = req.body ? req.body.reason : undefined;
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 300)) return fail(res, 400, 'Invalid request.');
    const out = await registrations.decide(req.params.ref, 'reject', { type: 'admin', id: req.admin.username }, 'dashboard',
      { reason }, res.locals.ref);
    return decisionReply(res, out);
  }));
}

// ---- Roles (feature 002 T038/T045; contracts/admin-api.md "Roles") ----
// The list: any signed-in admin. Changes: writer, through roleService (FR-036, FR-037 checked in the transaction).

const ROLE_ERRORS = Object.freeze({
  invalid: [400, 'Invalid request.'],
  not_found: [404, 'Not found.'],
  taken: [409, 'Name already used.'],
  default_role: [409, 'The default role can\'t be disabled or deleted.'],
  last_enabled: [409, 'At least one role must stay enabled.'],
  disabled_role: [409, 'Only an enabled role can be the default.'],
  unavailable: [503, 'Service unavailable.'],
});

function registerRoleRoutes(app, { store, reader, roles = null, mw, log }) {
  const target = req => (ID_RE.test(req.params.id || '') ? `R-${req.params.id}` : null);
  const actor = (req, res) => ({ username: req.admin.username, ref: res.locals.ref });
  const answer = (res, out, okStatus = 200) => {
    if (out.ok) return okStatus === 201 ? res.status(201).json({ id: out.id }) : res.json({ ok: true });
    if (out.code === 'in_use') return res.status(409).json({ error: 'Role is in use.', users: out.users, ref: res.locals.ref });
    const [status, text] = ROLE_ERRORS[out.code] || ROLE_ERRORS.unavailable;
    return fail(res, status, text);
  };

  app.get('/api/roles', mw.session, wrap(async (req, res) => {
    try {
      if (roles) return res.json({ items: await roles.list() });
      const [list, settings] = await Promise.all([store.listRoles(reader), store.getRegSettings(reader)]);
      return res.json({ items: list.map(r => ({ id: r.id, name: r.name, description: r.description, enabled: r.enabled,
        groupGrantable: r.groupGrantable, isDefault: r.id === settings.defaultRoleId, userCount: r.userCount || 0 })) });
    } catch (err) {
      log.error(`role list failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));
  if (!roles) return;

  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
  const withId = fn => wrap(async (req, res) => {
    if (!ID_RE.test(req.params.id)) return fail(res, 404, 'Not found.');
    return fn(req, res, Number(req.params.id));
  });

  app.post('/api/roles', mw.session, mw.writer('role_changed'), wrap(async (req, res) => {
    const b = body(req);
    return answer(res, await roles.create(actor(req, res), { name: b.name, description: b.description === undefined ? '' : b.description }), 201);
  }));
  app.post('/api/roles/:id/default', mw.session, mw.writer('role_changed', target), withId(async (req, res, id) =>
    answer(res, await roles.makeDefault(actor(req, res), id))));
  app.post('/api/roles/:id', mw.session, mw.writer('role_changed', target), withId(async (req, res, id) => {
    const b = body(req);
    return answer(res, await roles.update(actor(req, res), id,
      { name: b.name, description: b.description, enabled: b.enabled, groupGrantable: b.groupGrantable }));
  }));
  app.delete('/api/roles/:id', mw.session, mw.writer('role_changed', target), withId(async (req, res, id) =>
    answer(res, await roles.remove(actor(req, res), id))));
}

// ---- Users (feature 002 T045; contracts/admin-api.md "Users") ----
// List: writer-read (auditors can't see staff details, FR-045a). Changes: writer, through userService.

const USER_STATES = new Set(['active', 'suspended', 'revoked']);
const USER_ERRORS = Object.freeze({
  invalid: [400, 'Invalid request.'],
  not_found: [404, 'Not found.'],
  conflict: [409, 'Not possible in the user\'s current state.'],
  role_unavailable: [400, 'Role not available.'],
  unavailable: [503, 'Service unavailable.'],
});

function registerUserRoutes(app, { users, teams = null, mw, log, now = Date.now }) {
  const target = req => (ID_RE.test(req.params.id || '') ? `U-${req.params.id}` : null);
  const actor = (req, res) => ({ username: req.admin.username, ref: res.locals.ref });
  const answer = (res, out) => {
    if (out.ok) return res.json({ ok: true });
    const [status, text] = USER_ERRORS[out.code] || USER_ERRORS.unavailable;
    return fail(res, status, text);
  };
  const withId = fn => wrap(async (req, res) => {
    if (!ID_RE.test(req.params.id)) return fail(res, 404, 'Not found.');
    return fn(req, res, Number(req.params.id));
  });

  app.get('/api/users', mw.session, mw.writerRead, wrap(async (req, res) => {
    const { q, state, roleId, teamId } = req.query;
    const page = pageParam(req);
    if ((q !== undefined && (typeof q !== 'string' || q.length > 80))
      || (state !== undefined && (typeof state !== 'string' || !USER_STATES.has(state)))
      || (roleId !== undefined && (typeof roleId !== 'string' || !ID_RE.test(roleId)))
      || (teamId !== undefined && (typeof teamId !== 'string' || !ID_RE.test(teamId))) || !page) {
      return fail(res, 400, 'Invalid request.');
    }
    try {
      const { rows, total } = await users.search({ q: (q || '').trim(), state: state || null, roleId: roleId ? Number(roleId) : null,
        teamId: teamId ? Number(teamId) : null, page });
      const t = now();
      const teamsOf = teams ? await teams.teamsOfUsers(rows.map(u => u.id)) : new Map();   // FR-006, FR-024a
      return res.json({
        items: rows.map(u => ({
          id: u.id, name: u.name, staffId: u.staffId, department: u.department, number: u.phone ? `+${u.phone}` : null,
          role: u.roleName, roleEnabled: u.roleEnabled !== false, state: u.state, accessExpiresAt: iso(u.accessExpiresAt),
          expired: u.state === 'active' && Boolean(u.accessExpiresAt) && new Date(u.accessExpiresAt).getTime() <= t,
          idle: users.isIdle(u), lastSeenAt: iso(u.lastSeenAt), registeredAt: iso(u.createdAt),
          teams: teamsOf.get(u.id) || [],
        })),
        page,
        more: total > page * PAGE_SIZE,
      });
    } catch (err) {
      log.error(`user list failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));

  for (const [name, event] of [['suspend', 'user_suspended'], ['reactivate', 'user_reactivated'], ['revoke', 'user_revoked']]) {
    app.post(`/api/users/:id/${name}`, mw.session, mw.writer(event, target), withId(async (req, res, id) =>
      answer(res, await users[name](actor(req, res), id))));
  }

  // Feature 003 (FR-005): the user's complete set of teams.
  if (teams) {
    app.put('/api/users/:id/teams', mw.session, mw.writer('user_teams_changed', target), withId(async (req, res, id) => {
      const ids = req.body && req.body.teamIds;
      if (!Array.isArray(ids)) return fail(res, 400, 'Invalid request.');
      const out = await teams.setUserTeams(actor(req, res), id, ids);
      if (!out.ok) return answer(res, out);
      return res.json({ added: out.added, removed: out.removed });
    }));
  }

  app.post('/api/users/:id/role', mw.session, mw.writer('role_changed', target), withId(async (req, res, id) => {
    const roleId = req.body && req.body.roleId;
    if (!Number.isSafeInteger(roleId) || roleId < 1) return fail(res, 400, 'Invalid request.');
    return answer(res, await users.changeRole(actor(req, res), id, roleId));
  }));

  app.post('/api/users/:id/expiry', mw.session, mw.writer('user_expiry_changed', target), withId(async (req, res, id) => {
    const raw = req.body ? req.body.expiresAt : undefined;
    let at = null;
    if (raw !== null) {
      if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[0-9:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(raw)) return fail(res, 400, 'Invalid request.');
      at = new Date(raw);
      if (!Number.isFinite(at.getTime())) return fail(res, 400, 'Invalid request.');
    }
    return answer(res, await users.setExpiry(actor(req, res), id, at));
  }));
}

// ---- Teams (feature 003 T013; contracts/admin-api.md "Teams") ----
// The list: any signed-in admin (names and counts, FR-003). Changes: writer. Members: writer-read (staff details).

const TEAM_ERRORS = Object.freeze({
  invalid: [400, 'Invalid name.'],
  not_found: [404, 'Not found.'],
  taken: [409, 'Name already used.'],
  unavailable: [503, 'Service unavailable.'],
});

function registerTeamRoutes(app, { teams, mw, log }) {
  const target = req => (ID_RE.test(req.params.id || '') ? `T-${req.params.id}` : null);
  const actor = (req, res) => ({ username: req.admin.username, ref: res.locals.ref });
  const answer = (res, out) => {
    const [status, text] = TEAM_ERRORS[out.code] || TEAM_ERRORS.unavailable;
    return fail(res, status, text);
  };
  const withId = fn => wrap(async (req, res) => {
    if (!ID_RE.test(req.params.id)) return fail(res, 404, 'Not found.');
    return fn(req, res, Number(req.params.id));
  });
  const nameOf = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body.name : undefined);

  app.get('/api/teams', mw.session, wrap(async (req, res) => {
    try {
      return res.json({ items: (await teams.list()).map(t => ({ id: t.id, name: t.name, members: t.members })) });
    } catch (err) {
      log.error(`team list failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));

  app.post('/api/teams', mw.session, mw.writer('team_changed'), wrap(async (req, res) => {
    const out = await teams.create(actor(req, res), nameOf(req));
    return out.ok ? res.status(201).json({ id: out.id }) : answer(res, out);
  }));

  app.post('/api/teams/:id', mw.session, mw.writer('team_changed', target), withId(async (req, res, id) => {
    const out = await teams.rename(actor(req, res), id, nameOf(req));
    return out.ok ? res.json({ ok: true }) : answer(res, out);
  }));

  app.delete('/api/teams/:id', mw.session, mw.writer('team_changed', target), withId(async (req, res, id) => {
    const out = await teams.remove(actor(req, res), id);
    return out.ok ? res.json({ membersRemoved: out.membersRemoved }) : answer(res, out);
  }));

  app.get('/api/teams/:id/members', mw.session, mw.writerRead, withId(async (req, res, id) => {
    try {
      const rows = await teams.members(id);
      if (!rows) return fail(res, 404, 'Not found.');
      return res.json({ items: rows.map(m => ({ userId: m.userId, name: m.name, number: m.phone ? `+${m.phone}` : null,
        state: m.state, optedOut: m.optedOut })) });
    } catch (err) {
      log.error(`team members failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));
}

// ---- Team messages (feature 003 T023; contracts/admin-api.md "Team messages") ----
// Preview: writer-read (a read, not audited). Send and cancel: writer, so an auditor's attempt is audited as denied.
// History and one send: any signed-in admin (auditors see the text and counts, never the recipients, FR-020).

const SEND_ERRORS = Object.freeze({
  invalid: [400, 'Invalid request.'],
  too_long: [400, 'Message is empty or longer than 1,000 characters.'],
  no_recipients: [400, 'No one in these teams can receive messages.'],
  not_found: [404, 'Not found.'],
  not_running: [409, 'Not running.'],
  unavailable: [503, 'Service unavailable.'],
});

function registerTeamSendRoutes(app, { sends, mw, log }) {
  const target = req => (ID_RE.test(req.params.id || '') ? `TS-${req.params.id}` : null);
  const actor = (req, res) => ({ username: req.admin.username, ref: res.locals.ref });
  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
  const withId = fn => wrap(async (req, res) => {
    if (!ID_RE.test(req.params.id)) return fail(res, 404, 'Not found.');
    return fn(req, res, Number(req.params.id));
  });
  const refuse = (res, out) => {
    if (out.code === 'too_many') return res.status(409).json({ error: 'Too many recipients.', recipients: out.recipients, max: out.max, ref: res.locals.ref });
    if (out.code === 'daily_limit') return res.status(429).json({ error: 'Daily limit reached.', nextAt: iso(out.nextAt), limit: out.limit, ref: res.locals.ref });
    const [status, text] = SEND_ERRORS[out.code] || SEND_ERRORS.unavailable;
    return fail(res, status, text);
  };
  const view = s => ({ id: s.id, teams: s.teams, sentBy: s.sentBy, createdAt: iso(s.createdAt), endedAt: iso(s.endedAt),
    status: s.status, text: s.text, counts: s.counts });

  app.post('/api/team-sends/preview', mw.session, mw.writerRead, wrap(async (req, res) => {
    const out = await sends.preview(body(req).teamIds, body(req).text);
    if (!out.ok) return refuse(res, out);
    return res.json({ recipients: out.recipients, skipped: out.skipped, estimateSeconds: out.estimateSeconds, limits: out.limits });
  }));

  app.post('/api/team-sends', mw.session, mw.writer('team_message_sent'), wrap(async (req, res) => {
    const out = await sends.confirm(actor(req, res), body(req).teamIds, body(req).text);
    if (!out.ok) return refuse(res, out);
    return res.status(201).json({ id: out.id, recipients: out.recipients, skipped: out.skipped });
  }));

  app.get('/api/team-sends', mw.session, wrap(async (req, res) => {
    const page = pageParam(req);
    if (!page) return fail(res, 400, 'Invalid request.');
    try {
      const { items, total } = await sends.history(page);
      return res.json({ items: items.map(view), page, more: total > page * 50 });
    } catch (err) {
      log.error(`team send history failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));

  app.get('/api/team-sends/:id', mw.session, withId(async (req, res, id) => {
    try {
      const s = await sends.get(id);
      return s ? res.json(view(s)) : fail(res, 404, 'Not found.');
    } catch (err) {
      log.error(`team send read failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));

  app.get('/api/team-sends/:id/recipients', mw.session, mw.writerRead, withId(async (req, res, id) => {
    try {
      const rows = await sends.recipients(id);
      if (!rows) return fail(res, 404, 'Not found.');
      return res.json({ items: rows.map(r => ({ userId: r.userId, name: r.name, number: r.phone ? `+${r.phone}` : null,
        teamNames: r.teamNames ? r.teamNames.split(', ') : [], status: r.status, reason: r.reason })) });
    } catch (err) {
      log.error(`team send recipients failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  }));

  app.post('/api/team-sends/:id/cancel', mw.session, mw.writer('team_message_cancelled', target), withId(async (req, res, id) => {
    const out = await sends.cancel(actor(req, res), id);
    if (!out.ok) return refuse(res, out);
    return res.json({ status: out.status, sent: out.sent, skipped: out.skipped });
  }));
}

// ---- Commands, upstreams, value lists, role access and limits (feature 004 T040, T046, T053; contracts/admin-api.md) ----
// Reads: any signed-in admin (auditors get grant counts, not which roles). Changes and test runs: writer, so an auditor's
// attempt is audited as denied. Value-list items and reading an upstream's description are writer-only.

const CATALOG_ERRORS = Object.freeze({
  invalid: [400, 'Invalid request.'],
  blocked_path: [400, 'That path is not allowed.'],
  forbidden_port: [400, 'That port is not allowed.'],
  iface_off: [409, 'Interface commands are switched off.'],
  taken: [409, 'Name already used.'],
  not_found: [404, 'Not found.'],
  in_use: [409, 'In use.'],
  upstream_off: [409, 'The upstream is switched off.'],
  unavailable: [503, 'Service unavailable.'],
});

function registerCommandRoutes(app, { catalog, gateway = null, mw, log }) {
  const actor = (req, res) => ({ username: req.admin.username, ref: res.locals.ref });
  const targetOf = prefix => req => (ID_RE.test(req.params.id || '') ? `${prefix}-${req.params.id}` : null);
  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
  const isWriter = req => req.admin.role === 'owner' || req.admin.role === 'admin';
  const failed = (res, out) => {
    const [status, message] = CATALOG_ERRORS[out.code] || CATALOG_ERRORS.unavailable;
    return fail(res, status, message);
  };
  const answer = (res, out, okStatus = 200) => {
    if (!out.ok) return failed(res, out);
    if (okStatus === 201) return res.status(201).json({ id: out.id });
    const { ok, ...rest } = out;
    return res.json(Object.keys(rest).length ? rest : { ok: true });
  };
  const withId = fn => wrap(async (req, res) => {
    if (!ID_RE.test(req.params.id)) return fail(res, 404, 'Not found.');
    return fn(req, res, Number(req.params.id));
  });
  const reading = (what, fn) => wrap(async (req, res) => {
    try {
      return await fn(req, res);
    } catch (err) {
      log.error(`${what} failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  });
  const readId = (what, fn) => reading(what, async (req, res) => {
    if (!ID_RE.test(req.params.id)) return fail(res, 404, 'Not found.');
    return fn(req, res, Number(req.params.id));
  });

  app.get('/api/commands', mw.session, reading('command list', async (req, res) =>
    res.json({ items: await catalog.listCommands({ writer: isWriter(req) }) })));
  app.get('/api/commands/:id', mw.session, readId('command read', async (req, res, id) => {
    const command = await catalog.getCommand(id);
    return command ? res.json(command) : fail(res, 404, 'Not found.');
  }));
  app.post('/api/commands', mw.session, mw.writer('command_changed'), wrap(async (req, res) =>
    answer(res, await catalog.createCommand(actor(req, res), body(req)), 201)));
  app.post('/api/commands/:id', mw.session, mw.writer('command_changed', targetOf('C')), withId(async (req, res, id) =>
    answer(res, await catalog.updateCommand(actor(req, res), id, body(req)))));
  app.post('/api/commands/:id/enabled', mw.session, mw.writer('command_changed', targetOf('C')), withId(async (req, res, id) =>
    answer(res, await catalog.setEnabled(actor(req, res), id, body(req).enabled))));
  app.delete('/api/commands/:id', mw.session, mw.writer('command_changed', targetOf('C')), withId(async (req, res, id) =>
    answer(res, await catalog.deleteCommand(actor(req, res), id))));

  // The test run (US5): what WhatsApp would show, or the reason it failed with a Q- ref. Never the upstream's text.
  app.post('/api/commands/:id/test', mw.session, mw.writer('command_test_run', targetOf('C')), withId(async (req, res, id) => {
    if (!gateway) return fail(res, 503, 'Service unavailable.');
    const out = await gateway.testRun(actor(req, res), id, body(req).values);
    if (out.ok) return res.json({ ok: true, text: out.text, attachment: out.attachment, bytes: out.bytes, ms: out.ms, ref: out.ref });
    if (out.code === 'failed') return res.json({ ok: false, why: out.why, ref: out.ref });
    return failed(res, out);
  }));

  app.get('/api/upstreams', mw.session, reading('upstream list', async (req, res) => res.json({ items: await catalog.listUpstreams() })));
  app.post('/api/upstreams', mw.session, mw.writer('upstream_changed'), wrap(async (req, res) =>
    answer(res, await catalog.createUpstream(actor(req, res), body(req)), 201)));
  app.post('/api/upstreams/:id', mw.session, mw.writer('upstream_changed', targetOf('UP')), withId(async (req, res, id) =>
    answer(res, await catalog.updateUpstream(actor(req, res), id, body(req)))));
  app.delete('/api/upstreams/:id', mw.session, mw.writer('upstream_changed', targetOf('UP')), withId(async (req, res, id) =>
    answer(res, await catalog.deleteUpstream(actor(req, res), id))));
  app.post('/api/upstreams/:id/spec', mw.session, mw.writer('upstream_spec_read', targetOf('UP')), withId(async (req, res, id) => {
    const out = await catalog.readSpec(actor(req, res), id);
    if (out.ok) return res.json({ endpoints: out.endpoints, hidden: out.hidden });
    if (out.code === 'not_found') return failed(res, out);
    return fail(res, 502, 'Could not read the API description.');
  }));

  app.get('/api/value-lists', mw.session, reading('value lists', async (req, res) => res.json({ items: await catalog.listValueLists() })));
  app.get('/api/value-lists/:id', mw.session, mw.writerRead, readId('value list', async (req, res, id) => {
    const items = await catalog.valueListItems(id);
    return items ? res.json({ items }) : fail(res, 404, 'Not found.');
  }));
  app.post('/api/value-lists', mw.session, mw.writer('command_changed'), wrap(async (req, res) =>
    answer(res, await catalog.createList(actor(req, res), body(req)), 201)));
  app.post('/api/value-lists/:id', mw.session, mw.writer('command_changed', targetOf('VL')), withId(async (req, res, id) =>
    answer(res, await catalog.updateList(actor(req, res), id, body(req)))));
  app.delete('/api/value-lists/:id', mw.session, mw.writer('command_changed', targetOf('VL')), withId(async (req, res, id) =>
    answer(res, await catalog.deleteList(actor(req, res), id))));

  // Role access: which commands each role may run, and its limit overrides.
  app.get('/api/roles/access', mw.session, reading('role access', async (req, res) => {
    const limits = await catalog.roleLimits();
    const items = await Promise.all(limits.map(async l => {
      const ids = (await catalog.roleCommands(l.roleId)) || [];
      return { roleId: l.roleId, ratePerMin: l.ratePerMin, ratePerDay: l.ratePerDay, commandCount: ids.length,
        ...(isWriter(req) ? { commandIds: ids } : {}) };
    }));
    return res.json({ items });
  }));
  app.get('/api/roles/:id/commands', mw.session, readId('role commands', async (req, res, id) => {
    const ids = await catalog.roleCommands(id);
    if (!ids) return fail(res, 404, 'Not found.');
    return res.json(isWriter(req) ? { commandIds: ids } : { commandCount: ids.length });
  }));
  app.put('/api/roles/:id/commands', mw.session, mw.writer('role_changed', targetOf('R')), withId(async (req, res, id) =>
    answer(res, await catalog.setRoleCommands(actor(req, res), id, body(req).commandIds))));
  app.post('/api/roles/:id/grant-upstream', mw.session, mw.writer('role_changed', targetOf('R')), withId(async (req, res, id) =>
    answer(res, await catalog.grantUpstream(actor(req, res), id, body(req).upstreamId, body(req).grant))));
  app.post('/api/roles/:id/limits', mw.session, mw.writer('role_changed', targetOf('R')), withId(async (req, res, id) =>
    answer(res, await catalog.setRoleLimits(actor(req, res), id, body(req)))));

  app.get('/api/settings/limits', mw.session, reading('limits', async (req, res) => res.json(await catalog.limits())));
  app.post('/api/settings/limits', mw.session, mw.writer('setting_changed', () => 'rate_limits'), wrap(async (req, res) =>
    answer(res, await catalog.setLimits(actor(req, res), body(req)))));
}

// ---- Feature 005: Activity, Audit, Overview and retention (specs/005-monitoring-retention/contracts/admin-api.md) ----

const TOO_BROAD = 'This search is too broad. Add a filter or a shorter period.';
const RECORD_ID_RE = /^[1-9][0-9]{0,18}$/;
const MYT_MS = 8 * 60 * 60_000;
const pad2 = n => String(n).padStart(2, '0');

// A response writer with backpressure that fails when the client has gone, so a cut-off download stops the export.
function responseWriter(res) {
  return chunk => new Promise((resolve, reject) => {
    if (res.destroyed) return reject(new Error('closed'));
    if (res.write(chunk, 'utf8')) return resolve();
    const done = err => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      return err ? reject(err) : resolve();
    };
    const onDrain = () => done();
    const onClose = () => done(new Error('closed'));
    res.once('drain', onDrain);
    res.once('close', onClose);
    return undefined;
  });
}

// monitor: lib/monitor/index.js createMonitor(). Every route needs a signed-in admin (owner, admin or auditor); the two
// retention writes are for owners and admins.
function registerMonitorRoutes(app, { monitor, mw, log, now = Date.now }) {
  const { parseFilters } = require('./monitor/filters');
  const actor = (req, res) => ({ username: req.admin.username, ref: res.locals.ref });
  const body = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
  const guarded = (what, fn) => wrap(async (req, res) => {
    try {
      return await fn(req, res);
    } catch (err) {
      if (err && err.code === 'too_broad') return fail(res, 422, TOO_BROAD);
      log.error(`${what} failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t load. Try again.');
    }
  });
  const filtersOf = (source, allow, res) => {
    const out = parseFilters(source, { allow });
    if (!out.ok) { fail(res, 400, 'Invalid request.'); return null; }
    return out.filters;
  };

  app.get('/api/activity', mw.session, guarded('activity', async (req, res) => {
    const filters = filtersOf(req.query, ['user', 'command', 'result', 'ref'], res);
    if (!filters) return undefined;
    return res.json(await monitor.audits.activity(filters));
  }));

  app.get('/api/audit/events', mw.session, (req, res) => res.json({ items: monitor.audits.events() }));

  app.get('/api/audit', mw.session, guarded('audit search', async (req, res) => {
    const filters = filtersOf(req.query, ['from', 'to', 'actor', 'event', 'result', 'target', 'ref', 'before'], res);
    if (!filters) return undefined;
    return res.json(await monitor.audits.search(filters));
  }));

  app.post('/api/audit/export', mw.session, wrap(async (req, res) => {
    const filters = filtersOf(body(req), ['from', 'to', 'actor', 'event', 'result', 'target', 'ref'], res);
    if (!filters) return undefined;
    const out = await monitor.exporter.prepare(actor(req, res), filters, res.locals.ref);
    if (!out.ok) return fail(res, out.status, out.error);
    const t = new Date(now() + MYT_MS);   // Malaysia time of the export, in the file name
    const stamp = `${t.getUTCFullYear()}${pad2(t.getUTCMonth() + 1)}${pad2(t.getUTCDate())}-${pad2(t.getUTCHours())}${pad2(t.getUTCMinutes())}`;
    res.status(200);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="alphabot-audit-${stamp}.csv"` });
    try {
      await out.stream(responseWriter(res));
      return res.end();
    } catch {
      // After the first byte: end the connection abnormally, so the browser's download fails and saves nothing.
      return res.destroy();
    }
  }));

  app.post('/api/audit/verify', mw.session, wrap(async (req, res) => {
    const out = monitor.audits.startVerify(req.admin, res.locals.ref);
    if (!out.ok) return fail(res, 409, 'A check is already running.');
    return res.status(202).json({ state: 'running', startedAt: out.startedAt });
  }));
  app.get('/api/audit/verify', mw.session, (req, res) => res.json(monitor.audits.verifyStatus()));

  app.get('/api/audit/retention', mw.session, guarded('retention read', async (req, res) => res.json(await monitor.retention.view())));

  app.get('/api/audit/:id', mw.session, guarded('audit record', async (req, res) => {
    if (!RECORD_ID_RE.test(req.params.id)) return fail(res, 404, 'Not found.');
    const record = await monitor.audits.record(req.params.id);
    return record ? res.json(record) : fail(res, 404, 'Not found.');
  }));

  app.get('/api/overview', mw.session, guarded('overview', async (req, res) => res.json(await monitor.overview.get())));

  app.post('/api/settings/retention/preview', mw.session, mw.writerRead, guarded('retention preview', async (req, res) => {
    const out = await monitor.retention.preview(body(req).days);
    if (!out.ok) return fail(res, 400, 'Enter a whole number of days from 90 to 3650.');
    return res.json({ days: out.days, wouldRemove: out.wouldRemove, nextPurgeAt: out.nextPurgeAt });
  }));

  app.post('/api/settings/retention', mw.session, mw.writer('setting_changed', () => 'audit_retention_days'), wrap(async (req, res) => {
    let out;
    try {
      out = await monitor.retention.set(actor(req, res), body(req).days, body(req).confirm);
    } catch (err) {
      if (err && err.code === 'too_broad') return fail(res, 422, TOO_BROAD);
      log.error(`retention change failed (${(err && (err.code || err.name)) || 'unknown'})`, res.locals.ref);
      return fail(res, 503, 'Couldn\'t save. Try again.');
    }
    if (out.ok) return res.json({ ok: true });
    if (out.why === 'confirm') {
      return res.status(409).json({ error: 'This removes records. Confirm to save.', ref: res.locals.ref,
        wouldRemove: out.wouldRemove, nextPurgeAt: out.nextPurgeAt });
    }
    return fail(res, 400, 'Enter a whole number of days from 90 to 3650.');
  }));
}

module.exports = { createApp, wrap, CSP, authMiddleware, registerAuthRoutes, registerAdminRoutes, registerWaRoutes,
  registerRegistrationRoutes, registerRoleRoutes, registerUserRoutes, registerSettingsRoutes, registerTeamRoutes,
  registerTeamSendRoutes, registerCommandRoutes, registerMonitorRoutes, readCookie };
