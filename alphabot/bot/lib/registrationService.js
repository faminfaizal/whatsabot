'use strict';
// Registrations (feature 002 US2; research W8 to W10; FR-019 to FR-030, FR-042a, FR-044). Shared by WhatsApp and the
// dashboard. Every change commits with its audit record in one transaction.
//
//   create(sender, fields, lang, ref)            → { ok, created, ref } | { ok: false, code: 'not_allowed' | 'unavailable' }
//   decide(ref, 'approve'|'reject', actor, via, { roleName?, roleId?, reason? }, reqRef)
//       actor: { type: 'approver' | 'admin', id: 'AP-<id>' | username }; via: 'group' | 'dashboard'
//       → { ok: true, status, role?, userId? } | { ok: false, code: 'not_found' | 'role_refused' | 'already_decided'
//         | 'unavailable', status?, role? }
//   expireDue()      the sweep: expires pending registrations past expires_at (the same conditional update, W9)
//   notifySweep()    outcome messages (W5): drops those older than 24 h (one outcomes_dropped record), sends the rest
//   postUnposted()   posts the summary of every still-unposted pending registration to the admin group (FR-022)
//
// A refused decision (not found, role refused, already decided, lost a race) rolls back and writes its own denied
// record in a second transaction (FR-042a). A losing expiry writes nothing. In-flight guards keep the create hook,
// the sweep and the on-connect run from sending the same summary or outcome twice (parking-permit lesson 4).

const { BoundedMap } = require('./boundedMap');
const { newRef } = require('./requestRef');
const { mayRegister } = require('./userAccess');
const messages = require('./wa/messages');
const { sendToPerson } = require('./wa/sendToPerson');

// A message WhatsApp keeps refusing is tried this many times, then given up (see `failures` below).
const MAX_FAILURES = 5;
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const errCode = err => (err && (err.code || err.name)) || 'unknown';
// A registration's own ref (RG-0003) is an id, not personal data; anything else is not logged.
const logRef = ref => (typeof ref === 'string' && /^RG-\d{1,8}$/.test(ref) ? ref : 'a registration');

class Refused extends Error {
  constructor(why, { status = null, role = null } = {}) {
    super(why);
    this.why = why;
    this.status = status;
    this.role = role;
  }
}

function createRegistrationService({ store, audit, transaction, reader, now = Date.now, log,
                                     send = async () => ({ ok: false, why: 'no_send' }), isConnected = () => false,
                                     getAdminGroupJid = () => '' }) {
  const date = () => new Date(now());
  // Ids being sent, and ids sent in the last 10 minutes, so overlapping runs never send twice.
  const inFlight = new Set();
  const recent = new BoundedMap({ max: 2000, ttlMs: 10 * 60_000, now });
  const busy = key => inFlight.has(key) || recent.has(key);
  // How many times WhatsApp refused each retried message (an outcome message `n<id>`, a group summary `p<id>:<group>`), in memory
  // only: capped, 24 h TTL, and gone at a restart, which then allows 5 more tries. Only a refused send (why 'failed') counts.
  // A message that succeeds is forgotten; the summary's key includes the group, so choosing another group starts it afresh.
  const failures = new BoundedMap({ max: 2000, ttlMs: DAY_MS, now });
  const failedCount = key => failures.get(key) || 0;
  const noteFailure = key => { const n = failedCount(key) + 1; failures.set(key, n); return n; };

  // ---- create ----
  async function create(sender, fields, lang, ref) {
    const phone = sender.phone;
    let out;
    try {
      out = await transaction(async tx => {
        const user = await store.getUserByPhone(tx, phone, { forUpdate: true });
        if (!mayRegister(user, now())) return { ok: false, code: 'not_allowed' };
        const settings = await store.getRegSettings(tx);
        const expiresAt = new Date(now() + settings.registrationExpiryHours * HOUR_MS);   // fixed now (FR-023)
        const reg = await store.insertRegistration(tx, { phone, lid: sender.lid || null, ...fields, lang, expiresAt }, date());
        await audit.append(tx, { request_id: ref, actor_type: 'user', actor_id: reg.ref, event: 'join_requested',
          target: reg.ref, result: 'ok', detail: { lang } });
        return { ok: true, created: true, ref: reg.ref };
      });
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {   // lost the race for this number's one pending slot (FR-020)
        try {
          const existing = await store.getPendingByPhone(reader, phone);
          if (existing) return { ok: true, created: false, ref: existing.ref };
        } catch { /* fall through */ }
      }
      log.error(`registration not created (${errCode(err)})`, ref);
      return { ok: false, code: 'unavailable' };
    }
    if (out.ok) postUnposted().catch(() => log.error('posting registration summaries failed', ref));
    return out;
  }

  // ---- decide ----
  async function decide(regRef, decision, actor, via, opts = {}, reqRef) {
    const event = decision === 'approve' ? 'user_approved' : 'user_rejected';
    const base = { request_id: reqRef, actor_type: actor.type, actor_id: actor.id, event, target: regRef };
    let out;
    try {
      out = await transaction(async tx => {
        const reg = await store.getRegistrationByRef(tx, regRef, { forUpdate: true });
        if (!reg) throw new Refused('not_found');
        if (reg.status !== 'pending') throw new Refused('already_decided', { status: reg.status });

        if (decision === 'approve') {
          const settings = await store.getRegSettings(tx);
          let role = null;
          if (opts.roleId) role = await store.getRole(tx, opts.roleId);
          else if (opts.roleName) role = await store.getRoleByName(tx, opts.roleName);
          else if (settings.defaultRoleId) role = await store.getRole(tx, settings.defaultRoleId);
          const roleLabel = role ? role.name : (opts.roleName || null);
          // FR-026: the group may give only enabled roles marked "can be granted from the group"; the dashboard any enabled role.
          if (!role || !role.enabled || (via === 'group' && !role.groupGrantable)) throw new Refused('role_refused', { role: roleLabel });
          const n = await store.decideRegistration(tx, reg.id, { status: 'approved', via, by: actor.id, roleId: role.id }, date());
          if (!n) throw new Refused('already_decided');
          const user = await store.insertOrRefreshUser(tx, reg, role.id, date());
          await store.setRegistrationUser(tx, reg.id, user.id);
          await audit.append(tx, { ...base, result: 'ok', detail: { via, role: role.name, user: `U-${user.id}` } });
          return { ok: true, status: 'approved', role: role.name, userId: user.id };
        }

        const reason = typeof opts.reason === 'string' && opts.reason.trim() ? opts.reason.trim().slice(0, 300) : null;
        const n = await store.decideRegistration(tx, reg.id, { status: 'rejected', via, by: actor.id, rejectReason: reason }, date());
        if (!n) throw new Refused('already_decided');
        await audit.append(tx, { ...base, result: 'ok', detail: { via } });
        return { ok: true, status: 'rejected' };
      });
    } catch (err) {
      if (!(err instanceof Refused)) {
        log.error(`decision not saved (${errCode(err)})`, reqRef);
        return { ok: false, code: 'unavailable' };
      }
      let status = err.status;
      if (err.why === 'already_decided' && !status) {
        try { status = (await store.getRegistrationByRef(reader, regRef))?.status || null; } catch { status = null; }
      }
      try {
        await transaction(tx => audit.append(tx, { ...base, result: 'denied', detail: { via, why: err.why } }));
      } catch (e) {
        log.error(`refused decision not recorded (${errCode(e)})`, reqRef);
        return { ok: false, code: 'unavailable' };
      }
      return { ok: false, code: err.why, status, role: err.role };
    }

    notifySweep().catch(() => log.error('outcome sweep failed', reqRef));
    if (via === 'dashboard') {
      announce(out.status === 'approved'
        ? messages.group('approved', { ref: regRef, role: out.role })
        : messages.group('rejected', { ref: regRef }));
    }
    return out;
  }

  // A one-line notice to the admin group, if one is set (FR-030). The outbox paces it and waits while offline.
  function announce(text) {
    const group = getAdminGroupJid();
    if (group) send(group, text).catch(() => {});
  }

  // ---- expiry sweep ----
  async function expireDue() {
    const due = await store.dueForExpiry(reader, date());
    let expired = 0;
    for (const reg of due) {
      const ref = newRef('W');
      try {
        const won = await transaction(async tx => {
          const n = await store.decideRegistration(tx, reg.id, { status: 'expired', via: 'system', by: 'system' }, date());
          if (!n) return false;   // a person decided first: the sweep writes nothing
          await audit.append(tx, { request_id: ref, actor_type: 'system', actor_id: 'system', event: 'registration_expired',
            target: reg.ref, result: 'ok' });
          return true;
        });
        if (won) {
          expired++;
          announce(messages.group('expiredNotice', { ref: reg.ref }));
        }
      } catch (err) {
        log.error(`expiry not saved (${errCode(err)})`, ref);
      }
    }
    if (expired) log.info(`registrations expired: ${expired}`);
    return expired;
  }

  // ---- outcome messages ----
  async function notifySweep() {
    const cutoff = new Date(now() - DAY_MS);
    const ref = newRef('W');
    const dropped = await transaction(async tx => {
      const n = await store.dropOldNotifications(tx, cutoff);
      if (n) {
        await audit.append(tx, { request_id: ref, actor_type: 'system', actor_id: 'system', event: 'outcomes_dropped',
          target: null, result: 'ok', detail: { count: n } });
      }
      return n;
    });
    if (dropped) log.warn(`outcome messages dropped after 24 h: ${dropped}`, ref);
    if (!isConnected()) return { dropped, sent: 0 };

    const queue = (await store.notifyQueue(reader, cutoff)).filter(r => !busy(`n${r.id}`));
    let sent = 0;
    await Promise.all(queue.map(async reg => {
      const key = `n${reg.id}`;
      if (busy(key)) return;
      inFlight.add(key);
      try {
        const name = reg.status === 'approved' ? 'approved' : reg.status === 'rejected' ? 'rejected' : 'expired';
        const r = await sendToPerson(send, reg, messages.staff(name, reg.lang, { ref: reg.ref, role: reg.roleName }), undefined, log);
        if (r && r.ok) {
          recent.set(key, true);
          failures.delete(key);
          await store.markNotified(reader, reg.id, 'sent');
          sent++;
        } else if (r && r.why === 'failed' && noteFailure(key) >= MAX_FAILURES) {
          // Given up for good: dropped like one older than 24 h (the same record), so a restart doesn't start it again.
          failures.delete(key);
          await transaction(async tx => {
            if (await store.markNotified(tx, reg.id, 'dropped')) {
              await audit.append(tx, { request_id: ref, actor_type: 'system', actor_id: 'system', event: 'outcomes_dropped',
                target: null, result: 'ok', detail: { count: 1 } });
            }
          });
          log.warn(`outcome message to ${logRef(reg.ref)} given up after ${MAX_FAILURES} failed attempts`, ref);
        } else {
          log.warn(`outcome message to ${logRef(reg.ref)} not sent (${r && r.why ? r.why : 'no result'}), ${r && r.why === 'failed' ? `attempt ${failedCount(key)} of ${MAX_FAILURES}, ` : ''}will retry`, ref);
        }
      } catch (err) {
        log.error(`outcome message not marked sent (${errCode(err)})`, ref);
      } finally {
        inFlight.delete(key);
      }
    }));
    return { dropped, sent };
  }

  // ---- admin-group summaries ----
  async function postUnposted() {
    const group = getAdminGroupJid();
    if (!group || !isConnected()) return 0;
    const rows = await store.unpostedPending(reader);
    let posted = 0;
    for (const reg of rows) {
      const key = `p${reg.id}`;
      const failKey = `${key}:${group}`;
      if (busy(key) || failedCount(failKey) >= MAX_FAILURES) continue;
      inFlight.add(key);
      try {
        const r = await send(group, messages.group('summary', { ref: reg.ref, name: reg.name, staffId: reg.staffId,
          department: reg.department, phone: reg.phone, reason: reg.reason, expiresAt: reg.expiresAt }));
        if (r && r.ok) {
          recent.set(key, true);
          failures.delete(failKey);
          await store.markPosted(reader, reg.id, date(), r.key && r.key.id ? String(r.key.id).slice(0, 64) : null);
          posted++;
        } else if (r && r.why === 'failed' && noteFailure(failKey) >= MAX_FAILURES) {
          log.warn(`summary of ${logRef(reg.ref)} given up after ${MAX_FAILURES} failed attempts; it can still be decided on the dashboard`);
        } else {
          log.warn(`summary of ${logRef(reg.ref)} not posted to the admin group (${r && r.why ? r.why : 'no result'}), ${r && r.why === 'failed' ? `attempt ${failedCount(failKey)} of ${MAX_FAILURES}, ` : ''}will retry`);
        }
      } catch (err) {
        log.error(`summary not marked posted (${errCode(err)})`);
      } finally {
        inFlight.delete(key);
      }
    }
    return posted;
  }

  return { create, decide, expireDue, notifySweep, postUnposted, announce };
}

module.exports = { createRegistrationService };
