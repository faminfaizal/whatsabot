'use strict';
// The owner's admin management (spec US3; FR-018 to FR-021; contracts/admin-api.md "Admins").
// Every action is one transaction covering the change and its audit record (FR-025). Ending sessions bumps
// session_version in that transaction (so the per-request recheck refuses old sessions, R7) and drops the
// in-memory session only after commit. The owner check runs here, on every request, not only in the UI (FR-020);
// a refused attempt is audited as denied. The last-owner rule locks the active owners' rows (lockActiveOwners),
// so two owners demoting each other at once can't both succeed.
//
// Results: { ok: true, id? } or { ok: false, code: 'forbidden' | 'last_owner' | 'not_found' | 'taken' | 'invalid' |
// 'invalid_password' | 'unavailable' }.

const passwords = require('./passwords');

const ROLES = Object.freeze(['owner', 'admin', 'auditor']);
const OTP_TTL_MS = 72 * 60 * 60 * 1000;   // a one-time password expires after 72 h (FR-009)

const fail = code => ({ ok: false, code });
const OK = Object.freeze({ ok: true });

function createAdminService({ store, audit, transaction, reader, sessions, log, now = Date.now }) {
  const date = () => new Date(now());

  const record = (tx, actor, event, target, result, detail) => audit.append(tx, {
    request_id: actor.ref, actor_type: 'admin', actor_id: actor.username, event, target, result, detail,
  });

  // Runs an action and turns thrown errors into 'unavailable'. `afterCommit` runs only when the action committed.
  async function guarded(ref, label, fn) {
    const after = [];
    try {
      const out = await fn(cb => after.push(cb));
      for (const cb of after) cb();
      return out;
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') return fail('taken');
      log.error(`${label} failed (${err.code || err.name})`, ref);
      return fail('unavailable');
    }
  }

  // Non-owners are refused and audited. The target's username is recorded when it exists; 403 either way, so
  // nothing about the target is revealed.
  async function refuse(actor, event, targetId) {
    return guarded(actor.ref, event, () => transaction(async tx => {
      const t = targetId === null ? null : await store.findById(tx, targetId);
      await record(tx, actor, event, t ? t.username : null, 'denied');
      return fail('forbidden');
    }));
  }

  const isOwner = actor => actor && actor.role === 'owner' && actor.status === 'active';
  const validId = id => Number.isSafeInteger(id) && id > 0;
  const otpFields = async (oneTimePassword) => ({
    password_hash: await passwords.hash(oneTimePassword), must_change_password: true,
    otp_expires_at: new Date(now() + OTP_TTL_MS),
  });

  // actor: { id, username, role, status, ref } (the row the session check just read, plus the request ref).
  async function addAdmin(actor, { username, role, oneTimePassword }) {
    const uname = passwords.normalizeUsername(username);
    if (!isOwner(actor)) {
      return guarded(actor.ref, 'admin_added', () => transaction(async tx => {
        await record(tx, actor, 'admin_added', uname, 'denied');
        return fail('forbidden');
      }));
    }
    if (!uname || !ROLES.includes(role)) return fail('invalid');
    if (passwords.policyError(oneTimePassword, { username: uname })) return fail('invalid_password');
    const fields = await otpFields(oneTimePassword);
    return guarded(actor.ref, 'admin_added', () => transaction(async tx => {
      const id = await store.insertAdmin(tx, { username: uname, role, ...fields, created_by: actor.username }, date());
      await record(tx, actor, 'admin_added', uname, 'ok', { role });
      return { ok: true, id };
    }));
  }

  // Shared shape of every action on an existing admin: owner check, id check, one transaction that loads the
  // target, then `change(tx, target, owners, afterCommit)` returns the result.
  async function onTarget(actor, event, id, { lockOwners = false } = {}, change) {
    if (!validId(id)) return fail('not_found');
    if (!isOwner(actor)) return refuse(actor, event, id);
    return guarded(actor.ref, event, afterCommit => transaction(async tx => {
      const owners = lockOwners ? await store.lockActiveOwners(tx) : null;
      const target = await store.findById(tx, id);
      if (!target) return fail('not_found');
      return change(tx, target, owners, afterCommit);
    }));
  }

  const isLastOwner = (target, owners) => target.role === 'owner' && target.status === 'active'
    && owners.includes(target.id) && owners.length <= 1;

  async function endSessions(tx, target, afterCommit) {
    await store.bumpSessionVersion(tx, target.id, date());
    afterCommit(() => sessions.endForAdmin(target.id));
  }

  function changeRole(actor, id, { role }) {
    if (isOwner(actor) && validId(id) && !ROLES.includes(role)) return fail('invalid');
    return onTarget(actor, 'admin_role_changed', id, { lockOwners: true }, async (tx, target, owners) => {
      if (role !== 'owner' && isLastOwner(target, owners)) {
        await record(tx, actor, 'admin_role_changed', target.username, 'denied', { from: target.role, to: role });
        return fail('last_owner');
      }
      await store.updateAdmin(tx, target.id, { role }, date());
      await record(tx, actor, 'admin_role_changed', target.username, 'ok', { from: target.role, to: role });
      return OK;   // the session check re-reads the row, so the new role applies on the target's next request
    });
  }

  function disable(actor, id) {
    return onTarget(actor, 'admin_disabled', id, { lockOwners: true }, async (tx, target, owners, afterCommit) => {
      if (isLastOwner(target, owners)) {
        await record(tx, actor, 'admin_disabled', target.username, 'denied');
        return fail('last_owner');
      }
      await store.updateAdmin(tx, target.id, { status: 'disabled' }, date());
      await endSessions(tx, target, afterCommit);
      await record(tx, actor, 'admin_disabled', target.username, 'ok');
      return OK;
    });
  }

  // Re-enabling sets a new one-time password and clears the authenticator: the admin chooses a password and
  // enrols again (FR-018).
  async function enable(actor, id, { oneTimePassword }) {
    return onTarget(actor, 'admin_enabled', id, {}, async (tx, target, _owners, afterCommit) => {
      if (target.status !== 'disabled') return fail('invalid');
      if (passwords.policyError(oneTimePassword, { username: target.username })) return fail('invalid_password');
      await store.updateAdmin(tx, target.id, { status: 'active', ...(await otpFields(oneTimePassword)),
        totp_secret_enc: null, totp_last_step: null }, date());
      await endSessions(tx, target, afterCommit);
      await record(tx, actor, 'admin_enabled', target.username, 'ok');
      return OK;
    });
  }

  function reset2fa(actor, id) {
    return onTarget(actor, '2fa_reset', id, {}, async (tx, target, _owners, afterCommit) => {
      await store.updateAdmin(tx, target.id, { totp_secret_enc: null, totp_last_step: null }, date());
      await endSessions(tx, target, afterCommit);
      await record(tx, actor, '2fa_reset', target.username, 'ok', { via: 'dashboard' });
      return OK;
    });
  }

  // A forgotten password: a new one-time password; the authenticator stays enrolled (FR-018).
  function resetPassword(actor, id, { oneTimePassword }) {
    return onTarget(actor, 'password_reset', id, {}, async (tx, target, _owners, afterCommit) => {
      if (passwords.policyError(oneTimePassword, { username: target.username })) return fail('invalid_password');
      await store.updateAdmin(tx, target.id, await otpFields(oneTimePassword), date());
      await endSessions(tx, target, afterCommit);
      await record(tx, actor, 'password_reset', target.username, 'ok', { via: 'dashboard' });
      return OK;
    });
  }

  function revokeSessions(actor, id) {
    return onTarget(actor, 'admin_session_revoked', id, {}, async (tx, target, _owners, afterCommit) => {
      await endSessions(tx, target, afterCommit);
      await record(tx, actor, 'admin_session_revoked', target.username, 'ok');
      return OK;
    });
  }

  // The admin list for any signed-in role (FR-021): no hash, secret or token.
  async function list() {
    const t = now();
    const rows = await store.listAdmins(reader);
    return rows.map(a => ({
      id: a.id,
      username: a.username,
      role: a.role,
      status: a.status,
      enrolled: a.totp_secret_enc !== null,
      oneTimePassword: !a.must_change_password ? 'none'
        : (a.otp_expires_at && a.otp_expires_at.getTime() <= t ? 'expired' : 'pending'),
      lastLoginAt: a.last_login_at ? a.last_login_at.toISOString() : null,
      createdAt: a.created_at.toISOString(),
    }));
  }

  return { addAdmin, changeRole, disable, enable, reset2fa, resetPassword, revokeSessions, list, ROLES };
}

module.exports = { createAdminService, ROLES, OTP_TTL_MS };
