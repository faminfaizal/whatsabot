'use strict';
// Encryption of TOTP secrets at rest (research R5; data-model.md admins.totp_secret_enc).
// Key = HKDF-SHA256(BOT_SECRET, salt "alphabot", info "totp-secret-v1"). AES-256-GCM, 12-byte random IV,
// AAD = the admin id, so a ciphertext copied to another row fails. Format: v1.<iv>.<tag>.<ct> (base64url).

const crypto = require('node:crypto');

const b64u = buf => Buffer.from(buf).toString('base64url');
const unb64u = s => Buffer.from(s, 'base64url');

function createSecretBox(botSecret) {
  if (typeof botSecret !== 'string' || Buffer.byteLength(botSecret, 'utf8') < 32) {
    throw new Error('BOT_SECRET must be at least 32 bytes');
  }
  const key = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(botSecret, 'utf8'), 'alphabot', 'totp-secret-v1', 32));

  function encrypt(plain, aad) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(String(aad), 'utf8'));
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    return `v1.${b64u(iv)}.${b64u(cipher.getAuthTag())}.${b64u(ct)}`;
  }

  function decrypt(stored, aad) {
    const parts = typeof stored === 'string' ? stored.split('.') : [];
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('secretBox: unsupported format');
    const [, iv, tag, ct] = parts.map((p, i) => (i === 0 ? p : unb64u(p)));
    if (iv.length !== 12 || tag.length !== 16) throw new Error('secretBox: unsupported format');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(String(aad), 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  }

  return { encrypt, decrypt };
}

module.exports = { createSecretBox };
