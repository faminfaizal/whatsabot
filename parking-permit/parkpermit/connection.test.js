'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createConnection } = require('./connection');

const tick = () => new Promise(r => setTimeout(r, 20));
const quiet = { log() {}, warn() {}, error() {} };
const A = '60111@s.whatsapp.net';

function setup(t) {
  const socks = [];
  const live = { ok: true };
  let n = 0;
  const baileys = {
    default: opts => {
      const s = { ev: new EventEmitter(), opts, user: { id: '60999:1@s.whatsapp.net' }, end() {}, async logout() {},
        sendMessage: async (jid, content) => ({ key: { id: `ID${++n}`, remoteJid: jid, fromMe: true }, message: { conversation: content.text || 'x' } }) };
      socks.push(s);
      return s;
    },
    useMultiFileAuthState: async () => ({ state: {}, saveCreds() {} }),
    DisconnectReason: { loggedOut: 401, connectionReplaced: 440, restartRequired: 515 },
    fetchLatestWaWebVersion: async () => (live.ok ? { version: [2, 3000, 9], isLatest: true }
      : { version: [2, 1, 1], isLatest: false, error: new Error('down') }),
  };
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), 'permit-conn-'));
  const conn = createConnection({ authDir, baileys, qrcode: {}, logger: {}, log: quiet });
  t.after(async () => { await conn.stop(); fs.rmSync(authDir, { recursive: true, force: true }); });
  return { conn, socks, live };
}

test('a sent message can be resent to its own chat, also after a reconnect', async t => {
  const { conn, socks } = setup(t);
  conn.pair(); await tick();
  socks[0].ev.emit('connection.update', { connection: 'open' }); await tick();
  const sent = await conn.getSocket().sendMessage(A, { text: 'hello' });
  socks[0].ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 515 } } } });
  await tick();
  assert.equal(socks.length, 2);
  const get = (remoteJid, id = sent.key.id) => socks[1].opts.getMessage({ remoteJid, id });
  assert.deepEqual(await get(A), { conversation: 'hello' });
  assert.deepEqual(await get('60111:3@s.whatsapp.net'), { conversation: 'hello' });   // one of their devices
  assert.deepEqual(await get('777@lid'), { conversation: 'hello' });                  // same chat, LID form
  assert.equal(await get('60222@s.whatsapp.net'), undefined);                        // someone else
  assert.equal(await get('1-2@g.us'), undefined);
  assert.equal(await get(A, 'unknown'), undefined);
  assert.equal(socks[0].opts.msgRetryCounterCache, socks[1].opts.msgRetryCounterCache);
});

test('deleted messages and an unlinked login are forgotten', async t => {
  const { conn, socks } = setup(t);
  conn.pair(); await tick();
  socks[0].ev.emit('connection.update', { connection: 'open' }); await tick();
  const one = await conn.getSocket().sendMessage(A, { text: 'one' });
  const two = await conn.getSocket().sendMessage(A, { text: 'two' });
  await conn.getSocket().sendMessage(A, { delete: one.key });
  assert.equal(await socks[0].opts.getMessage(one.key), undefined);
  assert.ok(await socks[0].opts.getMessage(two.key));
  await conn.unlink();
  assert.equal(await socks[0].opts.getMessage(two.key), undefined);
});

test('version lookup: built-in, then live, then last good', async t => {
  const { conn, socks, live } = setup(t);
  const version = async () => { conn.pair(); await tick(); const v = socks.at(-1).opts.version; await conn.stop(); return v; };
  live.ok = false;
  assert.deepEqual(await version(), [2, 3000, 1015901307]);
  live.ok = true;
  assert.deepEqual(await version(), [2, 3000, 9]);
  live.ok = false;
  assert.deepEqual(await version(), [2, 3000, 9]);
});
