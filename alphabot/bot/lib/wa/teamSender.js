'use strict';
// The team sender (feature 003 US3; FR-012 to FR-019; research T2, T3, T8). One loop works through the oldest waiting or
// running send, one delivery at a time:
//   1. claim the next `waiting` delivery as `sending`, in a transaction that also checks the send is still live
//      (a cancel locks the same send row, so a cancelled send never gives out another delivery)
//   2. re-check the person's access and opt-out from MySQL just before sending (FR-013); a failed check skips them
//   3. hand the message to WhatsApp on the outbox's low lane and wait for its result
//   4. set `sent` or `failed` with its team_message_delivered record, in one transaction
// A delivery is never sent twice: on start, anything still `sending` (the process died between 1 and 4) becomes `failed`
// with reason `interrupted` and is not resent (research T2). While WhatsApp is disconnected the loop idles; kick() (on
// connect, on a confirmed send, on every sweep) starts it again. The only state in memory is "a loop is running".
//
//   const sender = createTeamSender({ store, userStore, audit, transaction, reader, send, isConnected, redact, log });
//   await sender.start();  sender.kick();  sender.stop();  await sender.idle();   // idle() after the WhatsApp service has stopped
//
// `send(jid, text, { lane: 'low' })` resolves { ok, why? } (the outbox). Every outgoing text passes through `redact`
// (constitution II; the identity until feature 004). Logs carry TS- ids, counts and W- refs only.

const { hasAccess } = require('../userAccess');
const { newRef } = require('../requestRef');
const messages = require('./messages');
const { sendToPerson } = require('./sendToPerson');

const errCode = err => (err && (err.code || err.name)) || 'unknown';
const LIVE = ['waiting', 'running'];

function createTeamSender({ store, userStore, audit, transaction, reader, send, isConnected = () => true, redact = text => text,
                            now = Date.now, log, newWorkRef = () => newRef('W') }) {
  const date = () => new Date(now());
  let running = null;
  let again = false;
  let stopped = true;

  const record = (tx, ref, event, target, result, detail) => audit.append(tx, { request_id: ref, actor_type: 'system',
    actor_id: 'system', event, target, result, detail });
  const delivered = (tx, ref, sendId, userId, result, why = null) =>
    record(tx, ref, 'team_message_delivered', `U-${userId}`, result, { send: `TS-${sendId}`, ...(why ? { why } : {}) });

  // On start: a delivery left `sending` is failed as interrupted, never resent.
  async function recoverInterrupted() {
    const ref = newWorkRef();
    try {
      const n = await transaction(async tx => {
        const rows = await store.sendingDeliveries(tx);
        for (const r of rows) {
          if (await store.setDelivery(tx, r.sendId, r.userId, { to: 'failed', reason: 'interrupted' }, date())) {
            await delivered(tx, ref, r.sendId, r.userId, 'error', 'interrupted');
          }
        }
        return rows.length;
      });
      if (n) log.warn(`${n} team deliveries were interrupted by a restart and will not be resent`, ref);
    } catch (err) {
      log.error(`interrupted team deliveries not recorded (${errCode(err)})`, ref);
    }
  }

  // Step 1. → { gone } | { empty } | { delivery, send }
  async function claim(sendId, ref) {
    return transaction(async tx => {
      const send = await store.getSend(tx, sendId, { forUpdate: true });
      if (!send || !LIVE.includes(send.status)) return { gone: true };
      if (send.status === 'waiting') {
        await store.setSendStatus(tx, sendId, 'running', ['waiting'], date());
        log.info(`team send TS-${sendId} started`, ref);
      }
      const delivery = await store.claimNextDelivery(tx, sendId, date());
      return delivery ? { delivery, send } : { empty: true };
    });
  }

  // No delivery is waiting or on the wire: the send is finished (FR-017, research T7). → false when a delivery is still
  // `sending` (its result was lost); the 24 h expiry settles that send.
  async function endIfDone(sendId, ref) {
    return transaction(async tx => {
      const send = await store.getSend(tx, sendId, { forUpdate: true });
      if (!send || !LIVE.includes(send.status)) return true;
      const c = await store.deliveryCounts(tx, sendId);
      if (c.waiting || c.sending) return false;
      await store.setSendStatus(tx, sendId, 'finished', LIVE, date());
      await record(tx, ref, 'team_message_ended', `TS-${sendId}`, 'ok', { status: 'finished', sent: c.sent, failed: c.failed, skipped: c.skipped });
      log.info(`team send TS-${sendId} ended finished sent=${c.sent} failed=${c.failed} skipped=${c.skipped}`, ref);
      return true;
    });
  }

  // Step 4, retried once: the message may already be on its way, so a lost write must not be taken for "not sent".
  async function finish(sendId, userId, outcome, ref) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await transaction(async tx => {
          const changed = await store.setDelivery(tx, sendId, userId, outcome, date());
          if (!changed) return;
          if (outcome.to === 'sent') await delivered(tx, ref, sendId, userId, 'ok');
          else if (outcome.to === 'failed') await delivered(tx, ref, sendId, userId, 'error', outcome.reason);
          else await delivered(tx, ref, sendId, userId, 'denied', outcome.reason);
        });
        return true;
      } catch (err) {
        log.error(`team delivery not recorded (${errCode(err)}) attempt ${attempt}`, ref);
      }
    }
    return false;
  }

  // Step 2. → { names } to send, or { skip: 'no_access' | 'opted_out' }
  async function recheck(sendId, delivery) {
    const user = await userStore.getUserById(reader, delivery.userId);
    if (!user || user.purgedAt || !user.phone || !hasAccess(user, now())) return { skip: 'no_access' };
    const chosen = await store.chosenTeams(reader, sendId);
    const mine = new Map((await store.teamsOfUser(reader, delivery.userId)).map(t => [t.teamId, t]));
    const stillIn = chosen.filter(c => mine.has(c.teamId));
    if (!stillIn.length) return { skip: 'no_access' };   // taken out of every chosen team since the confirmation
    const stopped = new Set(chosen.filter(c => !mine.has(c.teamId) || mine.get(c.teamId).optedOut).map(c => c.teamName));
    const names = delivery.teamNames.split(', ').filter(n => n && !stopped.has(n));
    if (!names.length) return { skip: 'opted_out' };
    return { names, phone: user.phone, lid: user.lid || null };
  }

  // One delivery of one send. → 'delivered' (keep going), 'done' (the send ended or is gone), 'stuck' (nothing left to
  // claim, but a delivery's result was lost: leave this send for the expiry and go on with the next)
  async function deliverNext(sendId) {
    const ref = newWorkRef();
    const got = await claim(sendId, ref);
    if (got.gone) return 'done';
    if (got.empty) return (await endIfDone(sendId, ref)) ? 'done' : 'stuck';
    const { delivery, send: row } = got;

    let outcome;
    try {
      const check = await recheck(sendId, delivery);
      if (check.skip) {
        outcome = { to: 'skipped', reason: check.skip };
      } else {
        const out = await sendToPerson(send, check, redact(messages.teamMessage(check.names, row.text)), { lane: 'low' }, log);
        outcome = out && out.ok ? { to: 'sent' } : { to: 'failed', reason: 'send_failed' };
        // The outbox says why: 'failed' (WhatsApp threw), 'expired' (waited over 10 min), 'full' or 'stopped'. Only 'failed' logs a
        // line of its own, so say which here (no number, name or text).
        if (!(out && out.ok)) log.warn(`team send TS-${sendId}: a delivery was not sent (${/^[a-z_]{1,20}$/.test(out && out.why) ? out.why : 'no result'})`, ref);
      }
    } catch (err) {
      log.error(`team delivery failed (${errCode(err)})`, ref);
      outcome = { to: 'failed', reason: 'send_failed' };
    }
    await finish(sendId, delivery.userId, outcome, ref);
    return 'delivered';
  }

  async function drain() {
    const stuck = [];
    while (!stopped && isConnected()) {
      let row;
      try {
        row = await store.oldestActiveSend(reader, stuck);
      } catch (err) {
        log.error(`team send lookup failed (${errCode(err)})`);
        return;
      }
      if (!row) return;
      try {
        if (await deliverNext(row.id) === 'stuck') stuck.push(row.id);
      } catch (err) {
        log.error(`team sender step failed (${errCode(err)})`);
        return;   // the next kick tries again
      }
    }
  }

  function kick() {
    if (stopped) return Promise.resolve();
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        do { again = false; await drain(); } while (again && !stopped);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  return {
    kick,
    async start() {
      if (!stopped) return;
      await recoverInterrupted();
      stopped = false;
      kick();
    },
    // Ends the loop after the delivery in hand. It doesn't wait for it: that delivery may be queued behind a gap or a
    // disconnect in the outbox, which only the WhatsApp service's stop() releases. Await idle() after that.
    stop() { stopped = true; },
    idle: () => (running ? running.catch(() => {}) : Promise.resolve()),
  };
}

module.exports = { createTeamSender };
