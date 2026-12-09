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
const { createCatalogView } = require('../gateway/catalogView');
const { createExecutor } = require('../gateway/executor');
const { createRateLimiter } = require('../gateway/ratelimit');
const { createCommandService } = require('../gateway/commandService');
const { createCatalogService } = require('../gateway/catalogService');
const { redactText } = require('../gateway/redact');
const { createUpstreamHealth } = require('../monitor/upstreamHealth');

const SWEEP_MS = 60_000;

function attachRegistrationFlows({ wa, store, audit, transaction, reader, now = Date.now, log,
                                   setTimer = setTimeout, clearTimer = clearTimeout, sweepMs = SWEEP_MS,
                                   teamStore = null, redact = redactText, catalogStore = null, fetchImpl = undefined }) {
  // Constitution II: every text the bot sends passes redactText, whoever builds it (research G8).
  const send = (jid, text, opts) => wa.send(jid, redact(text), opts);
  const throttles = createThrottles({ now });
  const counter = createMsgCounter({ now, setTimer, clearTimer, log });
  const registrations = createRegistrationService({ store, audit, transaction, reader, now, log,
    send, isConnected: () => wa.isConnected(), getAdminGroupJid: () => wa.adminGroupJid() });
  const approvals = createApprovals({ registrations, store, reader, audit, transaction, counter, log,
    getAdminGroupJid: () => wa.adminGroupJid(), send });
  const users = createUserService({ store, audit, transaction, reader, now, log, setTimer, clearTimer });
  // Feature 003: teams, team messages and the sender that delivers them.
  let teams = null;
  let teamSends = null;
  let sender = null;
  if (teamStore) {
    sender = createTeamSender({ store: teamStore, userStore: store, audit, transaction, reader, now, log, redact,
      send, isConnected: () => wa.isConnected() });
    teams = createTeamService({ store: teamStore, userStore: store, audit, transaction, reader, now, log });
    teamSends = createTeamSendService({ store: teamStore, audit, transaction, reader, now, log, onConfirmed: () => { sender.kick(); } });
  }
  // Feature 004: the command gateway, when a catalog store is given.
  let view = null;
  let executor = null;
  let limiter = null;
  let gateway = null;
  let catalog = null;
  let health = null;
  if (catalogStore) {
    view = createCatalogView({ store: catalogStore, reader, now });
    executor = createExecutor({ fetchImpl, now, setTimer, clearTimer });
    limiter = createRateLimiter({ store: catalogStore, reader, now });
    gateway = createCommandService({ view, executor, limiter, audit, transaction, counter, now, log });
    catalog = createCatalogService({ store: catalogStore, view, audit, transaction, reader, now, log, executor });
    // Feature 005: upstream health checks, driven only by Overview requests; their daily summary is written with the others.
    health = createUpstreamHealth({ view, executor, audit, transaction, newRef, now, log, setTimer, clearTimer });
  }
  const direct = createDirectHandler({ registrations, users, store, reader, audit, transaction, throttles, counter, now, log, teams,
    gateway, send });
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
    if (gateway) { executor.sweep(); limiter.sweep(); gateway.sweep(); }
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
    view, executor, limiter, gateway, catalog, send, health,
    // After wa.stop(): waits for the team sender's last step (which the stopped outbox lets finish).
    idle: () => Promise.all([sender ? sender.idle() : null, gateway ? gateway.idle() : null]),
    start() {
      if (!stopped) return;
      stopped = false;
      users.start();
      counter.start(writeSummary);
      if (health) health.start(health.writeSummary);   // the same 00:00 UTC run as the message summaries (constitution v1.3.0)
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
      if (health) {
        health.stop();
        await health.flush(health.writeSummary);
      }
    },
  };
}

module.exports = { attachRegistrationFlows };
