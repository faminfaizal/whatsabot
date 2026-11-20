'use strict';
// Admin sessions and pending sign-in flows, in memory only (constitution IV; research R7, R11; data-model.md
// "Session", "Pending flow"). Keys are SHA-256 hashes of the tokens; the tokens themselves are never stored.
// A restart empties both stores, so every admin signs in again (fails closed).

const crypto = require('node:crypto');
const { BoundedMap } = require('./boundedMap');

const MIN = 60_000;
const hashToken = token => crypto.createHash('sha256').update(token, 'utf8').digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const validToken = t => typeof t === 'string' && t.length >= 20 && t.length <= 128;

function createSessionStore({ now = Date.now, maxSessions = 1000, idleMs = 30 * MIN, absoluteMs = 8 * 60 * MIN,
  maxPending = 200, pendingTtlMs = 10 * MIN, sweepMs = 60_000 } = {}) {
  // adminId -> session key; one session per admin (FR-013a). Kept in step with `sessions` by onEvict,
  // so it can never hold more entries than the session map.
  const byAdmin = new Map();
  const sessions = new BoundedMap({
    max: maxSessions, ttlMs: absoluteMs, now, sweepMs,
    onEvict: (key, value) => { if (byAdmin.get(value.adminId) === key) byAdmin.delete(value.adminId); },
  });
  const pending = new BoundedMap({ max: maxPending, ttlMs: pendingTtlMs, now, sweepMs });

  function create({ adminId, username, sessionVersion }) {
    const old = byAdmin.get(adminId);
    const replaced = old !== undefined && sessions.has(old);
    if (old !== undefined) sessions.delete(old);
    const token = newToken();
    const key = hashToken(token);
    const t = now();
    sessions.set(key, { adminId, username, sessionVersion, createdAt: t, lastSeenAt: t });
    byAdmin.set(adminId, key);
    return { token, replaced };
  }

  function lookup(token) {
    if (!validToken(token)) return null;
    const key = hashToken(token);
    const s = sessions.get(key);   // absolute expiry is the map's TTL
    if (!s) return null;
    if (now() - s.lastSeenAt > idleMs) { sessions.delete(key); return null; }
    return { key, s };
  }

  function get(token) {
    const found = lookup(token);
    return found ? { ...found.s } : null;
  }

  function touch(token) {
    const found = lookup(token);
    if (found) found.s.lastSeenAt = now();
  }

  function end(token) {
    if (validToken(token)) sessions.delete(hashToken(token));
  }

  function endForAdmin(adminId) {
    const key = byAdmin.get(adminId);
    if (key !== undefined) sessions.delete(key);
  }

  function hasSessionFor(adminId) {
    const key = byAdmin.get(adminId);
    return key !== undefined && sessions.has(key);
  }

  function createPending({ adminId, username, step, codeVerified = false }) {
    const token = newToken();
    pending.set(hashToken(token), { adminId, username, step, codeVerified, totpSecret: null, createdAt: now() });
    return token;
  }

  function getPending(token, step) {
    if (!validToken(token)) return null;
    const flow = pending.get(hashToken(token));
    return flow && flow.step === step ? flow : null;
  }

  // Keeps the flow's original expiry: moving to the next step doesn't extend the 10 minutes.
  function updatePending(token, changes) {
    if (!validToken(token)) return;
    const flow = pending.get(hashToken(token));
    if (flow) Object.assign(flow, changes);
  }

  function endPending(token) {
    if (validToken(token)) pending.delete(hashToken(token));
  }

  function sweep() {
    sessions.sweep();
    pending.sweep();
    const t = now();
    for (const [key, s] of sessions.entries()) if (t - s.lastSeenAt > idleMs) sessions.delete(key);
  }

  return {
    create, get, touch, end, endForAdmin, hasSessionFor,
    createPending, getPending, updatePending, endPending,
    sweep,
    sizes: () => ({ sessions: sessions.size, index: byAdmin.size, pending: pending.size }),
    start() { sessions.start(); pending.start(); },
    stop() { sessions.stop(); pending.stop(); },
    _dump: () => ({
      sessionKeys: [...sessions.entries()].map(([k]) => k),
      pendingKeys: [...pending.entries()].map(([k]) => k),
      sessions: [...sessions.entries()].map(([, v]) => v),
    }),
  };
}

module.exports = { createSessionStore, hashToken };
