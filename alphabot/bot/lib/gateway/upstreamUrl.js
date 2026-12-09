'use strict';
// Upstream base URLs (feature 004, research G3; constitution II and "Technology and Deployment Constraints"). An upstream
// is `http(s)://<private IPv4 literal>:<port>` and nothing else: no names (so no DNS tricks), no credentials, path,
// query or fragment. Ports 5501 to 5504, 5506 and 5515 may never be added (they carry credential, cut and shutdown
// endpoints). Loopback and public addresses are refused.
//
//   parse(url) → { ok: true, base } | { ok: false, why: 'invalid' | 'forbidden_port' }

const FORBIDDEN_PORTS = Object.freeze([5501, 5502, 5503, 5504, 5506, 5515]);
const URL_RE = /^(https?):\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})\/?$/;

function isPrivate([a, b]) {
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function parse(url) {
  const invalid = { ok: false, why: 'invalid' };
  if (typeof url !== 'string' || url.length > 100) return invalid;
  const m = URL_RE.exec(url);
  if (!m) return invalid;
  const octets = m.slice(2, 6).map(Number);
  if (octets.some(n => n > 255) || !isPrivate(octets)) return invalid;
  const port = Number(m[6]);
  if (port < 1 || port > 65535) return invalid;
  if (FORBIDDEN_PORTS.includes(port)) return { ok: false, why: 'forbidden_port' };
  return { ok: true, base: `${m[1]}://${octets.join('.')}:${port}` };
}

module.exports = { parse, FORBIDDEN_PORTS };
