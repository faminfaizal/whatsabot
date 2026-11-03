// applicantCommands.js — applicants DM the bot to check or withdraw their own requests
//
//   STATUS            lists their recent requests        STATUS 42 / STATUS PP-0042   one request
//   CANCEL            withdraws their only pending one   CANCEL 42                   a specific one
//
// Only the applicant's own requests are visible (matched by their WhatsApp id), and only while their
// details still exist: after a request is finished and purged there is nothing left to show.
//
// Usage (permitWorkflow.js):  chain after intake:  (await intake.handle(m)) || (await commands.handle(m))
'use strict';

const { createLimiter } = require('./limiter');
const { formatCarReg, formatDate } = require('./intake');
const { formatDateTimeMYT } = require('./adminGroup');

const COMMAND = /^\s*[*_~]*\s*(status|cancel)[*_~]*(?=\s|$)([^\n]*)/i;
const MAX_PER_MINUTE = 10;

const shortNo = ref => ref.replace(/^PP-/, '');
const period = r => (r.permit_start === r.permit_end ? formatDate(r.permit_start) : `${formatDate(r.permit_start)} – ${formatDate(r.permit_end)}`);

const line = r => {
  const head = `*${r.ref_no}* · ${formatCarReg(r.car_reg)} · ${period(r)}`;
  switch (r.status) {
    case 'PENDING': return `${head}\n⏳ Waiting for a decision (expires ${formatDateTimeMYT(r.expires_at)}). Send *CANCEL ${shortNo(r.ref_no)}* to withdraw it.`;
    case 'APPROVED': return `${head}\n✅ Approved. Your letter was sent to this chat.`;
    case 'REJECTED': return `${head}\n❌ Not approved${r.reject_reason ? `. Reason: ${r.reject_reason}` : '.'}`;
    case 'EXPIRED': return `${head}\n⌛ Expired without a decision. Send *PERMIT* to apply again.`;
    case 'CANCELLED': return `${head}\n🚫 Cancelled.`;
    default: return head;
  }
};

const MSG = {
  none: 'You have no permit requests on record. Requests are only kept for a short time after they are decided. Send *PERMIT* to apply.',
  notFound: ref => `We couldn’t find a request *${ref}* for this number.`,
  noPending: 'You have no pending request to cancel. Send *STATUS* to see your requests.',
  which: refs => `You have ${refs.length} pending requests (${refs.join(', ')}). Send *CANCEL* and the number, e.g. *CANCEL ${shortNo(refs[0])}*.`,
  cancelled: ref => `🚫 Your request *${ref}* has been cancelled. Send *PERMIT* if you want to apply again.`,
  notPending: (ref, status) => `*${ref}* can’t be cancelled because it is already ${status.toLowerCase()}.`,
  failed: 'Sorry, something went wrong. Please try again later.',
};

function createApplicantCommands({ approvals, send, onCancelled = async () => {}, now = Date.now, log = console }) {
  const perMinute = createLimiter({ windowMs: 60_000, now });

  // Returns true if the message was a STATUS / CANCEL DM (handled), else false.
  async function handle(msg) {
    const from = msg && msg.from;
    if (!from || msg.fromMe || from.endsWith('@g.us') || from === 'status@broadcast') return false;
    const m = String(msg.body || '').match(COMMAND);
    if (!m) return false;

    if (perMinute.count(from) >= MAX_PER_MINUTE) return true;   // flood: ignore silently
    perMinute.add(from);

    const action = m[1].toLowerCase();
    const arg = m[2].trim().split(/\s+/)[0] || '';
    const ref = arg ? approvals.normalizeRef(arg.replace(/[,.:;*_~]+$/, '')) : null;
    try {
      if (arg && !ref) { await send(from, MSG.notFound(arg)); return true; }

      if (action === 'status') {
        const mine = approvals.listByClient(from, 5);
        const rows = ref ? mine.filter(r => r.ref_no === ref) : mine;
        if (ref && !rows.length) await send(from, MSG.notFound(ref));
        else if (!rows.length) await send(from, MSG.none);
        else await send(from, rows.map(line).join('\n\n'));
        return true;
      }

      // CANCEL
      let target = ref;
      if (!target) {
        const pending = approvals.listByClient(from, 20).filter(r => r.status === 'PENDING');
        if (!pending.length) { await send(from, MSG.noPending); return true; }
        if (pending.length > 1) { await send(from, MSG.which(pending.map(r => r.ref_no))); return true; }
        target = pending[0].ref_no;
      }
      const res = approvals.cancel(target, from);
      if (!res.ok) await send(from, res.reason === 'not_found' ? MSG.notFound(target) : MSG.notPending(target, res.status));
      else {
        await send(from, MSG.cancelled(target));
        try { await onCancelled(target); } catch (e) { log.error(`[permit] after cancel of ${target}:`, e.message); }
      }
      return true;
    } catch (e) {
      log.error('[permit] applicant command failed:', e.message);   // no message text, no PII
      try { await send(from, MSG.failed); } catch { /* nothing more to do */ }
      return true;
    }
  }

  return { handle };
}

module.exports = { createApplicantCommands };
