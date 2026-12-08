'use strict';
// A linked WhatsApp service with the registration flows on the in-memory fakes, for the feature 002 functional
// tests. Messages go in through the fake socket (adapter → pipeline → router → handlers), replies come out through
// the paced outbox into fb.sent. Clock and timers are fake: `drain()` lets paced sends and sweeps run.
//
//   const h = await waHarness(t, { approvers: [{ phone: '60199998888', displayName: 'Ali' }] });
//   await h.dm(STRANGER, 'JOIN');            h.to(STRANGER) → texts sent to that number
//   await h.group(APPROVER, 'APPROVE 1');    h.toGroup()    → texts sent to the admin group
//
// Feature 003: the flows also get an in-memory team store (`h.teams`, test/helpers/fakeTeamStore.js), so the team
// services, the team sender and STOP / START run on it. h.teamSends() lists the sends; h.deliveriesOf(sendId) their rows.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const QRCode = require('qrcode');
const { createWaService } = require('../../lib/waService');
const { attachRegistrationFlows } = require('../../lib/wa/flows');
const { createFakeBaileys } = require('../fixtures/fakeBaileys');
const { createFakeEnv } = require('./fakeEnv');
const { createFakeRegistrationStore } = require('./fakeRegistrationStore');
const { createFakeTeamStore } = require('./fakeTeamStore');
const { captureLog } = require('./captureLog');
const { fakeClock } = require('./clock');
const { fakeTimers, settle } = require('./fakeTimers');

const GROUP = '120363041234567890@g.us';
const BOT = { id: '60123450000:1@s.whatsapp.net', name: 'AlphaBot' };
const jid = phone => (phone.includes('@') ? phone : `${phone}@s.whatsapp.net`);

async function waHarness(t, { group = GROUP, approvers = [], groups = null, teamStore = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alphabot-h-'));
  const fb = createFakeBaileys({ groups: groups || { [GROUP]: { subject: 'NOC Admin', participants: [] } } });
  const env = createFakeEnv();
  const store = createFakeRegistrationStore();
  const teams = teamStore || createFakeTeamStore(store);
  const cap = captureLog();
  const clock = fakeClock();
  const timers = fakeTimers(clock);
  const date = () => new Date(clock.now());

  // Transactions roll back the registration store as well as the admin store. They run one at a time, as MySQL's row
  // locks would make racing decisions do: a rollback restores a snapshot, which must never undo another commit.
  let failNextTx = false;
  let queue = Promise.resolve();
  const runTx = async fn => {
    const snap = store.snapshot();
    const teamSnap = teams.snapshot();
    try {
      return await env.transaction(async tx => {
        const out = await fn(tx);
        if (failNextTx) { failNextTx = false; throw Object.assign(new Error('forced failure'), { code: 'FORCED' }); }
        return out;
      });
    } catch (err) {
      store.restore(snap);
      teams.restore(teamSnap);
      throw err;
    }
  };
  const transaction = fn => {
    const result = queue.then(() => runTx(fn));
    queue = result.catch(() => {});
    return result;
  };

  if (group) await store.setRegSetting(null, 'adminGroupJid', group);
  const approverIds = [];
  for (const a of approvers) {
    approverIds.push(await store.addApprover(null, { groupJid: group, phone: a.phone || null, lid: a.lid || null,
      displayName: a.displayName || 'Approver', addedBy: 'owner' }, date()));
  }

  const common = { now: clock.now, setTimer: timers.setTimer, clearTimer: timers.clearTimer, log: cap.log };
  const wa = createWaService({ authDir: path.join(root, 'auth'), authRoot: root, baileys: fb, qrcode: QRCode,
    logger: {}, audit: env.audit, transaction, store, reader: null, ...common });
  const flows = attachRegistrationFlows({ wa, store, audit: env.audit, transaction, reader: null, teamStore: teams, ...common });
  wa.start();
  flows.start();
  await settle();
  await wa.link({ username: 'siti' }, 'A-AAAAAA');
  await settle();
  // The fake clock's time of every send, in step with fb.sent (the pacing tests read the gaps).
  const sentAt = [];
  const socket = fb.latest();
  const realSend = socket.sendMessage;
  socket.sendMessage = async (to, content) => { const out = await realSend(to, content); sentAt.push(clock.now()); return out; };
  socket.open(BOT);
  await settle();
  await timers.runFor(1000);
  env.records.length = 0;

  t.after(async () => {
    await flows.stop();
    await wa.stop();
    await flows.idle();   // the team sender's last step, released by the stopped outbox
    fs.rmSync(root, { recursive: true, force: true });
  });

  const drain = (ms = 10_000) => timers.runFor(ms);
  const deliver = async (m, ms) => { fb.latest().deliver([m]); await drain(ms); };
  const texts = filter => fb.sent.filter(filter).map(s => s.content.text);

  return {
    fb, env, store, teams, cap, clock, sentAt, timers, wa, flows, approverIds, GROUP: group, transaction,
    date, drain, settle,
    failNextTransaction() { failNextTx = true; },
    // A direct message from `from` (digits or a JID). extra: senderPn, id, ts, ...
    dm: (from, text, extra = {}, ms) => deliver(fb.textMessage({ from: jid(from), text, ts: clock.now(), ...extra }), ms),
    // An admin-group message from `participant` (digits or a JID).
    group: (participant, text, extra = {}, ms) =>
      deliver(fb.textMessage({ from: group, participant: jid(participant), text, ts: clock.now(), ...extra }), ms),
    deliverRaw: (m, ms) => deliver(m, ms),
    to: phone => texts(s => s.jid === jid(phone)),
    toGroup: () => texts(s => s.jid === group),
    sentCount: () => fb.sent.length,
    teamSends: () => [...teams._db().sends.values()],
    deliveriesOf: sendId => [...teams._db().deliveries.values()].filter(d => d.sendId === sendId).sort((a, b) => a.userId - b.userId),
    events: name => env.records.filter(r => r.event === name),
  };
}

module.exports = { waHarness, GROUP, BOT };
