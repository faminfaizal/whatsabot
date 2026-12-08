'use strict';
// "Has access" (data-model.md; FR-031; research W10): active, and either no expiry or an expiry still in the future.
// Computed per message from the row just read; never cached.

function hasAccess(user, nowMs) {
  if (!user || user.state !== 'active') return false;
  if (!user.accessExpiresAt) return true;
  return new Date(user.accessExpiresAt).getTime() > nowMs;
}

// May this user's number create a registration (FR-021)? No user, revoked, or active but expired.
function mayRegister(user, nowMs) {
  if (!user) return true;
  if (user.state === 'suspended') return false;
  return !hasAccess(user, nowMs);
}

module.exports = { hasAccess, mayRegister };
