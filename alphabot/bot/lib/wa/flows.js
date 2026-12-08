'use strict';
// Wires the registration flows onto the WhatsApp service (feature 002 T036): the direct-message handler, the
// admin-group approvals, the throttles, the daily message counter, and the sweeps (expiry, outcome messages,
// unposted summaries) every minute and each time the connection opens. Sweeps never overlap: a sweep asked for while
// one runs is merged into it, and the next timer tick catches anything it missed.
//
//   const flows = attachRegistrationFlows({ wa, store, audit, transaction, reader, log, teamStore });
//   flows.start(); ... await flows.stop();
//
// Feature 003: with a `teamStore`, the same wiring also builds the team services, the team sender (its loop starts with
// the flows and is kicked on connect, on a confirmed send and on every sweep) and the STOP / START commands.

const { createRegistrationService } = require('../registrationService');
const { createUserService } = require('../userService');
const { createApprovals } = require('./approvals');
const { createDirectHandler } = require('./router');
const { createThrottles } = require('./throttles');
const { createMsgCounter } = require('./msgCounter');
const { createGroupMembers } = require('./groupMembers');
const { createTeamService } = require('../teamService');
const { createTeamSendService } = require('../teamSendService');
const { createTeamSender } = require('./teamSender');
const { newRef } = require('../requestRef');

const SWEEP_MS = 60_000;

function attachRegistrationFlows({ wa, store, audit, transaction, reader, now = Date.now, log,
                                   setTimer = setTimeout, clearTimer = clearTimeout, sweepMs = SWEEP_MS,
                                   teamStore = null, redact = text => text }) {
  const throttles = createThrottles({ now });
  const counter = createMsgCounter({ now, setTimer, clearTimer, log });
  const registrations = createRegistrationService({ store, audit, transaction, reader, now, log,
    send: (jid, text) => wa.send(jid, text), isConnected: () => wa.isConnected(), getAdminGroupJid: () => wa.adminGroupJid() });
  const approvals = createApprovals({ registrations, store, reader, audit, transaction, counter, log,
    getAdminGroupJid: () => wa.adminGroupJid(), send: (jid, text) => wa.send(jid, text) });
  const users = createUserService({ store, audit, transaction, reader, now, log, setTimer, clearTimer });
  // Feature 003: teams, team messages and the sender that delivers them.
  let teams = null;
  let teamSends = null;
  let sender = null;
  if (teamStore) {
    sender = createTeamSender({ store: teamStore, userStore: store, audit, transaction, reader, now, log, redact,
      send: (jid, text, opts) => wa.send(jid, text, opts), isConnected: () => wa.isConnected() });
    teams = createTeamService({ store: teamStore, userStore: store, audit, transaction, reader, now, log });
    teamSends = createTeamSendService({ store: teamStore, audit, transaction, reader, now, log, onConfirmed: () => { sender.kick(); } });
  }
  const direct = createDirectHandler({ registrations, users, store, reader, audit, transaction, throttles, counter, now, log, teams,
    send: (jid, text) => wa.send(jid, text) });
  const members = createGroupMembers({ now });
  // Admin-group messages: learn the sender's number for the approver picker (W14), then approvals.
  const group = async (sender, incoming, ref) => {
    members.learn(incoming, sender);
    return approvals.handle(sender, incoming, ref);
  };
  wa.setHandlers({ group, direct });

  // The daily msg_summary records (research W7): one per non-zero kind, at 00:00 UTC and on stop.
  const writeSummary = detail => transaction(tx => audit.append(tx, { request_id: newRef('W'), actor_type: 'system',
    actor_id: 'system', event: 'msg_summary', target: null, result: 'ok', detail }));

  let running = null;
  async function run() {
    try { await registrations.expireDue(); } catch { log.error('expiry sweep failed'); }
    try { await registrations.notifySweep(); } catch { log.error('outcome sweep failed'); }
    try { await registrations.postUnposted(); } catch { log.error('summary sweep failed'); }
    if (teamSends) {
      try { await teamSends.expireDue(); } catch { log.error('team send sweep failed'); }
      sender.kick();   // not awaited: a long send must not hold the sweep
    }
  }
  const sweep = () => {
    if (!running) running = run().finally(() => { running = null; });
    return running;
  };
  wa.onConnected(() => { sweep(); });   // not awaited: the connection handler must not wait on paced sends

  let timer = null;
  let stopped = true;
  function tick() {
    timer = setTimer(async () => {
      if (stopped) return;
      await sweep();
      if (!stopped) tick();
    }, sweepMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  return {
    registrations, users, approvals, direct, members, throttles, counter, sweep, teams, teamSends, sender,
    // After wa.stop(): waits for the team sender's last step (which the stopped outbox lets finish).
    idle: () => (sender ? sender.idle() : Promise.resolve()),
    start() {
      if (!stopped) return;
      stopped = false;
      users.start();
      counter.start(writeSummary);
      if (sender) sender.start().catch(() => { log.error('team sender did not start'); });
      tick();
    },
    async stop() {
      stopped = true;
      clearTimer(timer);
      timer = null;
      if (running) await running.catch(() => {});
      if (sender) sender.stop();   // its loop ends once the WhatsApp service releases the outbox; see idle()
      await users.stop();
      counter.stop();
      await counter.flush(writeSummary);   // SIGTERM: the day's counts so far are written, not lost
    },
  };
}

module.exports = { attachRegistrationFlows };
