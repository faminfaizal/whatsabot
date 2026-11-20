'use strict';
// Planted secret values for leak scans (constitution VII; parking-permit lesson 7: assert specific strings).
// Tests feed these into the system and then assert that none of them appears in logs or responses.

const PLANTED = Object.freeze({
  password: 'Planted-Passw0rd-7731',
  oneTimePassword: 'Planted-OneTime-5519',
  totpCode: '913372',
  totpSecretBase32: 'JBSWY3DPEHPK3PXPPLANTED2',
  sessionToken: 'plantedSessionToken_9f8e7d6c5b4a',
  phone: '+60123456789',
});

// Strings that must never appear, besides the planted values themselves.
const FORBIDDEN_PATTERNS = [/scrypt\$/, /\/app\//, /\/data\//, /60123456789/];

function findLeaks(text, { allow = [] } = {}) {
  const found = [];
  for (const [name, value] of Object.entries(PLANTED)) {
    if (allow.includes(name)) continue;
    if (text.includes(value)) found.push(name);
  }
  for (const re of FORBIDDEN_PATTERNS) if (re.test(text)) found.push(String(re));
  return found;
}

module.exports = { PLANTED, findLeaks };
