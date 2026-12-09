'use strict';
// Paced send queue (research W5; FR-014). Every WhatsApp send goes through here: FIFO, at least 2 s between the
// end of one send and the start of the next, at most 500 waiting, and an entry still unsent after 10 minutes is
// dropped. Two lanes (feature 003, research T3): `normal` (replies, outcomes, group posts) and `low` (team messages).
// An entry from the low lane goes only when no normal entry waits; the pacing and the cap are shared. While disconnected, entries wait (re-checked every 5 s, and at once on wake(), which the WhatsApp
// service calls when the connection opens). In memory only (constitution IV): registration outcomes are re-queued
// from registrations.notify_state, everything else is disposable.
//
//   const outbox = createOutbox({ send: (jid, text) => socket.sendMessage(jid, { text }), isConnected });
//   const r = await outbox.send(jid, text);   // { ok: true, key } | { ok: false, why: 'full' | 'expired' | 'failed' | 'stopped' }
//   await outbox.send(jid, text, { lane: 'low' });
//   await outbox.send(jid, caption, { doc: { buffer, name, mime } });   // a document (feature 004); `send` gets it as 3rd argument
//
// send() never rejects. Clock and timers are injectable for tests.

const GAP_MS = 2000;
const CAP = 500;
const MAX_AGE_MS = 10 * 60_000;
const RETRY_MS = 5000;

// A short, PII-free description of why a send threw, for the log: the error's type, a code such as ECONNRESET, and an HTTP-like
// status such as 428 (Baileys puts it in err.output.statusCode). Only values matching strict patterns are kept, never the
// message, which can carry a number or text (constitution VII).
function failureTag(err) {
  const name = err && typeof err.name === 'string' && /^[A-Za-z]{1,30}$/.test(err.name) ? err.name : 'Error';
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(err.code) ? err.code : null;
  const status = [err && err.output && err.output.statusCode, err && err.statusCode].find(n => Number.isInteger(n) && n >= 100 && n < 600);
  return [name, code, status].filter(Boolean).join(' ');
}

function createOutbox({ send, isConnected = () => true, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
                        gapMs = GAP_MS, cap = CAP, maxAgeMs = MAX_AGE_MS, retryMs = RETRY_MS, log = null }) {
  const queue = [];   // the normal lane
  const low = [];     // the low-priority lane (team messages)
  let busy = false;
  let timer = null;
  let lastEnd = -Infinity;
  let stopped = false;

  function schedule(ms) {
    if (timer || stopped) return;
    timer = setTimer(() => { timer = null; pump(); }, Math.max(0, ms));
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function cancel() {
    if (timer) clearTimer(timer);
    timer = null;
  }

  async function pump() {
    if (busy || stopped) return;
    for (const lane of [queue, low]) {
      while (lane.length && now() - lane[0].at > maxAgeMs) lane.shift().resolve({ ok: false, why: 'expired' });
    }
    if (!queue.length && !low.length) return;
    if (!isConnected()) return schedule(retryMs);
    const wait = lastEnd + gapMs - now();
    if (wait > 0) return schedule(wait);

    const lane = queue.length ? 'normal' : 'low';
    const item = lane === 'normal' ? queue.shift() : low.shift();
    busy = true;
    let out;
    try {
      const sent = await send(item.jid, item.text, item.doc);
      out = { ok: true, key: sent && sent.key ? sent.key : null };
    } catch (err) {
      out = { ok: false, why: 'failed' };
      if (log) log.warn(`outbox: a WhatsApp send failed (${failureTag(err)}, ${item.doc ? 'document' : 'text'}, ${lane} lane)`);
    }
    lastEnd = now();
    busy = false;
    item.resolve(out);
    if (queue.length || low.length) schedule(gapMs);
  }

  return {
    send(jid, text, { lane = 'normal', doc = null } = {}) {
      if (stopped) return Promise.resolve({ ok: false, why: 'stopped' });
      if (queue.length + low.length >= cap) return Promise.resolve({ ok: false, why: 'full' });
      return new Promise(resolve => {
        (lane === 'low' ? low : queue).push({ jid, text, doc, at: now(), resolve });
        schedule(0);
      });
    },
    // The connection opened: try now instead of waiting for the retry timer.
    wake() {
      if (busy || stopped) return;
      cancel();
      schedule(0);
    },
    size: () => queue.length + low.length,
    stop() {
      stopped = true;
      cancel();
      for (const lane of [queue, low]) while (lane.length) lane.shift().resolve({ ok: false, why: 'stopped' });
    },
  };
}

module.exports = { createOutbox, GAP_MS, CAP, MAX_AGE_MS };
