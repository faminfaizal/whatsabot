'use strict';
// Sends to a person the bot knows only from the database (a team message, a registration outcome), not from an incoming chat.
// Their number's address goes first. If WhatsApp refuses it (the send threw) and their LID is on file, the same message goes to
// their LID address once: WhatsApp now addresses many accounts by LID, and the bot already answers those chats at that address
// (2026-12-09: sends to `<number>@s.whatsapp.net` failed with a 500 while replies to the same people worked).
// A refusal that is not a throw (expired, full, stopped) is final. At most two attempts, so no one gets a message twice: a
// send that threw was not sent.
//
//   const r = await sendToPerson(send, { phone, lid }, text, opts, log);   // the outbox's { ok, why?, key? }

const LID_DIGITS = /^\d{1,40}$/;

async function sendToPerson(send, { phone, lid }, text, opts, log = null) {
  const first = await send(`${phone}@s.whatsapp.net`, text, opts);
  if (first && first.ok) return first;
  if (!first || first.why !== 'failed' || !LID_DIGITS.test(String(lid || ''))) return first;
  const second = await send(`${lid}@lid`, text, opts);
  if (second && second.ok && log) log.info('a message went to the LID address after the number address was refused');
  return second;
}

module.exports = { sendToPerson };
