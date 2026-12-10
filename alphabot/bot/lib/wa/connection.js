'use strict';
// Keeps AlphaBot's one WhatsApp number connected (Baileys). Copied from parking-permit/parkpermit/connection.js
// and adapted (feature 002 T025, research W2):
//   - everything is injected (baileys, logger, log, clock, timers, authDir); no deps.js
//   - statuses: not_linked, waiting_for_scan, connected, reconnecting, logged_out, replaced, refused, each with `since`
//   - status() gives the masked number only; the QR stays raw text in memory for SVG rendering and is never logged
//   - hooks: onLinked(actor) when a pairing opens; onUnlinked(actor, reason) when WhatsApp stops the login
//     (loggedOut → 'logged_out', connectionReplaced → 'replaced', forbidden → 'refused'), always with actor 'system'.
//     An admin's unlink() is audited by the caller (waService)
//   - the auth folder is deleted only through safeRemove(): an absolute path strictly inside authRoot (lesson 5)
//   - logging through log.js: fixed texts, masked number, no QR, no error messages
//
// Kept from parking-permit: reconnect forever with back-off (5 s → 5 min) while linked; stop after 3 unscanned QR
// rounds; no reconnect on connectionReplaced; the live WhatsApp Web version lookup with a fallback; the resend cache.

const fs = require('node:fs');
const path = require('node:path');
const { createSentCache } = require('./sentCache');
const { maskPhone } = require('../log');

const MAX_BACKOFF_MS = 5 * 60_000;
const MAX_QR_ROUNDS = 3;
const QR_RETRY_MS = 2000;
const VERSION_TIMEOUT_MS = 5000;
const FALLBACK_VERSION = [2, 3000, 1015901307];
const FORBIDDEN = 403;

// Fixed explanations shown on the dashboard; never a raw error (contracts/admin-api.md "WhatsApp link").
const STATUS_MESSAGES = Object.freeze({
  qr_timeout: 'The QR code was not scanned in time. Select Link to try again.',
  unreachable: 'Could not reach WhatsApp, so no QR code was shown. Check the server\'s internet access, then select Link to try again.',
  logged_out: 'The bot was logged out from the phone. Link it again.',
  replaced: 'Another session took over this WhatsApp login. Stop it, then link again.',
  refused: 'WhatsApp refused this number (it may be banned or restricted). Check the phone, then link again.',
});

// Deletes `dir` only when it is an absolute path strictly inside `root` (parking-permit lesson 5: never rm a path
// that could be empty or point elsewhere). → true when it removed something.
function safeRemove(dir, root) {
  if (typeof dir !== 'string' || typeof root !== 'string' || !dir || !root) return false;
  if (!path.isAbsolute(dir) || !path.isAbsolute(root)) return false;
  const d = path.resolve(dir);
  const r = path.resolve(root);
  if (d === r || !d.startsWith(r + path.sep)) return false;
  fs.rmSync(d, { recursive: true, force: true });
  return true;
}

function createConnection({ authDir, authRoot = '/data', baileys, logger, log, now = Date.now,
                            setTimer = setTimeout, clearTimer = clearTimeout,
                            onLinked = () => {}, onUnlinked = () => {}, onOpen = () => {}, onClose = () => {},
                            onMessages = () => {}, browser = ['AlphaBot', 'Chrome', '1.0.0'] }) {
  const makeWASocket = baileys.default || baileys.makeWASocket;
  const { useMultiFileAuthState, DisconnectReason, fetchLatestWaWebVersion } = baileys;

  let sock = null;
  let status = 'not_linked';
  let since = now();
  let message = null;
  let qrText = null;
  let me = null;          // { phone } once open
  let attempts = 0;
  let qrRounds = 0;
  let qrSeen = false;     // a QR arrived during this pairing; false at the give-up means WhatsApp was never reached
  let timer = null;
  let stopped = true;
  let lastGoodVersion = null;
  let pairing = null;     // { actor, ref } from pair() until the link opens or pairing gives up
  const sentCache = createSentCache({ ttlMs: 60 * 60_000 });   // message text holds PII: an hour at most

  function setStatus(next, msg = null) {
    if (next !== status) since = now();
    status = next;
    message = msg;
  }

  const isLinked = () => {
    try { return Boolean(JSON.parse(fs.readFileSync(path.join(authDir, 'creds.json'), 'utf8')).me); } catch { return false; }
  };

  async function latestVersion() {
    let t;
    try {
      const r = await Promise.race([
        fetchLatestWaWebVersion({ timeout: VERSION_TIMEOUT_MS }),
        new Promise((_, rej) => { t = setTimer(() => rej(new Error('timeout')), VERSION_TIMEOUT_MS); }),
      ]);
      if (!r || !r.isLatest || !Array.isArray(r.version) || r.version.length !== 3
        || !r.version.every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('invalid');
      lastGoodVersion = r.version;
      return r.version;
    } catch {
      log.warn(`WhatsApp Web version lookup failed; using ${lastGoodVersion ? 'the last good' : 'the built-in'} version`);
      return lastGoodVersion || FALLBACK_VERSION;
    } finally {
      clearTimer(t);
    }
  }

  function schedule(ms) {
    clearTimer(timer);
    timer = setTimer(connect, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  async function connect() {
    if (stopped || sock) return;
    qrText = null;
    try {
      fs.mkdirSync(authDir, { recursive: true });
      const { state: auth, saveCreds } = await useMultiFileAuthState(authDir);
      if (stopped || sock) return;
      const s = makeWASocket({
        ...sentCache.socketOptions,
        version: await latestVersion(), auth, logger, browser,
        syncFullHistory: false, markOnlineOnConnect: false, connectTimeoutMs: 60_000,
      });
      if (stopped) { try { s.end(undefined); } catch { /* already closed */ } return; }
      // Every send goes through here, so it can be resent if the recipient can't decrypt it.
      const send = s.sendMessage.bind(s);
      s.sendMessage = async (jid, content, ...rest) => {
        const sent = await send(jid, content, ...rest);
        sentCache.remember(sent);
        return sent;
      };
      sock = s;
      s.ev.on('creds.update', saveCreds);
      s.ev.on('messages.upsert', e => { if (sock === s) onMessages(e); });
      s.ev.on('connection.update', u => { handleUpdate(s, u).catch(() => log.error('WhatsApp connection update failed')); });
    } catch (err) {
      log.error(`WhatsApp connect failed (${(err && (err.code || err.name)) || 'unknown'})`);
      sock = null;
      retry();
    }
  }

  async function handleUpdate(s, { connection, lastDisconnect, qr }) {
    if (sock !== s) return;   // an old socket's late event
    if (qr) {
      qrText = qr;
      qrSeen = true;
      setStatus('waiting_for_scan');
    }
    if (connection === 'open') {
      qrText = null;
      attempts = 0;
      qrRounds = 0;
      const raw = (s.user && s.user.id) || '';
      me = { phone: raw.split(':')[0].split('@')[0] };
      setStatus('connected');
      log.info(`WhatsApp connected as ${maskPhone(`+${me.phone}`)}`);
      const p = pairing;
      pairing = null;
      if (p) await safely('onLinked', () => onLinked(p.actor, p.ref));
      await safely('onOpen', () => onOpen());
    }
    if (connection === 'close') {
      const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
        ? lastDisconnect.error.output.statusCode : undefined;
      const wasOpen = status === 'connected';
      sock = null;
      qrText = null;
      if (wasOpen) await safely('onClose', () => onClose());
      log.warn(`WhatsApp disconnected (code ${Number.isSafeInteger(code) ? code : 'none'})`);

      if (code === DisconnectReason.loggedOut) {
        sentCache.clear();
        safeRemove(authDir, authRoot);
        me = null;
        pairing = null;
        setStatus('logged_out', STATUS_MESSAGES.logged_out);
        await safely('onUnlinked', () => onUnlinked('system', 'logged_out'));
        return;
      }
      if (code === DisconnectReason.connectionReplaced) {
        pairing = null;
        setStatus('replaced', STATUS_MESSAGES.replaced);
        await safely('onUnlinked', () => onUnlinked('system', 'replaced'));
        return;
      }
      if (code === (DisconnectReason.forbidden || FORBIDDEN)) {
        pairing = null;
        setStatus('refused', STATUS_MESSAGES.refused);
        await safely('onUnlinked', () => onUnlinked('system', 'refused'));
        return;
      }
      if (code === DisconnectReason.restartRequired) return schedule(0);   // normal right after pairing
      retry();
    }
  }

  async function safely(name, fn) {
    try { await fn(); } catch { log.error(`WhatsApp ${name} hook failed`); }
  }

  function retry() {
    if (stopped) return;
    if (!isLinked()) {
      // Pairing in progress: each QR round lasts about a minute; stop after a few.
      if (++qrRounds >= MAX_QR_ROUNDS) {
        qrRounds = 0;
        pairing = null;
        if (qrSeen) {
          setStatus('not_linked', STATUS_MESSAGES.qr_timeout);
          log.info('WhatsApp pairing stopped: QR not scanned in time');
        } else {
          setStatus('not_linked', STATUS_MESSAGES.unreachable);
          log.info('WhatsApp pairing stopped: WhatsApp could not be reached');
        }
        qrSeen = false;
        return;
      }
      setStatus('waiting_for_scan');
      return schedule(QR_RETRY_MS);
    }
    attempts++;
    setStatus('reconnecting');
    const delay = Math.min(5000 * 2 ** (attempts - 1), MAX_BACKOFF_MS);
    log.info(`WhatsApp reconnecting in ${Math.round(delay / 1000)}s (attempt ${attempts})`);
    schedule(delay);
  }

  return {
    // On boot: reconnect when already linked; otherwise wait for an admin to pair.
    start() {
      stopped = false;
      if (isLinked()) {
        setStatus('reconnecting');
        connect();
      } else {
        setStatus('not_linked');
        log.info('WhatsApp not linked yet: link it from the dashboard');
      }
    },
    // An admin asked to link: produce QR codes. `actor` (the admin's username) and `ref` are kept until the link
    // opens, for wa_linked. A restart mid-pairing forgets them.
    pair(actor, ref = null) {
      stopped = false;
      qrRounds = 0;
      qrSeen = false;
      pairing = { actor, ref };
      setStatus('waiting_for_scan');
      if (!sock) { clearTimer(timer); connect(); }
    },
    async stop() {
      stopped = true;
      clearTimer(timer);
      const s = sock;
      sock = null;
      if (s) { try { s.end(undefined); } catch { /* already closed */ } }
    },
    // Unlinks from the dashboard. The socket is dropped first, so the close event logout causes is ignored.
    async unlink() {
      clearTimer(timer);
      const s = sock;
      sock = null;
      pairing = null;
      if (s) { try { await s.logout(); } catch { /* already gone */ } }
      sentCache.clear();
      safeRemove(authDir, authRoot);
      me = null;
      qrText = null;
      setStatus('not_linked');
      log.info('WhatsApp unlinked from the dashboard');
    },
    getSocket: () => (status === 'connected' ? sock : null),
    isConnected: () => status === 'connected' && Boolean(sock),
    qrText: () => (status === 'waiting_for_scan' ? qrText : null),
    status: () => ({
      status,
      since: new Date(since).toISOString(),
      number: status === 'connected' && me && me.phone ? maskPhone(`+${me.phone}`) : null,
      message,
    }),
  };
}

module.exports = { createConnection, safeRemove, STATUS_MESSAGES };
