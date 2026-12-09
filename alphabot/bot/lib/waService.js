'use strict';
// The WhatsApp service (feature 002 T026): owns the connection, the outbox, the pipeline and the router, and writes
// the link events (data-model.md "Audit events added by this feature"):
//   wa_link_started  link(admin, ref), in the same transaction that starts pairing (FR-007)
//   wa_linked        when a pairing opens, naming the admin who asked (or system after a restart mid-pairing)
//   wa_unlinked      unlink(admin, ref) (reason admin), or WhatsApp stopping the login (system: logged_out,
//                    replaced, refused)
// Messages: Baileys messages.upsert (type notify only) → adapter → router. Handlers are set by the stories
// (setHandlers). Hooks registered with onConnected(fn) run each time the connection opens (US2's sweeps).
//
// Results of link/unlink: { ok: true, status } or { ok: false, code: 'already' | 'unavailable' }.

const { createConnection } = require('./wa/connection');
const { createOutbox } = require('./wa/outbox');
const { createPipeline } = require('./wa/pipeline');
const { createRouter } = require('./wa/router');
const { toIncoming } = require('./wa/adapter');
const { newRef } = require('./requestRef');

const SETTINGS_REFRESH_MS = 60_000;

function createWaService({ authDir, authRoot = '/data', baileys, qrcode, logger, log, now = Date.now,
                           setTimer = setTimeout, clearTimer = clearTimeout, audit, transaction, store, reader }) {
  const handlers = { group: async () => {}, direct: async () => {} };
  const connectedHooks = [];
  let adminGroupJid = '';
  let settingsTimer = null;

  const record = (tx, { ref, actorType, actorId, event, result = 'ok', detail = null }) => audit.append(tx, {
    request_id: ref, actor_type: actorType, actor_id: actorId, event, target: 'wa', result, detail,
  });

  async function writeSystem(event, detail, label) {
    try {
      await transaction(tx => record(tx, { ref: newRef('W'), actorType: 'system', actorId: 'system', event, detail }));
    } catch (err) {
      log.error(`${label} not recorded (${(err && (err.code || err.name)) || 'unknown'})`);
    }
  }

  const conn = createConnection({
    authDir, authRoot, baileys, logger, log, now, setTimer, clearTimer,
    onLinked: async (actor, ref) => {
      const isAdmin = typeof actor === 'string' && actor && actor !== 'system';
      try {
        await transaction(tx => record(tx, { ref: ref || newRef('W'), actorType: isAdmin ? 'admin' : 'system',
          actorId: isAdmin ? actor : 'system', event: 'wa_linked' }));
      } catch (err) {
        log.error(`wa_linked not recorded (${(err && (err.code || err.name)) || 'unknown'})`, ref);
      }
    },
    onUnlinked: (_actor, reason) => writeSystem('wa_unlinked', { reason }, 'wa_unlinked'),
    onOpen: async () => {
      outbox.wake();
      for (const fn of connectedHooks) {
        try { await fn(); } catch { log.error('a WhatsApp on-connect task failed'); }
      }
    },
    onMessages: e => { handleUpsert(e); },
  });

  const outbox = createOutbox({
    send: (jid, text, doc) => {
      const s = conn.getSocket();
      if (!s) throw new Error('not connected');
      // A document (feature 004, research G11): the file with `text` as its caption, through the same paced queue.
      return s.sendMessage(jid, doc ? { document: doc.buffer, fileName: doc.name, mimetype: doc.mime, caption: text } : { text });
    },
    isConnected: () => conn.isConnected(),
    now, setTimer, clearTimer, log,
  });

  const pipeline = createPipeline({ getAdminGroupJid: () => adminGroupJid, now });

  const lookups = {
    findUserByLid: lid => store.getUserByLid(reader, lid),
    findUserByPhone: phone => store.getUserByPhone(reader, phone),
    findApproverByLid: lid => (adminGroupJid ? store.matchApprover(reader, adminGroupJid, { lid }) : null),
  };

  const router = createRouter({
    pipeline, lookups, log,
    groupHandler: (...a) => handlers.group(...a),
    directHandler: (...a) => handlers.direct(...a),
  });

  async function handleUpsert(e) {
    if (!e || e.type !== 'notify' || !Array.isArray(e.messages)) return;
    for (const m of e.messages) await router.handle(toIncoming(m));
  }

  async function refreshSettings() {
    try {
      adminGroupJid = (await store.getRegSettings(reader)).adminGroupJid || '';
    } catch (err) {
      log.warn(`registration settings not loaded (${(err && (err.code || err.name)) || 'unknown'})`);
    }
  }

  return {
    status: () => conn.status(),
    isConnected: () => conn.isConnected(),

    async link(admin, ref) {
      if (conn.isConnected()) return { ok: false, code: 'already' };
      try {
        await transaction(async tx => {
          await record(tx, { ref, actorType: 'admin', actorId: admin.username, event: 'wa_link_started' });
          conn.pair(admin.username, ref);
        });
      } catch (err) {
        log.error(`link not started (${(err && (err.code || err.name)) || 'unknown'})`, ref);
        return { ok: false, code: 'unavailable' };
      }
      return { ok: true, status: 'waiting_for_scan' };
    },

    async unlink(admin, ref) {
      try {
        await transaction(async tx => {
          await record(tx, { ref, actorType: 'admin', actorId: admin.username, event: 'wa_unlinked', detail: { reason: 'admin' } });
          await conn.unlink();
        });
      } catch (err) {
        log.error(`unlink failed (${(err && (err.code || err.name)) || 'unknown'})`, ref);
        return { ok: false, code: 'unavailable' };
      }
      return { ok: true, status: 'not_linked' };
    },

    // The current QR as an SVG string, or null when none is showing. Never logged (FR-006).
    async qrSvg() {
      const text = conn.qrText();
      if (!text) return null;
      return qrcode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    },

    // Groups the linked number is in (US6). → [{ jid, subject, size }] or null when not connected.
    async groups() {
      const s = conn.getSocket();
      if (!s) return null;
      const all = await s.groupFetchAllParticipating();
      return Object.values(all || {}).map(g => ({ jid: g.id, subject: g.subject || '', size: (g.participants || []).length }))
        .sort((a, b) => a.subject.localeCompare(b.subject));
    },

    // Raw group metadata for the approver picker (US6 merges it with learned numbers). null when not connected.
    async groupMetadata(jid) {
      const s = conn.getSocket();
      if (!s) return null;
      return s.groupMetadata(jid);
    },

    send: (jid, text, opts) => outbox.send(jid, text, opts),
    setHandlers({ group, direct } = {}) {
      if (group) handlers.group = group;
      if (direct) handlers.direct = direct;
    },
    onConnected(fn) { connectedHooks.push(fn); },
    refreshSettings,
    adminGroupJid: () => adminGroupJid,
    router,

    start() {
      refreshSettings();
      settingsTimer = setTimer(function tick() {
        refreshSettings();
        settingsTimer = setTimer(tick, SETTINGS_REFRESH_MS);
        if (settingsTimer && typeof settingsTimer.unref === 'function') settingsTimer.unref();
      }, SETTINGS_REFRESH_MS);
      if (settingsTimer && typeof settingsTimer.unref === 'function') settingsTimer.unref();
      conn.start();
    },

    async stop() {
      clearTimer(settingsTimer);
      settingsTimer = null;
      outbox.stop();
      await conn.stop();
    },
  };
}

module.exports = { createWaService };
