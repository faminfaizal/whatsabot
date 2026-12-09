'use strict';
// Fake @whiskeysockets/baileys for tests (tasks T005, research W21). No test talks to WhatsApp.
// Shaped after parking-permit's connection.test.js and baileysAdapter.test.js fakes (copied, never required).
//
//   const fb = createFakeBaileys({ groups: { [GROUP]: { subject: 'NOC Admin', participants: [...] } } });
//   const conn = createConnection({ baileys: fb, ... });   // fb has the module's exports
//   fb.latest().emitQr();                                  // a QR round
//   fb.latest().open({ id: '60123456789:1@s.whatsapp.net' });   // paired: writes creds.json with `me`
//   fb.latest().close('connectionReplaced');               // or a numeric status code
//   fb.latest().deliver([fb.textMessage({ from: '60111@s.whatsapp.net', text: 'JOIN' })]);
//   fb.sent                                                 // every sendMessage on every socket
//
// The socket is an EventEmitter under `ev` with the Baileys event names: 'connection.update', 'creds.update',
// 'messages.upsert', 'messages.update'. `end()` and `logout()` only record the call: like real code paths that
// drop the socket first, tests decide which close event (if any) follows.

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// Values as in Baileys 6.7.x (lib/Types/index DisconnectReason).
const DisconnectReason = Object.freeze({
  connectionClosed: 428,
  connectionLost: 408,
  timedOut: 408,
  loggedOut: 401,
  badSession: 500,
  restartRequired: 515,
  multideviceMismatch: 411,
  forbidden: 403,
  unavailableService: 503,
  connectionReplaced: 440,
});

function createFakeBaileys({ groups = {}, version = [2, 3000, 9] } = {}) {
  const sockets = [];
  const sent = [];                  // { jid, content, key } across all sockets, in order
  const settings = { versionOk: true, failSends: false, failError: null, failJids: null };   // failError: what a failing send throws; failJids: a Set of addresses that always fail
  let msgN = 0;
  let qrN = 0;

  // Reads creds.json if present (a linked login), like the real multi-file auth state.
  async function useMultiFileAuthState(folder) {
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'creds.json');
    let creds = {};
    try { creds = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { creds = {}; }
    const state = { creds, keys: {} };
    Object.defineProperty(state, '__folder', { value: folder });
    return {
      state,
      saveCreds: async () => {
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(file, JSON.stringify(state.creds));
      },
    };
  }

  function makeWASocket(opts = {}) {
    const auth = opts.auth || { creds: {} };
    const ev = new EventEmitter();
    const s = {
      ev,
      opts,
      user: auth.creds?.me ? { ...auth.creds.me } : undefined,
      sent: [],
      ended: false,
      loggedOut: false,

      async sendMessage(jid, content) {
        if (s.ended) throw new Error('Connection Closed');
        if (settings.failSends || (settings.failJids && settings.failJids.has(jid))) throw settings.failError || new Error('send failed');
        const key = { id: `3EB0${String(++msgN).padStart(8, '0')}`, remoteJid: jid, fromMe: true };
        const rec = { jid, content, key };
        s.sent.push(rec);
        sent.push(rec);
        return { key, message: { conversation: content?.text ?? '' }, status: 1 };
      },
      async logout() { s.loggedOut = true; s.ended = true; },
      end() { s.ended = true; },
      async groupFetchAllParticipating() {
        const out = {};
        for (const [id, g] of Object.entries(groups)) out[id] = { id, subject: g.subject || '', participants: g.participants || [] };
        return out;
      },
      async groupMetadata(jid) {
        const g = groups[jid];
        if (!g) { const e = new Error('item-not-found'); e.output = { statusCode: 404 }; throw e; }
        return { id: jid, subject: g.subject || '', participants: g.participants || [] };
      },

      // ── test helpers ──
      emitQr(qr = `FAKE-QR-${++qrN}`) { ev.emit('connection.update', { qr }); return qr; },
      // Pairs (if not yet paired) and opens. `user` is the bot's own account: { id, name?, lid? }.
      open(user = { id: '60123456789:1@s.whatsapp.net', name: 'AlphaBot' }) {
        s.user = { ...user };
        if (!auth.creds?.me) {
          auth.creds = auth.creds || {};
          auth.creds.me = { ...user };
          ev.emit('creds.update', { me: auth.creds.me });
        }
        ev.emit('connection.update', { connection: 'open' });
      },
      // `code` is a DisconnectReason name or a numeric status code.
      close(code = 'connectionClosed') {
        const statusCode = typeof code === 'string' ? DisconnectReason[code] : code;
        if (statusCode === undefined) throw new Error(`unknown DisconnectReason ${code}`);
        ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode } } } });
      },
      deliver(messages, type = 'notify') { ev.emit('messages.upsert', { messages, type }); },
    };
    sockets.push(s);
    return s;
  }

  async function fetchLatestWaWebVersion() {
    return settings.versionOk
      ? { version: [...version], isLatest: true }
      : { version: [2, 1, 1], isLatest: false, error: new Error('lookup failed') };
  }

  // A Baileys-shaped incoming text message. `from` is the chat JID; in a group pass `participant`
  // (and optionally `participantPn`); for an @lid direct chat pass `senderPn`. `ts` is in ms.
  // `quoted: { id, participant? }` makes it a WhatsApp reply to that message (extendedTextMessage + contextInfo).
  function textMessage({ id, from, text = '', ts = Date.now(), fromMe = false, participant, participantPn,
                         senderPn, senderLid, pushName, wrap, quoted } = {}) {
    let message = { conversation: text };
    if (quoted) {
      message = { extendedTextMessage: { text, contextInfo: { stanzaId: quoted.id, participant: quoted.participant || undefined,
        quotedMessage: { conversation: quoted.text || '' } } } };
    }
    if (wrap === 'ephemeral') message = { ephemeralMessage: { message } };
    else if (wrap === 'viewOnce') message = { viewOnceMessageV2: { message } };
    else if (wrap === 'extended') message = { extendedTextMessage: { text } };
    const key = { remoteJid: from, fromMe, id: id || `IN${String(++msgN).padStart(10, '0')}` };
    if (participant !== undefined) key.participant = participant;
    if (participantPn !== undefined) key.participantPn = participantPn;
    if (senderPn !== undefined) key.senderPn = senderPn;
    if (senderLid !== undefined) key.senderLid = senderLid;
    return { key, message, messageTimestamp: Math.floor(ts / 1000), pushName };
  }

  return {
    // module exports, as `require('@whiskeysockets/baileys')` gives them
    default: makeWASocket,
    makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestWaWebVersion,
    // test handles
    sockets,
    sent,
    settings,
    groups,
    latest: () => sockets.at(-1),
    textMessage,
  };
}

module.exports = { createFakeBaileys, DisconnectReason };
