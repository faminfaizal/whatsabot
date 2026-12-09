'use strict';
// The only code that talks to an upstream (feature 004, research G1 and G6; constitution II). It sends GET and nothing
// else: `get` has no method parameter, so another method can't be asked for. No redirects (a redirect is the one way a
// validated address could end up elsewhere), no cookies, no body, `Accept: application/json` only. Each call stops after
// its timeout and stops reading at 1 MiB.
//
// It also holds the two protections the constitution requires on every call:
//   - one call per device at a time, and a 10 s cooldown after a live-device call (acquireDevice; never queues)
//   - at most 4 calls in flight across the bot; a further one waits at most 5 s (withSlot)
//
//   get(url, { timeoutMs, maxBytes })  → { ok: true, status, text, contentType, bytes, ms }
//                                       | { ok: false, why: 'timeout' | 'upstream' | 'too_large', status, ms }
//   acquireDevice(key, live)           → { ok: true, release(called = true) } | { ok: false, waitS }
//   withSlot(fn)                       → { ok: true, value } | { ok: false, why: 'busy' }
//   trySlot(fn)                        → the same, but never waits: busy at once when 4 calls are in flight
//
// All state is in memory and bounded (constitution IV): a restart frees every lock.

const { BoundedMap } = require('../boundedMap');

const MAX_BYTES = 1_048_576;
const MAX_CONCURRENT = 4;
const MAX_WAITING = 50;
const SLOT_WAIT_MS = 5000;
const COOLDOWN_MS = 10_000;
const DEVICE_CAP = 5000;
const INFLIGHT_TTL_MS = 90_000;   // longer than the longest call (60 s): an entry a crashed path left behind frees itself

function createExecutor({ fetchImpl = (url, init) => fetch(url, init), now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
                          maxConcurrent = MAX_CONCURRENT, maxWaiting = MAX_WAITING, slotWaitMs = SLOT_WAIT_MS,
                          cooldownMs = COOLDOWN_MS, deviceCap = DEVICE_CAP } = {}) {
  const devices = new BoundedMap({ max: deviceCap, ttlMs: INFLIGHT_TTL_MS, now });
  const waiting = [];
  let running = 0;

  async function readBody(res, maxBytes) {
    if (!res.body) return { text: '', bytes: 0 };
    const reader = res.body.getReader();
    const chunks = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      chunks.push(Buffer.from(value));
    }
    return { text: Buffer.concat(chunks).toString('utf8'), bytes };
  }

  async function get(url, { timeoutMs = 15_000, maxBytes = MAX_BYTES } = {}) {
    const started = now();
    const controller = new AbortController();
    let timedOut = false;
    let onTimeout;
    // A rejection that fires with the timer, so a body that never arrives can't hold the call past its timeout.
    const expired = new Promise((_, reject) => { onTimeout = reject; });
    expired.catch(() => {});
    const timer = setTimer(() => {
      timedOut = true;
      controller.abort();
      onTimeout(new Error('timeout'));
    }, timeoutMs);
    const result = (extra, status = null) => ({ ...extra, status, ms: now() - started });
    let status = null;
    try {
      const run = (async () => {
        const res = await fetchImpl(url, { method: 'GET', redirect: 'error', headers: { accept: 'application/json' }, signal: controller.signal });
        status = res.status;
        if (res.status < 200 || res.status > 299) {
          if (res.body) await res.body.cancel().catch(() => {});
          return result({ ok: false, why: 'upstream' }, res.status);
        }
        const body = await readBody(res, maxBytes);
        if (body.tooLarge) return result({ ok: false, why: 'too_large' }, res.status);
        return result({ ok: true, text: body.text, bytes: body.bytes, contentType: res.headers.get('content-type') || '' }, res.status);
      })();
      run.catch(() => {});   // a late rejection after the timeout won must not become unhandled
      return await Promise.race([run, expired]);
    } catch {
      return result({ ok: false, why: timedOut ? 'timeout' : 'upstream' }, status);
    } finally {
      clearTimer(timer);
    }
  }

  function acquireDevice(key, live = false) {
    const entry = devices.get(key);
    if (entry) {
      if (entry.inflight) return { ok: false, waitS: live ? Math.ceil(cooldownMs / 1000) : 5 };
      if (entry.cooldownUntil > now()) return { ok: false, waitS: Math.max(1, Math.ceil((entry.cooldownUntil - now()) / 1000)) };
    }
    const mine = { inflight: true, cooldownUntil: 0 };
    devices.set(key, mine);
    let released = false;
    return {
      ok: true,
      // called = false: no request was sent (no free slot), so a live device gets no cooldown.
      release(called = true) {
        if (released) return;
        released = true;
        if (devices.get(key) !== mine) return;   // evicted or replaced since: nothing of ours to free
        if (live && called) devices.set(key, { inflight: false, cooldownUntil: now() + cooldownMs }, { ttlMs: cooldownMs });
        else devices.delete(key);
      },
    };
  }

  function freeSlot() {
    const next = waiting.shift();
    if (next) {
      clearTimer(next.timer);
      next.resolve(true);   // the slot passes straight on; `running` is unchanged
    } else {
      running -= 1;
    }
  }

  async function withSlot(fn) {
    if (running < maxConcurrent) {
      running += 1;
    } else {
      if (waiting.length >= maxWaiting) return { ok: false, why: 'busy' };
      const granted = await new Promise(resolve => {
        const w = { resolve, timer: null };
        w.timer = setTimer(() => {
          const i = waiting.indexOf(w);
          if (i >= 0) waiting.splice(i, 1);
          resolve(false);
        }, slotWaitMs);
        waiting.push(w);
      });
      if (!granted) return { ok: false, why: 'busy' };
    }
    try {
      return { ok: true, value: await fn() };
    } finally {
      freeSlot();
    }
  }

  // Takes a call slot only if one is free right now; never waits and never queues (feature 005, research M10: an upstream
  // health check must not delay a staff command). Shares the 4-call count with withSlot.
  async function trySlot(fn) {
    if (running >= maxConcurrent) return { ok: false, why: 'busy' };
    running += 1;
    try {
      return { ok: true, value: await fn() };
    } finally {
      freeSlot();
    }
  }

  return {
    get, acquireDevice, withSlot, trySlot,
    sizes: () => ({ devices: devices.size, waiting: waiting.length, running }),
    sweep: () => devices.sweep(),
  };
}

module.exports = { createExecutor, MAX_BYTES, MAX_CONCURRENT, MAX_WAITING, SLOT_WAIT_MS, COOLDOWN_MS, DEVICE_CAP };
