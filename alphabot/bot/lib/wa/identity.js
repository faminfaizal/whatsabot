'use strict';
// Sender identity (constitution III; research W3; FR-009, FR-010). The number comes only from WhatsApp metadata on
// the incoming object (lib/wa/adapter.js), never from the message text. Order:
//   1. the sender JID is a phone JID (…@s.whatsapp.net or …@c.us) → its digits
//   2. senderPn (direct) / participantPn (group, carried in `senderPn` by the adapter) → its digits
//   3. a LID with no number: direct chats look it up in users.lid, admin-group messages in approvers.lid
//   4. nothing → { unresolved: true } (the router treats the sender as unknown and audits it once per 24 h)
//
// Result: { phone, lid, user?, approver? } or { unresolved: true, lid? }. `phone` is digits only (E.164 without "+").
// For a LID-only approver, `phone` may be null: the approver row is the identity.

const PHONE_JID = /^(\d{6,15})(?::\d+)?@(?:s\.whatsapp\.net|c\.us)$/;
const LID_JID = /^(\d{1,40})(?::\d+)?@lid$/;

const phoneOf = jid => (typeof jid === 'string' && PHONE_JID.exec(jid)?.[1]) || null;
const lidOf = jid => (typeof jid === 'string' && LID_JID.exec(jid)?.[1]) || null;

async function resolveSender(incoming, { findUserByLid, findApproverByLid }) {
  const lid = lidOf(incoming.senderLid) || lidOf(incoming.senderJid);
  const phone = phoneOf(incoming.senderJid) || phoneOf(incoming.senderPn);
  if (phone) return { phone, lid };
  if (lid) {
    if (incoming.isGroup) {
      const approver = await findApproverByLid(lid);
      if (approver) return { phone: approver.phone || null, lid, approver };
    } else {
      const user = await findUserByLid(lid);
      if (user && user.phone) return { phone: user.phone, lid, user };
    }
    return { unresolved: true, lid };
  }
  return { unresolved: true };
}

module.exports = { resolveSender, phoneOf, lidOf };
