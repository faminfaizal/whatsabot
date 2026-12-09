'use strict';
// Team messages, the admin side (feature 003 US3, US4; FR-010 to FR-021; research T2, T4, T5, T9). Delivery itself is
// lib/wa/teamSender.js. Every change commits with its audit record; no message text, team name or personal detail goes
// in a record (ids only).
//
//   preview(teamIds, text)           the recipients and skips, writing nothing (FR-011)
//   confirm(actor, teamIds, text)    limits, then the send and its deliveries in one transaction (research T4, T5)
//   cancel(actor, id)                waiting → cancelled, its waiting deliveries skipped (research T9)
//   expireDue()                      ends sends older than 24 h as incomplete (FR-018); run from the flows' sweep
//   history(page) / get(id) / recipients(id)     reads
//
// actor: { username, ref }. Results: { ok: true, ... } or { ok: false, code, ... } with code 'invalid' | 'too_long' |
// 'no_recipients' | 'too_many' | 'daily_limit' | 'not_found' | 'not_running' | 'unavailable'. A refusal other than
// 'invalid' (a malformed request) and 'unavailable' writes its denied record.

const { hasAccess } = require('./userAccess');
const { newRef } = require('./requestRef');

const MAX_LENGTH = 1000;
const MAX_RECIPIENTS = 300;
const DEFAULT_SENDS_PER_DAY = 10;   // used only until an admin sets the cap on the Settings tab (settings row team_sends_per_day)
const MAX_TEAMS = 50;
const EXPIRY_MS = 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MYT_OFFSET_MS = 8 * 60 * 60_000;   // Malaysia, UTC+8, no daylight saving (research T4)
const NAMES_MAX = 255;
const fail = (code, extra = {}) => ({ ok: false, code, ...extra });
const errCode = err => (err && (err.code || err.name)) || 'unknown';

// 00:00 Malaysia time of the day `nowMs` falls in, as epoch ms.
const dayStart = nowMs => Math.floor((nowMs + MYT_OFFSET_MS) / DAY_MS) * DAY_MS - MYT_OFFSET_MS;

// The text as stored (research T8): control characters other than newline and tab removed, trimmed.
// eslint-disable-next-line no-control-regex
const cleanText = text => text.replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, '').trim();
const length = text => Array.from(text).length;

class Refusal extends Error {
  constructor(code, extra = {}) { super(code); this.code = code; this.extra = extra; }
}

function createTeamSendService({ store, audit, transaction, reader, now = Date.now, log, onConfirmed = () => {} }) {
  const date = () => new Date(now());
  const idList = ids => ids.map(id => `T-${id}`).join(',');

  const record = (tx, event, actor, target, result, detail = null) => audit.append(tx, { request_id: actor.ref,
    actor_type: actor.system ? 'system' : 'admin', actor_id: actor.system ? 'system' : actor.username, event, target, result, detail });

  // Validates the body of preview and confirm: 1 to 50 distinct team ids and a string. → { ids } | null
  function parse(teamIds, text) {
    if (!Array.isArray(teamIds) || !teamIds.length || teamIds.length > MAX_TEAMS || typeof text !== 'string'
      || !teamIds.every(t => Number.isSafeInteger(t) && t > 0)) return null;
    return { ids: [...new Set(teamIds)] };
  }

  // The same grouping for the preview and the send, so the numbers shown are the numbers sent (research T5).
  // → { teams, waiting: [{ userId, teamNames }], noAccess: [userId], optedOut: [userId] } or null when a team is missing
  async function plan(x, ids, nowMs) {
    const found = await store.getTeamsByIds(x, ids);
    if (found.length !== ids.length) return null;
    const names = new Map(found.map(t => [t.id, t.name]));
    const teams = ids.map(id => ({ id, name: names.get(id) }));
    const byUser = new Map();
    for (const r of await store.recipientRows(x, ids)) {
      if (!byUser.has(r.userId)) byUser.set(r.userId, { user: r, member: new Map() });
      byUser.get(r.userId).member.set(r.teamId, r.optedOut);
    }
    const out = { teams, waiting: [], noAccess: [], optedOut: [] };
    for (const [userId, { user, member }] of byUser) {
      if (!user.phone || !hasAccess({ state: user.state, accessExpiresAt: user.accessExpiresAt }, nowMs)) { out.noAccess.push(userId); continue; }
      const active = teams.filter(t => member.has(t.id) && !member.get(t.id)).map(t => t.name);
      if (!active.length) { out.optedOut.push(userId); continue; }
      let joined = '';
      for (const n of active) {
        const next = joined ? `${joined}, ${n}` : n;
        if (next.length > NAMES_MAX) break;
        joined = next;
      }
      out.waiting.push({ userId, teamNames: joined });
    }
    return out;
  }

  const sendLimit = async x => (await store.getSendLimit(x)) || DEFAULT_SENDS_PER_DAY;
  const sendsLeft = async (x, nowMs, limit) => Math.max(0, limit - await store.countSendsSince(x, new Date(dayStart(nowMs))));

  async function preview(teamIds, text) {
    const body = parse(teamIds, text);
    if (!body) return fail('invalid');
    const clean = cleanText(text);
    if (length(clean) > MAX_LENGTH) return fail('too_long');
    try {
      const t = now();
      const p = await plan(reader, body.ids, t);
      if (!p) return fail('invalid');
      const sendsPerDay = await sendLimit(reader);
      return { ok: true, recipients: p.waiting.length, skipped: { noAccess: p.noAccess.length, optedOut: p.optedOut.length },
        estimateSeconds: Math.ceil(p.waiting.length * 2.1),
        limits: { maxRecipients: MAX_RECIPIENTS, sendsPerDay, sendsLeftToday: await sendsLeft(reader, t, sendsPerDay), maxLength: MAX_LENGTH } };
    } catch (err) {
      log.error(`team preview failed (${errCode(err)})`);
      return fail('unavailable');
    }
  }

  // A refusal is recorded as team_message_sent denied, in its own transaction, with the reason and the chosen team ids.
  async function refuse(actor, ids, code, extra = {}) {
    try {
      await transaction(tx => record(tx, 'team_message_sent', actor, null, 'denied',
        { why: code, ...(ids ? { teams: idList(ids) } : {}), ...(extra.recipients !== undefined ? { recipients: extra.recipients } : {}) }));
    } catch (err) {
      log.error(`refused team message not recorded (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
    return fail(code, extra);
  }

  async function confirm(actor, teamIds, text) {
    const body = parse(teamIds, text);
    if (!body) return fail('invalid');
    const clean = cleanText(text);
    if (!clean.length || length(clean) > MAX_LENGTH) return refuse(actor, body.ids, 'too_long');
    try {
      const out = await transaction(async tx => {
        await store.lockGuard(tx);
        const t = now();
        const start = dayStart(t);
        const limit = await sendLimit(tx);
        if (await store.countSendsSince(tx, new Date(start)) >= limit) throw new Refusal('daily_limit', { nextAt: new Date(start + DAY_MS), limit });
        const p = await plan(tx, body.ids, t);
        if (!p) return fail('invalid');
        if (!p.waiting.length) throw new Refusal('no_recipients');
        if (p.waiting.length > MAX_RECIPIENTS) throw new Refusal('too_many', { recipients: p.waiting.length, max: MAX_RECIPIENTS });
        const skipped = p.noAccess.length + p.optedOut.length;
        const deliveries = [
          ...p.waiting.map(w => ({ userId: w.userId, teamNames: w.teamNames, status: 'waiting', reason: null })),
          ...p.noAccess.map(userId => ({ userId, teamNames: '', status: 'skipped', reason: 'no_access' })),
          ...p.optedOut.map(userId => ({ userId, teamNames: '', status: 'skipped', reason: 'opted_out' })),
        ];
        const createdAt = new Date(t);
        const id = await store.insertSend(tx, { sentBy: actor.username, text: clean, teams: p.teams, deliveries,
          recipients: p.waiting.length, skippedAtStart: skipped, createdAt, expiresAt: new Date(t + EXPIRY_MS) });
        await record(tx, 'team_message_sent', actor, `TS-${id}`, 'ok', { teams: idList(body.ids), recipients: p.waiting.length, skipped });
        return { ok: true, id, recipients: p.waiting.length, skipped };
      });
      if (out.ok) onConfirmed();
      return out;
    } catch (err) {
      if (err instanceof Refusal) return refuse(actor, body.ids, err.code, err.extra);
      log.error(`team message not confirmed (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
  }

  async function cancel(actor, id) {
    const target = `TS-${id}`;
    try {
      return await transaction(async tx => {
        const send = await store.getSend(tx, id, { forUpdate: true });
        if (!send) return fail('not_found');
        if (send.status !== 'waiting' && send.status !== 'running') throw new Refusal('not_running');
        await store.setSendStatus(tx, id, 'cancelled', ['waiting', 'running'], date());
        const waiting = await store.skipWaiting(tx, id, 'cancelled', date());
        const counts = await store.deliveryCounts(tx, id);
        await record(tx, 'team_message_cancelled', actor, target, 'ok', { sent: counts.sent, waiting });
        return { ok: true, status: 'cancelled', sent: counts.sent, skipped: counts.skipped };
      });
    } catch (err) {
      if (err instanceof Refusal) {
        try {
          await transaction(tx => record(tx, 'team_message_cancelled', actor, target, 'denied', { why: err.code }));
        } catch (e) {
          log.error(`refused cancel not recorded (${errCode(e)})`, actor.ref);
          return fail('unavailable');
        }
        return fail(err.code);
      }
      log.error(`team message not cancelled (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
  }

  // FR-018: a send still waiting or running 24 h after confirmation ends `incomplete`. Its waiting deliveries fail as expired
  // (each audited), and one left `sending` by a send that never finished is failed as interrupted. → sends ended
  async function expireDue() {
    let ended = 0;
    let due = [];
    try {
      due = await store.expiredSends(reader, date());
    } catch (err) {
      log.error(`team send expiry failed (${errCode(err)})`);
      return 0;
    }
    for (const s of due) {
      const actor = { system: true, ref: newRef('W') };
      try {
        const did = await transaction(async tx => {
          const send = await store.getSend(tx, s.id, { forUpdate: true });
          if (!send || (send.status !== 'waiting' && send.status !== 'running')) return false;
          const fails = [
            ...(await store.sendingDeliveries(tx)).filter(d => d.sendId === s.id).map(d => ({ userId: d.userId, from: 'sending', why: 'interrupted' })),
            ...(await store.waitingDeliveries(tx, s.id)).map(d => ({ userId: d.userId, from: 'waiting', why: 'expired' })),
          ];
          for (const f of fails) {
            await store.setDelivery(tx, s.id, f.userId, { to: 'failed', reason: f.why, from: f.from }, date());
            await record(tx, 'team_message_delivered', actor, `U-${f.userId}`, 'error', { send: `TS-${s.id}`, why: f.why });
          }
          await store.setSendStatus(tx, s.id, 'incomplete', ['waiting', 'running'], date());
          const c = await store.deliveryCounts(tx, s.id);
          await record(tx, 'team_message_ended', actor, `TS-${s.id}`, 'ok', { status: 'incomplete', sent: c.sent, failed: c.failed, skipped: c.skipped });
          return true;
        });
        if (did) { ended += 1; log.info(`team send TS-${s.id} ended incomplete`, actor.ref); }
      } catch (err) {
        log.error(`team send expiry failed (${errCode(err)})`, actor.ref);
      }
    }
    return ended;
  }

  const shape = s => ({ id: s.id, teams: s.teams, sentBy: s.sentBy, createdAt: s.createdAt, endedAt: s.endedAt, status: s.status,
    text: s.text, recipients: s.recipients, counts: s.counts });

  return {
    preview, confirm, cancel, expireDue,
    async history(page = 1) {
      const { rows, total } = await store.listSends(reader, { page });
      return { items: rows.map(shape), total };
    },
    async get(id) {
      const s = await store.getSend(reader, id);
      return s ? shape(s) : null;
    },
    // null when there is no such send
    async recipients(id) {
      if (!await store.getSend(reader, id)) return null;
      return store.deliveriesOfSend(reader, id);
    },
  };
}

module.exports = { createTeamSendService, dayStart, cleanText, MAX_LENGTH, MAX_RECIPIENTS, DEFAULT_SENDS_PER_DAY, EXPIRY_MS };
