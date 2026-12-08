'use strict';
// Incoming Baileys message → one plain object (research W3). Copied from
// parking-permit/parkpermit/baileysAdapter.js (innerMessage, textOf, the participant / senderPn reading) and trimmed:
// no acks, PDFs or delete-for-everyone, which AlphaBot doesn't need. Of a reply, only the replied-to id is kept.
//
//   toIncoming(m) → { id, chatJid, isGroup, fromMe, senderJid, senderPn, senderLid, text, tsMs, pushName, quotedId }
//   quotedId: the id of the message this one replies to (WhatsApp "reply"), or null. Used for decisions by reply.
//
// Only WhatsApp metadata fills the sender fields; the text is never read for identity (constitution III).

const MAX_TEXT = 4096;   // longer text is cut; nothing the bot accepts is near this long

// Unwraps ephemeral / view-once containers (copied).
function innerMessage(m) {
  let c = (m && m.message) || {};
  for (let i = 0; i < 3; i++) {
    const next = c.ephemeralMessage?.message || c.viewOnceMessage?.message || c.viewOnceMessageV2?.message
      || c.documentWithCaptionMessage?.message;
    if (!next) break;
    c = next;
  }
  return c;
}

// Reply context (copied from baileysAdapter.js contextOf).
function contextOf(c) {
  return c.extendedTextMessage?.contextInfo || c.imageMessage?.contextInfo
    || c.videoMessage?.contextInfo || c.documentMessage?.contextInfo || null;
}

function textOf(c) {
  return c.conversation || c.extendedTextMessage?.text || c.imageMessage?.caption
    || c.videoMessage?.caption || c.documentMessage?.caption || '';
}

// messageTimestamp is seconds, as a number or a protobuf Long.
function toMs(ts) {
  if (ts === null || ts === undefined) return null;
  const n = typeof ts === 'object' && typeof ts.toNumber === 'function' ? ts.toNumber() : Number(ts);
  return Number.isFinite(n) && n > 0 ? n * 1000 : null;
}

const str = v => (typeof v === 'string' && v ? v : null);

function toIncoming(m) {
  const key = (m && m.key) || {};
  const chatJid = str(key.remoteJid) || '';
  const isGroup = chatJid.endsWith('@g.us');
  const senderJid = isGroup ? str(key.participant) : chatJid || null;
  const senderPn = str(isGroup ? key.participantPn : key.senderPn);
  const senderLid = senderJid && senderJid.endsWith('@lid')
    ? senderJid
    : str(isGroup ? key.participantLid : key.senderLid);
  const inner = innerMessage(m);
  const text = String(textOf(inner) || '');
  const ctx = contextOf(inner);
  return {
    id: str(key.id),
    chatJid,
    isGroup,
    fromMe: Boolean(key.fromMe),
    senderJid,
    senderPn,
    senderLid,
    text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text,
    tsMs: toMs(m && m.messageTimestamp),
    pushName: str(m && m.pushName) || '',
    quotedId: ctx && typeof ctx.stanzaId === 'string' && ctx.stanzaId ? ctx.stanzaId.slice(0, 64) : null,
  };
}

module.exports = { toIncoming, innerMessage, textOf };
