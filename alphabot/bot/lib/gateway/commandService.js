'use strict';
// A staff command, from message text to reply (feature 004, research G5; FR-001 to FR-009, FR-018 to FR-022, FR-028,
// FR-032). The order of checks is fixed:
//   1 match   2 MENU   3 minute limit   4 day limit   5 enabled, upstream, role   6 values   7 denylist
//   8 answer cache   9 device guard and call slot   10 one GET, format, redact   11 one audit record, then the reply
// The audit record is written before the reply: if it can't be, no data is delivered. Nothing the upstream says about a
// failure ever reaches the user; the reply carries a Q- ref that maps to the record.
//
//   const gateway = createCommandService({ view, executor, limiter, audit, transaction, counter, now, log });
//   await gateway.classify(text)      → 'command' | 'unknown' (starts like one, matches none) | null
//   gateway.dispatch(user, text, deliver)   runs handle() without holding up other messages, then deliver(result)
//   await gateway.handle(user, text)  → null (not a command; `{ unknown: true }` when it only starts like one)
//                                     | { ref, reply: { text, doc? } | null, attachmentFailed? }
//   await gateway.testRun(actor, commandId, values)   the admin's test run (T045): same checks, no cache, no user limits
//
// Everything in memory here (the answer and list caches) is bounded and dropped on every catalog change (constitution IV).

const crypto = require('node:crypto');
const { BoundedMap } = require('../boundedMap');
const { newRef } = require('../requestRef');
const messages = require('../wa/messages');
const denylist = require('./denylist');
const template = require('./template');
const { validateValue } = require('./params');
const { redactValue, redactText } = require('./redact');
const formatter = require('./formatter');
const { parseMessage, matchCommand, startsLikeCommand, isMenu } = require('./catalogView');

const LIST_VALUE = /^[A-Za-z0-9._-]{1,64}$/;
const LIST_MAX = 500;
const LIST_TTL_MS = 10 * 60_000;
const LIST_CAP = 100;
const ANSWER_CAP = 200;
const ANSWER_MAX_BYTES = 256 * 1024;
const LIST_TIMEOUT_MS = 15_000;
const LIVE_TIMEOUT_MS = 60_000;

const labelOf = (param, lang) => (lang === 'ms' ? param.label_ms : param.label_en);
const usageOf = (command, lang) => [command.primary, ...command.params.map(p => `<${labelOf(p, lang)}>`)].join(' ');
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const first20 = s => Array.from(String(s)).slice(0, 20).join('');

// The strings in a list endpoint's answer: a list of strings, or of objects holding the name under `field` (hostname or
// name when not said); an object's first list-valued property is used when the answer is an object.
function namesFrom(data, field) {
  const list = Array.isArray(data) ? data : data && typeof data === 'object' ? Object.values(data).find(Array.isArray) : null;
  if (!list) return null;
  const names = [];
  for (const item of list) {
    const value = typeof item === 'string' ? item
      : item && typeof item === 'object' ? (field ? item[field] : item.hostname ?? item.name) : null;
    if (typeof value === 'string' && LIST_VALUE.test(value)) names.push(value);
    if (names.length >= LIST_MAX) break;
  }
  return names.length ? names : null;
}

function createCommandService({ view, executor, limiter = null, audit, transaction, counter = { count() {} }, now = Date.now, log }) {
  const answers = new BoundedMap({ max: ANSWER_CAP, ttlMs: LIST_TTL_MS, now });
  const lists = new BoundedMap({ max: LIST_CAP, ttlMs: LIST_TTL_MS, now });
  view.onInvalidate(() => {
    for (const [key] of answers.entries()) answers.delete(key);
    for (const [key] of lists.entries()) lists.delete(key);
  });

  // The allowed values of a list parameter, or null when they can't be had (the command then fails closed).
  async function listValuesFor(param, upstream, snapshot) {
    const source = param.source;
    if (source.kind === 'fixed') return source.values;
    if (source.kind === 'list') return snapshot.lists.get(source.listId) || [];
    const key = `${upstream.id}:${source.path}`;
    const cached = lists.get(key);
    if (cached) return cached;
    if (!denylist.check(source.path).ok) return null;
    const slot = await executor.withSlot(() => executor.get(`${upstream.baseUrl}${source.path}`, { timeoutMs: LIST_TIMEOUT_MS }));
    if (!slot.ok || !slot.value.ok) return null;
    let data;
    try { data = JSON.parse(slot.value.text); } catch { return null; }
    const names = namesFrom(data, source.field);
    if (names) lists.set(key, names);
    return names;
  }

  // Steps 6 to 10 for one command and the values as typed. → { result: 'ok' | 'denied' | 'error', why?, … }
  async function evaluate({ command, upstream, rawValues, snapshot, useCache }) {
    const denied = (why, extra = {}) => ({ result: 'denied', why, ...extra });
    const failed = (why, extra = {}) => ({ result: 'error', why, ...extra });
    if (rawValues.length !== command.params.length) return denied('usage');

    const values = {};
    for (let i = 0; i < command.params.length; i++) {
      const param = command.params[i];
      const listValues = param.type === 'list' ? await listValuesFor(param, upstream, snapshot) : null;
      if (param.type === 'list' && !listValues) return failed('upstream');
      const out = validateValue(param, rawValues[i], { allowIface: snapshot.settings.allowIface, listValues });
      if (!out.ok) {
        if (out.why === 'iface_off') return denied('blocked_path');
        if (out.why === 'unknown_value') return denied('unknown_value', { param, value: rawValues[i], suggestions: out.suggestions });
        return denied('bad_value', { param, value: rawValues[i] });
      }
      values[param.name] = out.value;
    }

    const pathValues = {};
    const query = [];
    for (const p of command.params) {
      if (p.in === 'path') pathValues[p.name] = values[p.name];
      else query.push([p.name, values[p.name]]);
    }
    let url;
    try { url = template.build(upstream.baseUrl, command.pathTemplate, pathValues, query); } catch { return denied('bad_value', { param: command.params[0], value: '' }); }

    // The denylist again, on the path as it will be sent. A value from a list (a device the admin or the upstream named)
    // stays a placeholder, so a device called e.g. CUT-01 isn't refused; a freely typed value is checked.
    const checkPath = command.pathTemplate.replace(/\{([A-Za-z0-9_]+)\}/g, (all, name) => {
      const p = command.params.find(x => x.name === name);
      return p && p.type !== 'list' ? values[name] : all;
    });
    const verdict = denylist.check(checkPath);
    if (!verdict.ok && !(verdict.soft && command.allowSensitivePath)) return denied('blocked_path', { values });

    const cacheKey = `${command.id}:${command.version}:${JSON.stringify(values)}`;
    if (useCache && command.cacheTtlS > 0) {
      const hit = answers.get(cacheKey);
      if (hit) return { result: 'ok', ...hit, values, cached: true, status: null, ms: 0 };
    }

    const device = command.params.find(p => p.device);
    const guard = device ? executor.acquireDevice(`${upstream.id}:${String(values[device.name]).toLowerCase()}`, command.liveDevice) : null;
    if (guard && !guard.ok) return denied('device_busy', { waitS: guard.waitS, values });
    let called = false;
    let slot;
    try {
      slot = await executor.withSlot(() => {
        called = true;
        return executor.get(url, { timeoutMs: command.liveDevice ? LIVE_TIMEOUT_MS : command.timeoutS * 1000 });
      });
    } finally {
      if (guard) guard.release(called);
    }
    if (!slot.ok) return denied('busy', { values });
    const res = slot.value;
    if (!res.ok) return failed(res.why, { values, status: res.status, ms: res.ms });

    let data = res.text;
    if (/json/i.test(res.contentType)) {
      try { data = JSON.parse(res.text); } catch { return failed('bad_data', { values, status: res.status, ms: res.ms }); }
    }
    const safe = typeof data === 'string' ? redactText(data) : redactValue(data);
    const formatted = formatter.format(safe, command.output);
    const answer = formatted.empty ? { empty: true, text: null, csv: null }
      : { empty: false, text: redactText(formatted.text), csv: formatted.csv ? redactText(formatted.csv) : null };
    if (command.cacheTtlS > 0 && !answer.empty
      && Buffer.byteLength(answer.text) + (answer.csv ? Buffer.byteLength(answer.csv) : 0) <= ANSWER_MAX_BYTES) {
      answers.set(cacheKey, answer, { ttlMs: command.cacheTtlS * 1000 });
    }
    return { result: 'ok', ...answer, values, status: res.status, ms: res.ms, cached: false };
  }

  // One audit record for a staff request (data-model.md "Audit events"). Returns false when it couldn't be written.
  async function record(ref, user, { event, result, command, upstream = null, values = null, status = null, ms = null, bytes = null, detail = null }) {
    try {
      await transaction(tx => audit.append(tx, {
        request_id: ref, actor_type: 'user', actor_id: `U-${user.id}`, event,
        target: command ? `C-${command.id}` : null, command: command ? command.primary : 'MENU',
        params: values, upstream: upstream ? String(upstream.id) : null,
        http_status: status, latency_ms: ms, bytes, result, detail,
      }));
      return true;
    } catch (err) {
      log.error(`command not recorded (${(err && (err.code || err.name)) || 'unknown'})`, ref);
      return false;
    }
  }

  const say = (key, user, vars) => ({ text: messages.staff(key, user.lang, vars) });

  function menuText(user, snapshot) {
    const granted = snapshot.grantsByRole.get(user.roleId) || new Set();
    if (user.roleEnabled === false) return null;
    const groups = new Map();
    for (const command of snapshot.commands.values()) {
      const upstream = snapshot.upstreams.get(command.upstreamId);
      if (!command.enabled || !upstream || !upstream.enabled || !granted.has(command.id)) continue;
      if (!groups.has(upstream.name)) groups.set(upstream.name, []);
      groups.get(upstream.name).push(command);
    }
    if (!groups.size) return null;
    const lines = [messages.staff('menuHeader', user.lang)];
    for (const name of [...groups.keys()].sort()) {
      lines.push('', name);
      for (const c of groups.get(name).sort((a, b) => (a.primary < b.primary ? -1 : 1))) {
        lines.push(messages.staff('menuLine', user.lang, { usage: usageOf(c, user.lang),
          description: user.lang === 'ms' ? c.descriptionMs : c.descriptionEn, example: c.example }));
      }
    }
    return lines.join('\n');
  }

  async function menu(user, ref, snapshot) {
    const body = menuText(user, snapshot);
    const reply = body === null ? say('menuEmpty', user)
      : formatter.toReply({ text: body, csv: null }, { keyword: 'menu', caption: messages.staff('menuFile', user.lang) });
    const sent = body === null ? reply.text : body;
    const ok = await record(ref, user, { event: 'command_ok', result: 'ok', command: null,
      bytes: Buffer.byteLength(sent), detail: { bytes: Buffer.byteLength(sent), sha256: sha256(sent), cached: false } });
    if (!ok) return { ref, reply: say('cmdError', user, { ref }) };
    log.info('command ok (menu)', ref);
    return { ref, reply };
  }

  const refusalText = (user, out, command, ref) => {
    if (out.why === 'usage') return say('cmdUsage', user, { usage: usageOf(command, user.lang), example: command.example });
    if (out.why === 'bad_value') return say('cmdBadValue', user, { value: first20(out.value), label: labelOf(out.param, user.lang) });
    if (out.why === 'unknown_value') return say('cmdUnknownValue', user, { value: first20(out.value), suggestions: out.suggestions });
    if (out.why === 'device_busy') return say('cmdDeviceBusy', user, { waitS: out.waitS });
    if (out.why === 'busy') return say('cmdBusy', user, { ref });
    return say('cmdNotAllowed', user);
  };

  async function runMatched(user, ref, snapshot, command, rawValues) {
    const upstream = snapshot.upstreams.get(command.upstreamId);
    const granted = user.roleEnabled !== false && Boolean(snapshot.grantsByRole.get(user.roleId)?.has(command.id));
    const blocked = !granted ? 'not_allowed' : !command.enabled ? 'disabled' : !upstream || !upstream.enabled ? 'upstream_off' : null;
    const out = blocked ? { result: 'denied', why: blocked } : await evaluate({ command, upstream, rawValues, snapshot, useCache: true });

    const base = { command, upstream, values: out.values || null, status: out.status ?? null, ms: out.ms ?? null };
    if (out.result === 'denied') {
      const ok = await record(ref, user, { ...base, event: 'command_denied', result: 'denied', detail: { why: out.why } });
      log.info('command denied', ref);
      return { ref, reply: ok ? refusalText(user, out, command, ref) : say('cmdError', user, { ref }) };
    }
    if (out.result === 'error') {
      await record(ref, user, { ...base, event: 'command_error', result: 'error', detail: { why: out.why, ms: out.ms ?? null, status: out.status ?? null } });
      log.info('command error', ref);
      return { ref, reply: say('cmdError', user, { ref }) };
    }

    const reply = out.empty ? say('cmdNoData', user)
      : formatter.toReply({ text: out.text, csv: out.csv }, { keyword: command.primary, caption: messages.staff('cmdFile', user.lang) });
    const delivered = reply.doc ? reply.doc.buffer : Buffer.from(reply.text, 'utf8');
    const ok = await record(ref, user, { ...base, event: 'command_ok', result: 'ok', bytes: delivered.length,
      detail: { bytes: delivered.length, ms: out.ms, status: out.status, sha256: sha256(delivered), cached: out.cached } });
    if (!ok) return { ref, reply: say('cmdError', user, { ref }) };
    log.info(`command ok ${out.ms}ms ${delivered.length}B`, ref);
    return {
      ref, reply,
      // The file couldn't be sent: say so in the audit, under the same ref, and give the friendly reply.
      attachmentFailed: reply.doc ? async () => {
        await record(ref, user, { command, upstream, values: out.values, event: 'command_error', result: 'error', detail: { why: 'attachment' } });
        return say('cmdError', user, { ref });
      } : null,
    };
  }

  async function handle(user, text) {
    const parsed = parseMessage(text);
    if (!parsed) return null;
    let ref = null;
    try {
      const snapshot = await view.snapshot();
      const wantsMenu = isMenu(parsed);
      const match = wantsMenu ? null : matchCommand(snapshot, parsed);
      if (!wantsMenu && !match) return startsLikeCommand(snapshot, parsed) ? { unknown: true } : null;
      ref = newRef('Q');
      const command = match ? match.command : null;

      if (limiter) {
        const gate = await limiter.check({ user, command, snapshot });
        if (!gate.ok) {
          if (!gate.notify) {
            counter.count('rate_limited_more');
            return { ref, reply: null };
          }
          await transaction(tx => audit.append(tx, { request_id: ref, actor_type: 'user', actor_id: `U-${user.id}`, event: 'rate_limited',
            target: null, command: command ? command.primary : 'MENU', result: 'rate_limited', detail: { scope: gate.scope } }));
          log.info('command rate limited', ref);
          return { ref, reply: gate.scope.endsWith('day') ? say('cmdRateDay', user) : say('cmdRateMinute', user, { waitS: gate.waitS }) };
        }
      }
      if (wantsMenu) return await menu(user, ref, snapshot);
      return await runMatched(user, ref, snapshot, command, match.values);
    } catch (err) {
      const failedRef = ref || newRef('Q');
      log.error(`command failed (${(err && (err.code || err.name)) || 'unknown'})`, failedRef);
      return { ref: failedRef, reply: say('cmdError', user, { ref: failedRef }) };
    }
  }

  // The dashboard's test run (research G10; contracts/admin-api.md "Test run"): the same validation, denylist, device
  // guard, slot and redaction as a staff run; no answer cache and no user limits. One command_test_run record.
  async function testRun(actor, commandId, rawValues) {
    const snapshot = await view.snapshot();
    const command = snapshot.commands.get(commandId);
    if (!command) return { ok: false, code: 'not_found' };
    const upstream = snapshot.upstreams.get(command.upstreamId);
    if (!upstream || !upstream.enabled) return { ok: false, code: 'upstream_off' };
    const ref = newRef('Q');
    const values = Array.isArray(rawValues) && rawValues.every(v => typeof v === 'string') ? rawValues : null;
    const out = values ? await evaluate({ command, upstream, rawValues: values, snapshot, useCache: false }) : { result: 'denied', why: 'usage' };
    const delivered = out.result === 'ok' ? (out.empty ? messages.staff('cmdNoData', 'en') : out.text) : null;
    try {
      await transaction(tx => audit.append(tx, {
        request_id: ref, actor_type: 'admin', actor_id: actor.username, event: 'command_test_run', target: `C-${command.id}`,
        command: command.primary, params: out.values || null, upstream: String(upstream.id),
        http_status: out.status ?? null, latency_ms: out.ms ?? null, bytes: delivered ? Buffer.byteLength(delivered) : null,
        result: out.result,
        detail: out.result === 'ok' ? { bytes: Buffer.byteLength(delivered), ms: out.ms, status: out.status, sha256: sha256(delivered) } : { why: out.why },
      }));
    } catch (err) {
      log.error(`test run not recorded (${(err && (err.code || err.name)) || 'unknown'})`, ref);
      return { ok: false, code: 'unavailable' };
    }
    log.info(`command test run ${out.result}`, ref);
    if (out.result !== 'ok') return { ok: false, code: 'failed', why: out.why, ref };
    const long = delivered.length > formatter.LONG_REPLY;
    return { ok: true, text: delivered, attachment: long ? (out.csv ? 'csv' : 'txt') : null,
      bytes: Buffer.byteLength(delivered), ms: out.ms, ref };
  }

  // Whether the router should treat a message as a command. If the catalog can't be read, a message that could be one is
  // handled, so the sender gets the friendly error rather than silence.
  async function classify(text) {
    const parsed = parseMessage(text);
    if (!parsed) return null;
    try {
      const snapshot = await view.snapshot();
      if (isMenu(parsed) || matchCommand(snapshot, parsed)) return 'command';
      return startsLikeCommand(snapshot, parsed) ? 'unknown' : null;
    } catch (err) {
      log.error(`catalog not read (${(err && (err.code || err.name)) || 'unknown'})`);
      return isMenu(parsed) ? 'command' : null;
    }
  }

  const running = new Set();
  function dispatch(user, text, deliver) {
    const work = handle(user, text)
      .then(out => (out ? deliver(out) : null))
      .catch(err => { log.error(`command reply failed (${(err && (err.code || err.name)) || 'unknown'})`); })
      .finally(() => { running.delete(work); });
    running.add(work);
  }

  return {
    handle, testRun, classify, dispatch,
    // For shutdown and tests: waits for the commands still running.
    idle: () => Promise.all([...running]),
    sizes: () => ({ answers: answers.size, lists: lists.size }),
    sweep() { answers.sweep(); lists.sweep(); },
  };
}

module.exports = { createCommandService, namesFrom, usageOf };
