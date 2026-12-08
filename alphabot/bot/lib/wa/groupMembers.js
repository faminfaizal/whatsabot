'use strict';
// Admin-group members for the approver picker (feature 002 US6; research W14). WhatsApp may list a member only by LID
// (no number). Numbers and push names seen on that group's messages are learned here, in memory (cap 500, 24 h), and
// merged with groupMetadata's participant list. Each listed member gets an opaque key; picking one resolves the key
// back to { groupJid, phone, lid, name } (keys kept 1 h, cap 2,000). Nothing here is durable (constitution IV).

const crypto = require('node:crypto');
const { BoundedMap } = require('../boundedMap');
const { phoneOf, lidOf } = require('./identity');
const { maskPhone } = require('../log');

const DAY_MS = 24 * 60 * 60_000;
const KEY_TTL_MS = 60 * 60_000;

function createGroupMembers({ now = Date.now } = {}) {
  const learned = new BoundedMap({ max: 500, ttlMs: DAY_MS, now });   // `${group}|lid:x` / `${group}|pn:x` → { phone, lid, name }
  const keys = new BoundedMap({ max: 2000, ttlMs: KEY_TTL_MS, now });  // key → { groupJid, phone, lid, name }
  const secret = crypto.randomBytes(16);

  // An admin-group message: remember who sent it (number, LID, push name).
  function learn(incoming, sender) {
    if (!incoming || !incoming.isGroup || !sender || sender.unresolved) return;
    const phone = sender.phone || null;
    const lid = sender.lid || null;
    if (!phone && !lid) return;
    const entry = { phone, lid, name: String(incoming.pushName || '').slice(0, 80) };
    if (lid) learned.set(`${incoming.chatJid}|lid:${lid}`, entry);
    if (phone) learned.set(`${incoming.chatJid}|pn:${phone}`, entry);
  }

  const keyFor = (groupJid, phone, lid) => `m-${crypto.createHmac('sha256', secret)
    .update(`${groupJid}|${phone || ''}|${lid || ''}`).digest('base64url').slice(0, 22)}`;

  // metadata: Baileys groupMetadata(). approvers: that group's rows. → [{ key, name, number, hidden, approver }]
  function members(groupJid, metadata, approvers = []) {
    const out = [];
    for (const p of (metadata && metadata.participants) || []) {
      let phone = phoneOf(p.id) || phoneOf(p.phoneNumber) || phoneOf(p.jid) || null;
      let lid = lidOf(p.id) || lidOf(p.lid) || null;
      const seen = (lid && learned.get(`${groupJid}|lid:${lid}`)) || (phone && learned.get(`${groupJid}|pn:${phone}`)) || null;
      if (seen) {
        phone = phone || seen.phone;
        lid = lid || seen.lid;
      }
      const name = (seen && seen.name) || String(p.notify || p.name || '').slice(0, 80);
      const key = keyFor(groupJid, phone, lid);
      keys.set(key, { groupJid, phone, lid, name });
      out.push({
        key,
        name: name || (phone ? maskPhone(`+${phone}`) : 'Number hidden'),
        number: phone ? maskPhone(`+${phone}`) : null,
        hidden: !phone,
        approver: approvers.some(a => (phone && a.phone === phone) || (lid && a.lid === lid)),
      });
    }
    return out;
  }

  const resolve = key => (typeof key === 'string' ? keys.get(key) || null : null);

  return { learn, members, resolve };
}

module.exports = { createGroupMembers };
