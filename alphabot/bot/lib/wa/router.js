'use strict';
// WhatsApp message router (feature 002). Every incoming message goes: pipeline.accept → sender identity → handler.
//   admin-group message → groupHandler(sender, incoming, ref)          (approvals, US2)
//   direct message      → directHandler(sender, user, incoming, ref)   (stranger / user paths, US2 and US4)
// `sender` is resolveSender's result ({ phone, lid, user?, approver? } or { unresolved: true, lid? }); `user` is the
// users row for that number, or null. Each handled message gets a W- ref (research W12) for its log lines and audit
// records. Handler errors are logged by ref only and never reach the sender as text.
//
// Stories add the handlers: createDirectHandler below holds the direct-message paths (US2: strangers; US4 and US5
// extend it). Admin-group messages go to approvals.js.

const { newRef: makeRef } = require('../requestRef');
const { resolveSender } = require('./identity');
const { hasAccess } = require('../userAccess');
const form = require('./registrationForm');
const messages = require('./messages');

function createRouter({ pipeline, lookups, groupHandler = async () => {}, directHandler = async () => {},
                        newRef = () => makeRef('W'), log }) {
  async function handle(incoming) {
    const verdict = pipeline.accept(incoming);
    if (!verdict.ok) return { handled: false, why: verdict.why };
    const ref = newRef();
    try {
      const sender = await resolveSender(incoming, lookups);
      if (incoming.isGroup) {
        await groupHandler(sender, incoming, ref);
      } else {
        const user = sender.unresolved || !sender.phone ? null : (sender.user || await lookups.findUserByPhone(sender.phone));
        await directHandler(sender, user, incoming, ref);
      }
      return { handled: true, ref };
    } catch (err) {
      log.error(`WhatsApp message handling failed (${(err && (err.code || err.name)) || 'unknown'})`, ref);
      return { handled: false, why: 'error', ref };
    }
  }

  return { handle };
}

// Direct messages (contracts/whatsapp.md "Who is who"):
//   unresolved sender           → no reply; one auth_denied (actor '-') per sender per 24 h, else counted (FR-010)
//   active user with access     → STOP / START, LANG EN / LANG BM, MENU and catalog commands (feature 004), else one fixed
//                                 reply per 24 h (FR-034); last seen; a newly seen
//                                 LID is saved (FR-009)
//   suspended user              → the stranger reply, even for JOIN (FR-021, FR-033)
//   no user, revoked or expired → stranger handling: JOIN / DAFTAR → template; a form → registration; else the
//                                 stranger reply once per 24 h (FR-015 to FR-017). JOIN and forms share 3 replies a day.
// Every reply goes to the chat the message came from; at most one reply per message (FR-014).
const LANG = /^[\s*_~]*lang\s+(en|bm)[\s*_~]*$/i;
// Feature 003 (research T6): STOP / BERHENTI / START / MULA with an optional team name, for active users only.
const TEAM_CMD = /^[\s*_~]*(stop|berhenti|start|mula)(?:\s+([^\n]+?))?[\s*_~]*$/i;
const TEAM_NAME_ECHO_MAX = 40;

function createDirectHandler({ registrations, users, store, reader, audit, transaction, throttles, counter, send, now = Date.now, log,
                              teams = null, gateway = null }) {
  // Feature 004: a command's answer, and the friendly text if its file can't be sent.
  const deliverCommand = chatJid => async out => {
    if (!out.reply) return;
    const sent = await send(chatJid, out.reply.text, out.reply.doc ? { doc: out.reply.doc } : undefined);
    if (out.reply.doc && out.attachmentFailed && sent && !sent.ok) {
      const fallback = await out.attachmentFailed();
      await send(chatJid, fallback.text);
    }
  };
  // STOP / START <team> (contracts/whatsapp.md "Opt-out commands"). Help, unknown-team and no-team replies share the
  // teamHelp limit (3 per user per 24 h); beyond it they are only counted. A repeated command is counted, never answered.
  async function teamCommand(user, cmd, reply, key, ref) {
    const stop = /^(stop|berhenti)$/i.test(cmd[1]);
    const name = (cmd[2] || '').trim();
    const helpReply = (kind, text) => {
      counter.count(kind);
      if (throttles.teamHelp(key)) reply(text);
    };
    if (!name) {
      const mine = await teams.teamsOfUser(user);
      if (!mine.length) return helpReply('team_cmd_unknown', messages.staff('teamNone', user.lang));
      return helpReply('team_cmd_help', messages.staff('teamList', user.lang, { teams: mine.map(t => ({ name: t.name, stopped: t.optedOut })) }));
    }
    const out = await teams.setOptOut(user, name, stop, ref);
    if (!out.ok) return reply(messages.staff('error', user.lang, { ref }));
    if (out.result === 'changed') return reply(messages.staff(stop ? 'teamStopped' : 'teamStarted', user.lang, { team: out.team }));
    if (out.result === 'same') { counter.count('team_cmd_same'); return; }
    if (out.result === 'none') return helpReply('team_cmd_unknown', messages.staff('teamNone', user.lang));
    return helpReply('team_cmd_unknown', messages.staff('teamNotMember', user.lang, { name: Array.from(name).slice(0, TEAM_NAME_ECHO_MAX).join('') }));
  }

  return async function direct(sender, user, incoming, ref) {
    const reply = text => send(incoming.chatJid, text).catch(() => {});

    if (sender.unresolved) {
      const key = sender.lid ? `lid:${sender.lid}` : `chat:${incoming.chatJid}`;
      if (!throttles.denied(key)) {
        counter.count('unresolved');
        return;
      }
      try {
        await transaction(tx => audit.append(tx, { request_id: ref, actor_type: 'user', actor_id: '-', event: 'auth_denied',
          target: null, result: 'denied', detail: { why: 'unresolved' } }));
      } catch {
        log.error('unknown sender not recorded', ref);
      }
      log.info('message from a sender with no resolvable number: ignored', ref);
      return;
    }
    const key = sender.phone;
    const strangerReply = kind => {
      counter.count(kind);
      if (throttles.stranger(key)) reply(messages.staff('stranger', 'en'));
    };

    if (user) {
      users.touch(user.id);
      if (sender.lid && !user.lid) await users.saveLid(user, sender.lid);
    }
    if (user && hasAccess(user, now())) {
      const teamCmd = teams ? TEAM_CMD.exec(incoming.text || '') : null;
      if (teamCmd) return teamCommand(user, teamCmd, reply, key, ref);
      const lang = LANG.exec(incoming.text || '');
      if (lang) {
        const to = lang[1].toLowerCase() === 'bm' ? 'ms' : 'en';
        const out = await users.setLang(user, to, ref);
        if (!out.ok) return reply(messages.staff('error', user.lang, { ref }));
        if (!out.changed) { counter.count('lang_same'); return; }
        return reply(messages.staff('langSet', to));
      }
      // Feature 004 (contracts/whatsapp.md "Precedence"): MENU and catalog commands before the notice. A command runs
      // without holding up the next message.
      const kind = gateway ? await gateway.classify(incoming.text || '') : null;
      if (kind === 'command') {
        gateway.dispatch(user, incoming.text || '', deliverCommand(incoming.chatJid));
        return;
      }
      counter.count(kind === 'unknown' ? 'unknown_command' : 'active_user_other');
      if (throttles.notice(key)) reply(messages.staff('userNotice', user.lang, { name: user.name, role: user.roleName }));
      return;
    }
    if (user && user.state === 'suspended') return strangerReply('inactive_user');

    const text = incoming.text || '';
    const kw = form.keyword(text);
    const isForm = !kw && form.isSubmission(text);
    if (!kw && !isForm) return strangerReply(user ? 'inactive_user' : 'stranger');

    if (!throttles.join(key)) {
      counter.count('stranger_join');
      return;
    }
    const pending = await store.getPendingByPhone(reader, sender.phone);
    if (kw) {
      counter.count('stranger_join');
      return reply(pending ? messages.staff('alreadyPending', kw, { ref: pending.ref }) : messages.staff('template', kw));
    }
    const parsed = form.parse(text);
    if (pending) {
      counter.count('stranger_join');
      return reply(messages.staff('alreadyPending', parsed.lang, { ref: pending.ref }));
    }
    if (parsed.problems.length) {
      counter.count('stranger_join');
      return reply(messages.staff('fixFields', parsed.lang, { fields: parsed.problems }));
    }
    const out = await registrations.create(sender, parsed.fields, parsed.lang, ref);
    if (out.ok && out.created) {
      log.info('registration created', ref);
      return reply(messages.staff('pending', parsed.lang, { ref: out.ref }));
    }
    if (out.ok) {
      counter.count('stranger_join');
      return reply(messages.staff('alreadyPending', parsed.lang, { ref: out.ref }));
    }
    if (out.code === 'not_allowed') return strangerReply('inactive_user');
    return reply(messages.staff('error', parsed.lang, { ref }));
  };
}

module.exports = { createRouter, createDirectHandler };
