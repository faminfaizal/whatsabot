'use strict';
// APPROVE / REJECT in the admin group (feature 002 US2; research W14, W15; FR-025 to FR-030). The COMMAND pattern is
// copied from parking-permit/parkpermit/approvalListener.js.
//
//   APPROVE <ref> [ROLE]     the ref as RG-0042, rg42 or just 42; no role = the default role
//   REJECT <ref> [reason]    the reason is stored, never sent to the registrant (FR-024)
//   or, as a WhatsApp reply to the bot's summary: APPROVE [ROLE] / REJECT [reason] (Min, 2026-12-08; amends W15).
//   The ref then comes from the summary's stored message id (registrations.group_msg_id, migration 005), never from
//   the quoted text, so only the bot's own summaries count. A typed ref that differs from the replied-to one is refused.
//
// The sender must be a picked approver, matched by number first, then LID (lesson 6). A non-approver's command gets no
// reply and one auth_denied (FR-029). Any other admin-group message is counted as group_ignored and nothing else.
// Replies are limited to the FR-030 lines in messages.js.

const messages = require('./messages');
const { refOf } = require('../registrationStore');

const COMMAND = /^\s*[*_~]*\s*(approve|reject)[*_~]*(?=\s|$)([\s\S]*)$/i;
const REF_TOKEN = /^(?:rg-?)?0*(\d{1,9})$/i;
const ROLE_TOKEN = /^[A-Za-z0-9-]{2,20}$/;

const strip = s => String(s || '').replace(/^[*_~]+|[*_~,.:;]+$/g, '');
const safeEcho = s => strip(s).replace(/[^A-Za-z0-9-]/g, '').slice(0, 20);

function normalizeRef(token) {
  const m = REF_TOKEN.exec(strip(token));
  return m ? refOf(Number(m[1])) : null;
}

function createApprovals({ registrations, store, reader, audit, transaction, getAdminGroupJid, send, counter, log }) {
  const reply = text => send(getAdminGroupJid(), text).catch(() => {});

  async function findApprover(sender) {
    if (sender.approver) return sender.approver;
    if (sender.unresolved && !sender.lid) return null;
    return store.matchApprover(reader, getAdminGroupJid(), { phone: sender.phone || null, lid: sender.lid || null });
  }

  async function handle(sender, incoming, ref) {
    const cmd = COMMAND.exec(incoming.text || '');
    if (!cmd) {
      counter.count('group_ignored');
      return;
    }
    const action = cmd[1].toLowerCase();
    const approver = await findApprover(sender);
    if (!approver) {
      try {
        await transaction(tx => audit.append(tx, { request_id: ref, actor_type: 'approver', actor_id: '-', event: 'auth_denied',
          target: null, result: 'denied', detail: { why: 'not_approver' } }));
      } catch {
        log.error('refused group command not recorded', ref);
      }
      log.info('group command from someone who is not an approver: ignored', ref);
      return;
    }

    const actor = { type: 'approver', id: `AP-${approver.id}` };
    const rest = cmd[2].trim();
    const first = rest.split(/\s+/)[0] || '';
    let after = rest.slice(first.length).replace(/^\s*[-–—:,]\s*/, '').trim();
    let regRef = normalizeRef(first);
    const event = action === 'approve' ? 'user_approved' : 'user_rejected';
    const refuse = async detail => {
      try {
        await transaction(tx => audit.append(tx, { request_id: ref, actor_type: 'approver', actor_id: actor.id, event,
          target: null, result: 'denied', detail: { via: 'group', ...detail } }));
      } catch {
        log.error('refused group command not recorded', ref);
      }
    };

    // A reply to one of the bot's summaries: the ref comes from that summary.
    if (incoming.quotedId) {
      const quoted = await store.getRegistrationByGroupMsgId(reader, incoming.quotedId);
      if (quoted && regRef && regRef !== quoted.ref) {
        await refuse({});
        reply(messages.group('refMismatch', { quoted: quoted.ref, typed: regRef }));
        return;
      }
      if (quoted && !regRef) {
        regRef = quoted.ref;
        after = rest.replace(/^\s*[-–—:,]\s*/, '').trim();   // the whole rest is the role or the reason
      }
      if (!quoted && !regRef) {
        await refuse({ why: 'not_found' });
        reply(messages.group('notASummary'));
        return;
      }
    }

    if (!regRef) {
      // No ref we can read: refused as not found, with no target (the typed text is never stored).
      try {
        await transaction(tx => audit.append(tx, { request_id: ref, actor_type: 'approver', actor_id: actor.id, event,
          target: null, result: 'denied', detail: { via: 'group', why: 'not_found' } }));
      } catch {
        log.error('refused group command not recorded', ref);
      }
      reply(messages.group('notFound', { ref: safeEcho(first) || '(no ref)' }));
      return;
    }

    let out;
    if (action === 'approve') {
      const roleTok = strip(after.split(/\s+/)[0] || '');
      const roleName = roleTok ? (ROLE_TOKEN.test(roleTok) ? roleTok.toUpperCase() : `!${safeEcho(roleTok) || '?'}`) : null;
      out = await registrations.decide(regRef, 'approve', actor, 'group', { roleName }, ref);
      if (!out.ok && out.code === 'role_refused' && !out.role) out.role = roleName;
    } else {
      out = await registrations.decide(regRef, 'reject', actor, 'group', { reason: after }, ref);
    }

    if (out.ok) {
      reply(out.status === 'approved'
        ? messages.group('approved', { ref: regRef, role: out.role })
        : messages.group('rejected', { ref: regRef }));
    } else if (out.code === 'not_found') {
      reply(messages.group('notFound', { ref: regRef }));
    } else if (out.code === 'role_refused') {
      reply(messages.group('roleRefused', { role: safeEcho(out.role) || '?' }));
    } else if (out.code === 'already_decided') {
      reply(messages.group('already', { ref: regRef, status: out.status || 'decided' }));
    }
    // 'unavailable': already logged by the service; nothing is posted (FR-030 allows only the lines above).
  }

  return { handle };
}

module.exports = { createApprovals, normalizeRef, COMMAND };
