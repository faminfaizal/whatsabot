// Copied unchanged from parking-permit/parkpermit/sentCache.js (feature 002 T024; constitution IX: copy, never require).
// sentCache.js: recently sent messages, in memory only, so Baileys can answer a recipient's
// "could not decrypt, send again" receipt. Without it the recipient stays on "Waiting for this message".
// Create one per WhatsApp login and keep it across reconnects. Lost on restart.
'use strict';

const userOf = jid => String(jid || '').replace(/:\d+(?=@)/, '');   // drop the device part
const domainOf = jid => userOf(jid).split('@')[1] || '';

// A resend goes to whoever asked, so the asker must be the chat the message was sent to. Direct chats
// may be reported as a phone JID or a LID; across those two forms the random message id is the check.
function sameChat(a, b) {
  if (userOf(a) === userOf(b)) return true;
  return [domainOf(a), domainOf(b)].sort().join() === 'lid,s.whatsapp.net';
}

// Map with a TTL and a size limit (oldest entries go first)
function ttlMap(max, ttlMs) {
  const entries = new Map();
  const del = key => {
    const e = entries.get(key);
    if (!e) return;
    clearTimeout(e.timer);
    entries.delete(key);
  };
  return {
    get: key => entries.get(key)?.value,
    set(key, value) {
      del(key);
      const timer = setTimeout(() => entries.delete(key), ttlMs);
      timer.unref?.();   // never keeps the process alive
      entries.set(key, { value, timer });
      if (entries.size > max) del(entries.keys().next().value);
      return true;
    },
    del,
    flushAll: () => { for (const key of [...entries.keys()]) del(key); },
  };
}

function createSentCache({ max = 500, ttlMs = 24 * 60 * 60 * 1000 } = {}) {
  const messages = ttlMap(max, ttlMs);
  const retryCounters = ttlMap(5000, 60 * 60 * 1000);
  return {
    remember(sent) {
      if (sent?.key?.id && sent.message) messages.set(sent.key.id, { jid: sent.key.remoteJid, message: sent.message });
    },
    forget: id => messages.del(id),
    clear() { messages.flushAll(); retryCounters.flushAll(); },
    // Spread into makeWASocket's config
    socketOptions: {
      msgRetryCounterCache: retryCounters,   // survives reconnects, so a retry loop stays bounded
      getMessage: async key => {
        const e = messages.get(key?.id);
        return e && sameChat(e.jid, key.remoteJid) ? e.message : undefined;
      },
    },
  };
}

module.exports = { createSentCache, ttlMap };
