'use strict';
// Users after approval (feature 002 US4; FR-009, FR-031 to FR-035; research W10, W18). Every admin change commits with
// its audit record (target U-<id>). A change the user's current state doesn't allow writes a denied record of the
// same event and returns 'conflict'.
//
//   suspend / reactivate / revoke (actor, id)   active → suspended → active; active or suspended → revoked
//   changeRole(actor, id, roleId)                 enabled roles only; role_changed (change user_role)
//   setExpiry(actor, id, Date | null)             user_expiry_changed (from/to ISO, or 'none')
//   setLang(user, lang, ref)                      user_lang_changed, only when it changes (data-model.md users.lang)
//   touch(userId) / saveLid(user, lid)            last seen (batched, flushed every 60 s and on stop) and FR-009
//
// actor: { username, ref }. Results: { ok: true } or { ok: false, code: 'not_found' | 'conflict' | 'role_unavailable'
// | 'invalid' | 'unavailable' }.

const { BoundedMap } = require('./boundedMap');
const { hasAccess } = require('./userAccess');

const FLUSH_MS = 60_000;
const LAST_SEEN_CAP = 10_000;
const PENDING_TTL_MS = 10 * 60_000;
const IDLE_MS = 90 * 24 * 60 * 60_000;
const fail = code => ({ ok: false, code });
const errCode = err => (err && (err.code || err.name)) || 'unknown';

class StateRefusal extends Error {}

const TRANSITIONS = Object.freeze({
  suspend: { event: 'user_suspended', from: ['active'], to: 'suspended' },
  reactivate: { event: 'user_reactivated', from: ['suspended'], to: 'active' },
  revoke: { event: 'user_revoked', from: ['active', 'suspended'], to: 'revoked' },
});

function createUserService({ store, audit, transaction, reader, now = Date.now, log,
                             setTimer = setTimeout, clearTimer = clearTimeout }) {
  const date = () => new Date(now());
  const record = (tx, actor, event, id, result, detail = null) => audit.append(tx, { request_id: actor.ref,
    actor_type: 'admin', actor_id: actor.username, event, target: `U-${id}`, result, detail });

  async function run(actor, event, id, fn) {
    try {
      return await transaction(tx => fn(tx));
    } catch (err) {
      if (err instanceof StateRefusal) {
        try {
          await transaction(tx => record(tx, actor, event, id, 'denied'));
        } catch (e) {
          log.error(`refused user change not recorded (${errCode(e)})`, actor.ref);
          return fail('unavailable');
        }
        return fail('conflict');
      }
      log.error(`user change failed (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
  }

  function transition(name) {
    const t = TRANSITIONS[name];
    return (actor, id) => run(actor, t.event, id, async tx => {
      const user = await store.getUserById(tx, id, { forUpdate: true });
      if (!user || user.purgedAt) return fail('not_found');
      if (!t.from.includes(user.state)) throw new StateRefusal();
      await store.setUserState(tx, id, t.to, date());
      await record(tx, actor, t.event, id, 'ok');
      return { ok: true };
    });
  }

  async function changeRole(actor, id, roleId) {
    return run(actor, 'role_changed', id, async tx => {
      const user = await store.getUserById(tx, id, { forUpdate: true });
      if (!user || user.purgedAt) return fail('not_found');
      const role = await store.getRole(tx, roleId);
      if (!role || !role.enabled) return fail('role_unavailable');
      if (role.id === user.roleId) return { ok: true };
      await store.setUserRole(tx, id, role.id, date());
      await record(tx, actor, 'role_changed', id, 'ok', { change: 'user_role', from: user.roleName, to: role.name });
      return { ok: true };
    });
  }

  const isoOrNone = d => (d ? new Date(d).toISOString() : 'none');

  async function setExpiry(actor, id, expiresAt) {
    if (expiresAt !== null && !(expiresAt instanceof Date && Number.isFinite(expiresAt.getTime()))) return fail('invalid');
    return run(actor, 'user_expiry_changed', id, async tx => {
      const user = await store.getUserById(tx, id, { forUpdate: true });
      if (!user || user.purgedAt) return fail('not_found');
      if (isoOrNone(user.accessExpiresAt) === isoOrNone(expiresAt)) return { ok: true };
      await store.setUserExpiry(tx, id, expiresAt, date());
      await record(tx, actor, 'user_expiry_changed', id, 'ok', { from: isoOrNone(user.accessExpiresAt), to: isoOrNone(expiresAt) });
      return { ok: true };
    });
  }

  // LANG EN / LANG BM from the user. → { ok, changed } | { ok: false, code: 'unavailable' }
  async function setLang(user, lang, ref) {
    if (user.lang === lang) return { ok: true, changed: false };
    try {
      await transaction(async tx => {
        await store.setUserLang(tx, user.id, lang, date());
        await audit.append(tx, { request_id: ref, actor_type: 'user', actor_id: `U-${user.id}`, event: 'user_lang_changed',
          target: `U-${user.id}`, result: 'ok', detail: { from: user.lang, to: lang } });
      });
      return { ok: true, changed: true };
    } catch (err) {
      log.error(`language not changed (${errCode(err)})`, ref);
      return fail('unavailable');
    }
  }

  // FR-009: remember the LID WhatsApp gave with this user's number. Bookkeeping, not an action: no audit record.
  async function saveLid(user, lid) {
    if (!lid || user.lid) return;
    try { await store.setUserLid(reader, user.id, lid, date()); } catch (err) { log.warn(`LID not saved (${errCode(err)})`); }
  }

  // ---- last seen (W18) ----
  const pending = new BoundedMap({ max: LAST_SEEN_CAP, ttlMs: PENDING_TTL_MS, now });
  let timer = null;
  const touch = userId => { pending.set(userId, date()); };

  async function flush() {
    const entries = [...pending.entries()];
    if (!entries.length) return 0;
    for (const [id] of entries) pending.delete(id);
    try {
      return await store.touchLastSeen(reader, entries);
    } catch (err) {
      log.warn(`last seen not saved (${errCode(err)})`);
      return 0;
    }
  }

  function tick() {
    timer = setTimer(async () => {
      await flush();
      if (timer) tick();
    }, FLUSH_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  async function search({ q = '', state = null, roleId = null, teamId = null, page = 1 } = {}) {
    return store.searchUsers(reader, { q, state, roleId, teamId, page });
  }

  return {
    suspend: transition('suspend'), reactivate: transition('reactivate'), revoke: transition('revoke'),
    changeRole, setExpiry, setLang, saveLid, touch, flush, search,
    hasAccess: user => hasAccess(user, now()),
    isIdle: user => now() - new Date(user.lastSeenAt || user.createdAt).getTime() > IDLE_MS,
    start() { if (!timer) tick(); },
    async stop() {
      const t = timer;
      timer = null;
      clearTimer(t);
      await flush();
    },
  };
}

module.exports = { createUserService };
