'use strict';
// Message pipeline (research W4; FR-011 to FR-013). Decides which incoming messages reach the router, in order:
//   1. drop the bot's own messages, status updates, broadcast lists, newsletters, and every group except the admin
//      group (read on each call, so a settings change applies at once; no group set = every group dropped)
//   2. drop anything whose server timestamp is more than 10 minutes old, or has none (fails closed)
//   3. drop a message id seen in the last 24 h (seenIds: BoundedMap, cap 20,000, constitution IV)
// Only an accepted message is remembered in seenIds. After a restart seenIds is empty; the stale rule and the
// durable unique keys (one pending registration per number, first decision wins) cover redelivery.
//
//   const p = createPipeline({ getAdminGroupJid, now });
//   p.accept(incoming) → { ok: true } | { ok: false, why: 'from_me' | 'not_a_chat' | 'other_group' | 'stale' | 'duplicate' }

const { BoundedMap } = require('../boundedMap');

const MAX_AGE_MS = 10 * 60_000;
const SEEN_CAP = 20_000;
const SEEN_TTL_MS = 24 * 60 * 60_000;
const DIRECT = /@(?:s\.whatsapp\.net|c\.us|lid)$/;

function createPipeline({ getAdminGroupJid, now = Date.now, maxAgeMs = MAX_AGE_MS, seenCap = SEEN_CAP, seenTtlMs = SEEN_TTL_MS }) {
  const seenIds = new BoundedMap({ max: seenCap, ttlMs: seenTtlMs, now });
  const drop = why => ({ ok: false, why });

  function accept(incoming) {
    if (!incoming || incoming.fromMe) return drop('from_me');
    const chat = typeof incoming.chatJid === 'string' ? incoming.chatJid : '';
    if (chat.endsWith('@g.us')) {
      const adminGroup = getAdminGroupJid();
      if (!adminGroup || chat !== adminGroup) return drop('other_group');
    } else if (!DIRECT.test(chat)) {
      return drop('not_a_chat');   // status@broadcast, …@broadcast, …@newsletter, empty or unknown
    }
    const ts = incoming.tsMs;
    if (!Number.isFinite(ts) || now() - ts > maxAgeMs) return drop('stale');
    if (typeof incoming.id !== 'string' || !incoming.id) return drop('not_a_chat');
    if (seenIds.has(incoming.id)) return drop('duplicate');
    seenIds.set(incoming.id, true);
    return { ok: true };
  }

  return { accept, seenSize: () => seenIds.size };
}

module.exports = { createPipeline, MAX_AGE_MS };
