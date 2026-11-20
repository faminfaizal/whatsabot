'use strict';
// A Map with a hard size cap and a TTL on every entry (constitution IV, research R11).
// Oldest entries are evicted first when the cap is reached. Expired entries disappear lazily on read
// and on sweep(). onEvict(key, value, reason) is called for 'cap', 'ttl' and 'delete'.

class BoundedMap {
  constructor({ max, ttlMs, now = Date.now, onEvict = null, sweepMs = 0 } = {}) {
    if (!Number.isInteger(max) || max <= 0) throw new Error('BoundedMap: max must be a positive integer');
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('BoundedMap: ttlMs must be positive');
    this.max = max;
    this.ttlMs = ttlMs;
    this.now = now;
    this.onEvict = onEvict;
    this.sweepMs = sweepMs;
    this.map = new Map();
    this.timer = null;
  }

  get size() { return this.map.size; }

  _notify(key, value, reason) {
    if (!this.onEvict) return;
    try { this.onEvict(key, value, reason); } catch { /* a failing hook must not break the store */ }
  }

  _remove(key, entry, reason) {
    this.map.delete(key);
    this._notify(key, entry.value, reason);
  }

  _expired(entry) { return this.now() >= entry.expires; }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this._expired(entry)) { this._remove(key, entry, 'ttl'); return undefined; }
    return entry.value;
  }

  has(key) { return this.get(key) !== undefined; }

  set(key, value, { ttlMs = this.ttlMs } = {}) {
    this.map.delete(key);   // re-insert so the key becomes the newest
    this.map.set(key, { value, expires: this.now() + ttlMs });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      this._remove(oldest, this.map.get(oldest), 'cap');
    }
    return this;
  }

  delete(key) {
    const entry = this.map.get(key);
    if (!entry) return false;
    this._remove(key, entry, 'delete');
    return true;
  }

  *entries() {
    for (const [key, entry] of [...this.map]) {
      if (!this._expired(entry)) yield [key, entry.value];
    }
  }

  sweep() {
    let removed = 0;
    for (const [key, entry] of [...this.map]) {
      if (this._expired(entry)) { this._remove(key, entry, 'ttl'); removed++; }
    }
    return removed;
  }

  start() {
    if (!this.sweepMs || this.timer) return this.timer;
    this.timer = setInterval(() => this.sweep(), this.sweepMs);
    this.timer.unref();
    return this.timer;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

module.exports = { BoundedMap };
