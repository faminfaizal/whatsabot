'use strict';
// Sign-in, first password, TOTP enrolment, own password change and owner bootstrap (spec US1; contracts/admin-api.md
// "Sign-in flow"; research R3, R4, R7). Every state change and its audit record share one transaction, and
// sessions or pending flows are issued only after it commits (FR-025). Every sign-in failure returns the same
// result; the reason is recorded only in the audit (FR-008).
// Results: { ok: true, next, sessionToken?, pendingToken? } or { ok: false, code: 'auth_failed' | 'unavailable' |
// 'invalid_password', reason? }.

const passwords = require('./passwords');
const totp = require('./totp');
const { bootstrapSettings } = require('./config');

const AUTH_FAILED = Object.freeze({ ok: false, code: 'auth_failed' });
const UNAVAILABLE = Object.freeze({ ok: false, code: 'unavailable' });

function createAuthService({ store, audit, transaction, sessions, secretBox, log, reader = null, now = Date.now }) {
  const date = () => new Date(now());

  async function bootstrapIfEmpty(env, ref) {
    return transaction(async tx => {
      if (await store.countAdmins(tx) > 0) return { created: false };
      const { username, password } = bootstrapSettings(env);   // ConfigError rolls back and stops startup (FR-002)
      const id = await store.insertAdmin(tx, {
        username, role: 'owner', password_hash: await passwords.hash(password),
        must_change_password: true, otp_expires_at: null, created_by: null,
      }, date());
      await audit.append(tx, { request_id: ref, actor_type: 'system', actor_id: 'system', event: 'owner_bootstrapped',
        target: username, result: 'ok' });
      return { created: true, id };
    });
  }

  async function recordFailure({ admin, reason, ip, ref }) {
    try {
      await transaction(tx => audit.append(tx, {
        request_id: ref, actor_type: 'admin', actor_id: admin ? admin.username : 'unknown', event: 'admin_login_failed',
        client_ip: ip || null, result: 'denied', detail: { reason },
      }));
      return AUTH_FAILED;
    } catch (err) {
      log.error(`sign-in failure could not be audited (${err.code || err.name})`, ref);
      return UNAVAILABLE;
    }
  }

  // Issues the session. `extra(tx)` adds the step's own change and audit record before admin_login.
  async function finishSignIn({ admin, step, ip, ref, extra = async () => {} }) {
    const replaced = sessions.hasSessionFor(admin.id);
    const fresh = await transaction(async tx => {
      if (step !== null && !(await store.consumeTotpStep(tx, admin.id, step))) return null;
      await extra(tx);
      await store.updateAdmin(tx, admin.id, { last_login_at: date() }, date());
      await audit.append(tx, { request_id: ref, actor_type: 'admin', actor_id: admin.username, event: 'admin_login',
        client_ip: ip || null, result: 'ok', detail: { replaced_session: replaced } });
      return store.findById(tx, admin.id);
    });
    if (!fresh) return recordFailure({ admin, reason: 'code_reused', ip, ref });   // lost a race for the same code (FR-007)
    const { token } = sessions.create({ adminId: fresh.id, username: fresh.username, sessionVersion: fresh.session_version });
    return { ok: true, next: 'done', sessionToken: token, replaced };
  }

  async function login({ username, password, code, ip, ref }) {
    try {
      const uname = passwords.normalizeUsername(username);
      const admin = uname ? await store.findByUsername(reader, uname) : null;
      const passOk = admin ? await passwords.verify(password, admin.password_hash) : await passwords.verifyDummy(password);
      if (!admin || !passOk) return recordFailure({ admin, reason: 'credentials', ip, ref });
      if (admin.status !== 'active') return recordFailure({ admin, reason: 'disabled', ip, ref });
      const t = now();
      if (admin.must_change_password && admin.otp_expires_at && admin.otp_expires_at.getTime() <= t) {
        return recordFailure({ admin, reason: 'otp_expired', ip, ref });
      }

      if (!admin.totp_secret_enc) {
        const next = admin.must_change_password ? 'change_password' : 'enrol';
        return { ok: true, next, pendingToken: sessions.createPending({ adminId: admin.id, username: admin.username, step: next }) };
      }

      const secret = secretBox.decrypt(admin.totp_secret_enc, String(admin.id));
      const step = totp.match(secret, code, t, admin.totp_last_step);
      if (step === null) {
        const reused = totp.match(secret, code, t, null) !== null;
        return recordFailure({ admin, reason: reused ? 'code_reused' : 'credentials', ip, ref });
      }

      if (admin.must_change_password) {
        // The code is checked and used up now; the session comes after the new password (contracts: next change_password).
        const consumed = await transaction(tx => store.consumeTotpStep(tx, admin.id, step));
        if (!consumed) return recordFailure({ admin, reason: 'code_reused', ip, ref });
        return { ok: true, next: 'change_password',
          pendingToken: sessions.createPending({ adminId: admin.id, username: admin.username, step: 'change_password', codeVerified: true }) };
      }
      return await finishSignIn({ admin, step, ip, ref });
    } catch (err) {
      log.error(`sign-in failed (${err.code || err.name})`, ref);
      return UNAVAILABLE;
    }
  }

  async function checkNewPassword(admin, newPassword) {
    const reason = passwords.policyError(newPassword, { username: admin.username });
    if (reason) return { ok: false, code: 'invalid_password', reason };
    if (await passwords.verify(newPassword, admin.password_hash)) return { ok: false, code: 'invalid_password', reason: 'same' };
    return null;
  }

  async function firstPassword({ pendingToken, newPassword, ip, ref }) {
    const flow = sessions.getPending(pendingToken, 'change_password');
    if (!flow) return AUTH_FAILED;
    try {
      const admin = await store.findById(reader, flow.adminId);
      if (!admin || admin.status !== 'active' || !admin.must_change_password || (admin.totp_secret_enc && !flow.codeVerified)) {
        sessions.endPending(pendingToken);
        return AUTH_FAILED;
      }
      const invalid = await checkNewPassword(admin, newPassword);
      if (invalid) return invalid;
      const hash = await passwords.hash(newPassword);
      const change = async tx => {
        await store.updateAdmin(tx, admin.id, { password_hash: hash, must_change_password: false, otp_expires_at: null }, date());
        await audit.append(tx, { request_id: ref, actor_type: 'admin', actor_id: admin.username, event: 'password_changed',
          target: admin.username, client_ip: ip || null, result: 'ok', detail: { first_sign_in: true } });
      };
      if (admin.totp_secret_enc) {
        const out = await finishSignIn({ admin, step: null, ip, ref, extra: change });
        sessions.endPending(pendingToken);
        return out;
      }
      await transaction(change);
      sessions.updatePending(pendingToken, { step: 'enrol' });
      return { ok: true, next: 'enrol', pendingToken };
    } catch (err) {
      log.error(`first password change failed (${err.code || err.name})`, ref);
      return UNAVAILABLE;
    }
  }

  function enrolStart(pendingToken) {
    const flow = sessions.getPending(pendingToken, 'enrol');
    if (!flow) return AUTH_FAILED;
    if (!flow.totpSecret) sessions.updatePending(pendingToken, { totpSecret: totp.generateSecret() });
    const { username, totpSecret } = sessions.getPending(pendingToken, 'enrol');
    return {
      ok: true, issuer: totp.ISSUER, account: username,
      manualKey: totp.groupKey(totp.base32Encode(totpSecret)),
      uri: totp.otpauthUri({ account: username, secret: totpSecret }),
    };
  }

  async function enrolConfirm({ pendingToken, code, ip, ref }) {
    const flow = sessions.getPending(pendingToken, 'enrol');
    if (!flow || !flow.totpSecret) return AUTH_FAILED;
    const step = totp.match(flow.totpSecret, code, now(), null);
    if (step === null) return AUTH_FAILED;
    try {
      const admin = await store.findById(reader, flow.adminId);
      if (!admin || admin.status !== 'active' || admin.must_change_password || admin.totp_secret_enc) {
        sessions.endPending(pendingToken);
        return AUTH_FAILED;
      }
      const out = await finishSignIn({ admin, step: null, ip, ref, extra: async tx => {
        await store.updateAdmin(tx, admin.id,
          { totp_secret_enc: secretBox.encrypt(flow.totpSecret, String(admin.id)), totp_last_step: step }, date());
        await audit.append(tx, { request_id: ref, actor_type: 'admin', actor_id: admin.username, event: '2fa_enrolled',
          target: admin.username, client_ip: ip || null, result: 'ok' });
      } });
      sessions.endPending(pendingToken);
      return out;
    } catch (err) {
      log.error(`enrolment failed (${err.code || err.name})`, ref);
      return UNAVAILABLE;
    }
  }

  async function changeOwnPassword({ adminId, currentPassword, newPassword, ip, ref }) {
    try {
      const admin = await store.findById(reader, adminId);
      if (!admin || admin.status !== 'active') return AUTH_FAILED;
      if (!(await passwords.verify(currentPassword, admin.password_hash))) return AUTH_FAILED;
      const invalid = await checkNewPassword(admin, newPassword);
      if (invalid) return invalid;
      const hash = await passwords.hash(newPassword);
      await transaction(async tx => {
        await store.updateAdmin(tx, admin.id, { password_hash: hash }, date());
        await audit.append(tx, { request_id: ref, actor_type: 'admin', actor_id: admin.username, event: 'password_changed',
          target: admin.username, client_ip: ip || null, result: 'ok', detail: { first_sign_in: false } });
      });
      return { ok: true };   // the current session stays; one session per admin means there is no other (FR-009b)
    } catch (err) {
      log.error(`password change failed (${err.code || err.name})`, ref);
      return UNAVAILABLE;
    }
  }

  // Session check for every authenticated request (research R7): the row is re-read, so a disable, a reset or
  // the operator CLI (which bumps session_version) ends the session wherever it was issued.
  async function authenticate(token) {
    const s = sessions.get(token);
    if (!s) return null;
    const admin = await store.findById(reader, s.adminId);
    if (!admin || admin.status !== 'active' || admin.session_version !== s.sessionVersion) {
      sessions.end(token);
      return null;
    }
    sessions.touch(token);
    return { admin, session: s };
  }

  return { bootstrapIfEmpty, login, firstPassword, enrolStart, enrolConfirm, changeOwnPassword, authenticate };
}

module.exports = { createAuthService, AUTH_FAILED, UNAVAILABLE };
