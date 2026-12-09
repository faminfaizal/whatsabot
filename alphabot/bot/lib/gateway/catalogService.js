'use strict';
// The catalog's write side (feature 004, research G9, G10 and G14; contracts/admin-api.md): upstreams, commands and their
// keywords, value lists, role grants, limits, the seed and reading an upstream's API description. Every change commits
// with exactly one audit record in the same transaction, then the catalog view is dropped so the next message sees it.
// A refused change writes its event as `denied` with the reason. Nothing from a command's text goes into a record.
//
// actor: { username, ref }. Results: { ok: true, … } or { ok: false, code: 'invalid' | 'blocked_path' | 'taken' |
// 'iface_off' | 'forbidden_port' | 'not_found' | 'in_use' | 'unavailable' }.

const denylist = require('./denylist');
const template = require('./template');
const { parseSpec } = require('./params');
const upstreamUrl = require('./upstreamUrl');
const { newRef } = require('../requestRef');

const RESERVED = Object.freeze(['MENU', 'BANTUAN', 'JOIN', 'DAFTAR', 'LANG', 'STOP', 'START', 'BERHENTI', 'MULA', 'APPROVE', 'REJECT']);
const KEYWORD_RE = /^[A-Z0-9-]+(?: [A-Z0-9-]+){0,3}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{1,29}$/;
const ITEM_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_ITEMS = 500;
const MAX_ALIASES = 7;
const TEXT_RE = /^[^\u0000-\u001f\u007f]*$/;
const RANGES = Object.freeze({ ratePerMin: 10_000, ratePerDay: 100_000 });
const MAX_CACHE_S = 3600;

const fail = (code, extra = {}) => ({ ok: false, code, ...extra });
const errCode = err => (err && (err.code || err.name)) || 'unknown';
const isId = n => Number.isSafeInteger(n) && n > 0;
const text = (v, max, { required = true } = {}) => typeof v === 'string' && v.length <= max && TEXT_RE.test(v) && (!required || v.trim().length > 0);
const optionalLimit = (v, max) => v === null || (Number.isSafeInteger(v) && v >= 1 && v <= max);

const cleanKeyword = k => (typeof k === 'string' ? k.trim().replace(/\s+/g, ' ').toUpperCase() : '');

// The first keyword is the primary. → [{ keyword, isPrimary }] or null.
function parseKeywords(list) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_ALIASES + 1) return null;
  const words = list.map(cleanKeyword);
  if (words.some(k => k.length < 2 || k.length > 30 || !KEYWORD_RE.test(k) || RESERVED.includes(k.split(' ')[0]))) return null;
  if (new Set(words).size !== words.length) return null;
  return words.map((keyword, i) => ({ keyword, isPrimary: i === 0 }));
}

function parseOutput(output) {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return null;
  if (!Object.keys(output).every(k => ['format', 'columns', 'listField', 'title'].includes(k))) return null;
  if (!['kv', 'table', 'raw'].includes(output.format)) return null;
  if (output.columns !== undefined && !(Array.isArray(output.columns) && output.columns.length <= 8
    && output.columns.every(c => text(c, 40)))) return null;
  if (output.listField !== undefined && !(typeof output.listField === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,29}$/.test(output.listField))) return null;
  if (output.title !== undefined && !text(output.title, 60, { required: false })) return null;
  return { ...output };
}

// May a path be used at all? Hard terms never; soft terms only with the opt-in.
const pathAllowed = (path, allowSensitivePath) => {
  const v = denylist.check(path);
  return v.ok || (v.soft && allowSensitivePath);
};

// Why a stored command may not be enabled right now, or null.
function blockedReason(command, allowIface) {
  if (!pathAllowed(command.pathTemplate, command.allowSensitivePath)) return 'blocked_path';
  if (command.params.some(p => p.source && p.source.kind === 'endpoint' && !pathAllowed(p.source.path, command.allowSensitivePath))) return 'blocked_path';
  if (!allowIface && command.params.some(p => p.type === 'iface')) return 'iface_off';
  return null;
}

function createCatalogService({ store, view, audit, transaction, reader, now = Date.now, log, executor = null }) {
  const date = () => new Date(now());
  const append = (tx, actor, event, target, result, detail) => audit.append(tx, { request_id: actor.ref,
    actor_type: actor.system ? 'system' : 'admin', actor_id: actor.username, event, target, result, detail });

  // Records a refusal in its own transaction, so a refused change is never silent.
  async function refuse(actor, event, target, why, code = why) {
    try {
      await transaction(tx => append(tx, actor, event, target, 'denied', { why }));
    } catch (err) {
      log.error(`refused change not recorded (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
    return fail(code);
  }

  // A change in one transaction, then the view is dropped. Known database errors become codes.
  async function change(actor, what, fn) {
    try {
      const out = await transaction(fn);
      if (out.ok) view.invalidate();
      return out;
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') return fail('taken');
      if (err && err.code === 'ER_ROW_IS_REFERENCED_2') return fail('in_use');
      if (err && err.code === 'ER_NO_REFERENCED_ROW_2') return fail('invalid');
      log.error(`${what} failed (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
  }

  // ---- commands ----

  // Checks a complete command (new, or the stored one with the changes applied). → { ok: true, command } | { ok: false, code }
  async function checkCommand(tx, c, { allowIface, creating }) {
    if (!isId(c.upstreamId) || !await store.getUpstream(tx, c.upstreamId)) return fail('invalid');
    const parsedTemplate = template.parse(c.pathTemplate);
    if (!parsedTemplate.ok) return fail('invalid');
    if (!pathAllowed(c.pathTemplate, c.allowSensitivePath)) return fail('blocked_path');
    if (!text(c.descriptionEn, 200) || !text(c.descriptionMs, 200) || !text(c.example, 120, { required: false })) return fail('invalid');
    const spec = parseSpec(c.params, parsedTemplate.placeholders);
    if (!spec.ok) return fail('invalid');
    for (const p of spec.params) {
      if (!p.source) continue;
      if (p.source.kind === 'endpoint' && !pathAllowed(p.source.path, c.allowSensitivePath)) return fail('blocked_path');
      if (p.source.kind === 'list' && !await store.getValueList(tx, p.source.listId)) return fail('invalid');
    }
    const output = parseOutput(c.output);
    if (!output) return fail('invalid');
    if (![c.liveDevice, c.allowSensitivePath, c.enabled].every(v => typeof v === 'boolean')) return fail('invalid');
    if (!Number.isSafeInteger(c.cacheTtlS) || c.cacheTtlS < 0 || c.cacheTtlS > MAX_CACHE_S) return fail('invalid');
    if (!optionalLimit(c.ratePerMin, RANGES.ratePerMin) || !optionalLimit(c.ratePerDay, RANGES.ratePerDay)) return fail('invalid');
    // FR-015a: an interface-name command can't be created or enabled while allow_iface is off.
    if (!allowIface && spec.params.some(p => p.type === 'iface') && (creating || c.enabled)) return fail('iface_off');
    return { ok: true, command: { ...c, params: spec.params, output, timeoutS: c.liveDevice ? 60 : 15 } };
  }

  const FIELDS = ['upstreamId', 'pathTemplate', 'descriptionEn', 'descriptionMs', 'example', 'params', 'output', 'liveDevice',
    'cacheTtlS', 'ratePerMin', 'ratePerDay', 'allowSensitivePath', 'enabled'];
  const pick = body => Object.fromEntries(FIELDS.filter(f => body && body[f] !== undefined).map(f => [f, body[f]]));
  const DEFAULTS = Object.freeze({ example: '', params: [], output: { format: 'kv' }, liveDevice: false, cacheTtlS: 0,
    ratePerMin: null, ratePerDay: null, allowSensitivePath: false, enabled: false });

  async function createCommand(actor, body) {
    const keywords = parseKeywords(body && body.keywords);
    if (!keywords) return refuse(actor, 'command_changed', null, 'invalid');
    const out = await change(actor, 'command change', async tx => {
      const settings = await store.getSettings(tx);
      const checked = await checkCommand(tx, { ...DEFAULTS, ...pick(body) }, { allowIface: settings.allowIface, creating: true });
      if (!checked.ok) return checked;
      for (const k of keywords) if (await store.findKeyword(tx, k.keyword)) return fail('taken');
      const id = await store.insertCommand(tx, checked.command, date());
      await store.setKeywords(tx, id, keywords);
      await append(tx, actor, 'command_changed', `C-${id}`, 'ok', { change: 'created' });
      return { ok: true, id };
    });
    return refusedOutcome(actor, 'command_changed', null, out);
  }

  // Refusals decided inside a transaction (which wrote nothing) are recorded here.
  async function refusedOutcome(actor, event, target, out) {
    if (out.ok || !['invalid', 'blocked_path', 'taken', 'iface_off'].includes(out.code)) return out;
    return refuse(actor, event, target, out.code);
  }

  async function updateCommand(actor, id, body) {
    const keywords = body && body.keywords !== undefined ? parseKeywords(body.keywords) : undefined;
    const target = `C-${id}`;
    if (keywords === null) return refuse(actor, 'command_changed', target, 'invalid');
    const out = await change(actor, 'command change', async tx => {
      const current = await store.getCommand(tx, id, { forUpdate: true });
      if (!current) return fail('not_found');
      const settings = await store.getSettings(tx);
      const merged = {};
      for (const f of FIELDS) merged[f] = body && body[f] !== undefined ? body[f] : current[f];
      const checked = await checkCommand(tx, merged, { allowIface: settings.allowIface, creating: false });
      if (!checked.ok) return checked;
      if (keywords) {
        for (const k of keywords) {
          const owner = await store.findKeyword(tx, k.keyword);
          if (owner && owner !== id) return fail('taken');
        }
        await store.setKeywords(tx, id, keywords);
      }
      await store.updateCommand(tx, id, checked.command, date());
      const toggled = body && Object.keys(body).length === 1 && typeof body.enabled === 'boolean';
      await append(tx, actor, 'command_changed', target, 'ok', { change: toggled ? (body.enabled ? 'enabled' : 'disabled') : 'edited' });
      return { ok: true };
    });
    return refusedOutcome(actor, 'command_changed', target, out);
  }

  const setEnabled = (actor, id, enabled) => (typeof enabled === 'boolean'
    ? updateCommand(actor, id, { enabled })
    : refuse(actor, 'command_changed', `C-${id}`, 'invalid'));

  function deleteCommand(actor, id) {
    return change(actor, 'command change', async tx => {
      if (!await store.deleteCommand(tx, id)) return fail('not_found');
      await append(tx, actor, 'command_changed', `C-${id}`, 'ok', { change: 'deleted' });
      return { ok: true };
    });
  }

  // For GET /api/commands. Auditors get grant counts, not which roles.
  async function listCommands({ writer = false } = {}) {
    const [commands, upstreams, grants, settings] = await Promise.all([
      store.listCommands(reader), store.listUpstreams(reader), store.listGrants(reader), store.getSettings(reader)]);
    const names = new Map(upstreams.map(u => [u.id, u.name]));
    return commands.map(c => {
      const roles = grants.filter(g => g.commandId === c.id).map(g => g.roleId);
      return {
        id: c.id, keyword: (c.keywords.find(k => k.isPrimary) || c.keywords[0] || {}).keyword || '',
        aliases: c.keywords.filter(k => !k.isPrimary).map(k => k.keyword), upstreamId: c.upstreamId, upstreamName: names.get(c.upstreamId) || '',
        descriptionEn: c.descriptionEn, descriptionMs: c.descriptionMs, example: c.example, enabled: c.enabled, liveDevice: c.liveDevice,
        ratePerMin: c.ratePerMin, ratePerDay: c.ratePerDay, blocked: blockedReason(c, settings.allowIface),
        granted: writer ? roles : roles.length,
      };
    }).sort((a, b) => (a.keyword < b.keyword ? -1 : 1));
  }

  async function getCommand(id) {
    const c = await store.getCommand(reader, id);
    if (!c) return null;
    return {
      id: c.id, keywords: c.keywords.map(k => k.keyword), upstreamId: c.upstreamId, pathTemplate: c.pathTemplate,
      descriptionEn: c.descriptionEn, descriptionMs: c.descriptionMs, example: c.example, params: c.params, output: c.output,
      timeoutS: c.timeoutS, liveDevice: c.liveDevice, cacheTtlS: c.cacheTtlS, ratePerMin: c.ratePerMin, ratePerDay: c.ratePerDay,
      allowSensitivePath: c.allowSensitivePath, enabled: c.enabled, version: c.version,
    };
  }

  // ---- upstreams ----

  const listUpstreams = async () => (await store.listUpstreams(reader)).map(u => ({ id: u.id, name: u.name, baseUrl: u.baseUrl,
    enabled: u.enabled, commandCount: u.commandCount }));

  async function createUpstream(actor, { name, baseUrl } = {}) {
    const url = upstreamUrl.parse(baseUrl);
    if (typeof name !== 'string' || !NAME_RE.test(name.trim())) return refuse(actor, 'upstream_changed', null, 'invalid');
    if (!url.ok) return refuse(actor, 'upstream_changed', null, url.why);
    return change(actor, 'upstream change', async tx => {
      const id = await store.insertUpstream(tx, { name: name.trim(), baseUrl: url.base, enabled: true }, date());
      await append(tx, actor, 'upstream_changed', `UP-${id}`, 'ok', { change: 'created' });
      return { ok: true, id };
    });
  }

  async function updateUpstream(actor, id, { name, baseUrl, enabled } = {}) {
    const target = `UP-${id}`;
    const fields = {};
    if (name !== undefined) {
      if (typeof name !== 'string' || !NAME_RE.test(name.trim())) return refuse(actor, 'upstream_changed', target, 'invalid');
      fields.name = name.trim();
    }
    if (baseUrl !== undefined) {
      const url = upstreamUrl.parse(baseUrl);
      if (!url.ok) return refuse(actor, 'upstream_changed', target, url.why);
      fields.baseUrl = url.base;
    }
    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') return refuse(actor, 'upstream_changed', target, 'invalid');
      fields.enabled = enabled;
    }
    return change(actor, 'upstream change', async tx => {
      if (!await store.getUpstream(tx, id, { forUpdate: true })) return fail('not_found');
      await store.updateUpstream(tx, id, fields, date());
      const only = Object.keys(fields).length === 1 && fields.enabled !== undefined;
      await append(tx, actor, 'upstream_changed', target, 'ok', { change: only ? (fields.enabled ? 'enabled' : 'disabled') : 'edited' });
      return { ok: true };
    });
  }

  async function deleteUpstream(actor, id) {
    const out = await change(actor, 'upstream change', async tx => {
      const upstream = await store.getUpstream(tx, id, { forUpdate: true });
      if (!upstream) return fail('not_found');
      await store.deleteUpstream(tx, id);   // RESTRICT while commands use it
      await append(tx, actor, 'upstream_changed', `UP-${id}`, 'ok', { change: 'deleted' });
      return { ok: true };
    });
    if (out.code === 'in_use') return refuse(actor, 'upstream_changed', `UP-${id}`, 'invalid', 'in_use');
    return out;
  }

  // ---- value lists ----

  const parseItems = items => (Array.isArray(items) && items.length <= MAX_ITEMS && items.every(v => typeof v === 'string' && ITEM_RE.test(v))
    ? [...new Set(items)] : null);

  async function listValueLists() {
    const [lists, commands] = await Promise.all([store.listValueLists(reader), store.listCommands(reader)]);
    return lists.map(l => ({ id: l.id, name: l.name, itemCount: l.itemCount,
      commands: commands.filter(c => c.params.some(p => p.source && p.source.kind === 'list' && p.source.listId === l.id)).length }));
  }

  async function valueListItems(id) {
    return await store.getValueList(reader, id) ? store.listItems(reader, id) : null;
  }

  async function createList(actor, { name, items = [] } = {}) {
    const values = parseItems(items);
    if (typeof name !== 'string' || !NAME_RE.test(name.trim()) || !values) return refuse(actor, 'command_changed', null, 'invalid');
    return change(actor, 'value list change', async tx => {
      const id = await store.insertValueList(tx, name.trim(), date());
      const added = await store.addItems(tx, id, values);
      await append(tx, actor, 'command_changed', `VL-${id}`, 'ok', { change: 'list_created', added });
      return { ok: true, id };
    });
  }

  async function updateList(actor, id, { name, add = [], remove = [] } = {}) {
    const target = `VL-${id}`;
    const adding = parseItems(add);
    const removing = parseItems(remove);
    if ((name !== undefined && (typeof name !== 'string' || !NAME_RE.test(name.trim()))) || !adding || !removing) {
      return refuse(actor, 'command_changed', target, 'invalid');
    }
    const out = await change(actor, 'value list change', async tx => {
      const list = await store.getValueList(tx, id, { forUpdate: true });
      if (!list) return fail('not_found');
      // The 500-item limit is checked before anything is written (the row lock makes it hold for concurrent adds).
      const result = new Set((await store.listItems(tx, id)).map(v => v.toLowerCase()));
      for (const v of removing) result.delete(v.toLowerCase());
      for (const v of adding) result.add(v.toLowerCase());
      if (result.size > MAX_ITEMS) return fail('invalid');
      const renamed = name !== undefined && name.trim() !== list.name;
      if (renamed) await store.renameValueList(tx, id, name.trim(), date());
      const removed = await store.removeItems(tx, id, removing);
      const added = await store.addItems(tx, id, adding);
      if (added || removed) await append(tx, actor, 'command_changed', target, 'ok', { change: 'list_items', added, removed });
      else if (renamed) await append(tx, actor, 'command_changed', target, 'ok', { change: 'list_renamed' });
      return { ok: true, added, removed };
    });
    return refusedOutcome(actor, 'command_changed', target, out);
  }

  function deleteList(actor, id) {
    return change(actor, 'value list change', async tx => {
      if (!await store.getValueList(tx, id, { forUpdate: true })) return fail('not_found');
      const commands = await store.listCommands(tx);
      if (commands.some(c => c.params.some(p => p.source && p.source.kind === 'list' && p.source.listId === id))) return fail('in_use');
      await store.deleteValueList(tx, id);
      await append(tx, actor, 'command_changed', `VL-${id}`, 'ok', { change: 'list_deleted' });
      return { ok: true };
    });
  }

  // ---- role access and limits ----

  async function roleCommands(roleId) {
    return await store.getRoleLimits(reader, roleId) ? store.grantsOfRole(reader, roleId) : null;
  }

  // Replaces a role's grants.
  async function setRoleCommands(actor, roleId, commandIds) {
    const target = `R-${roleId}`;
    if (!Array.isArray(commandIds) || commandIds.length > 1000 || !commandIds.every(isId)) return fail('invalid');
    const wanted = [...new Set(commandIds)];
    return change(actor, 'grant change', async tx => {
      if (!await store.getRoleLimits(tx, roleId, { forUpdate: true })) return fail('not_found');
      const known = new Set((await store.listCommands(tx)).map(c => c.id));
      if (wanted.some(id => !known.has(id))) return fail('invalid');
      const current = await store.grantsOfRole(tx, roleId);
      const removed = await store.removeGrants(tx, roleId, current.filter(id => !wanted.includes(id)));
      const added = await store.addGrants(tx, roleId, wanted.filter(id => !current.includes(id)));
      if (added || removed) await append(tx, actor, 'role_changed', target, 'ok', { change: 'commands', commands: added + removed });
      return { ok: true, added, removed };
    });
  }

  // FR-027a: every enabled command of one upstream, granted to or taken from one role in one action.
  async function grantUpstream(actor, roleId, upstreamId, grant) {
    if (!isId(upstreamId) || typeof grant !== 'boolean') return fail('invalid');
    return change(actor, 'grant change', async tx => {
      if (!await store.getRoleLimits(tx, roleId, { forUpdate: true })) return fail('not_found');
      if (!await store.getUpstream(tx, upstreamId)) return fail('not_found');
      const ids = (await store.listCommands(tx)).filter(c => c.upstreamId === upstreamId && (c.enabled || !grant)).map(c => c.id);
      const changed = grant ? await store.addGrants(tx, roleId, ids) : await store.removeGrants(tx, roleId, ids);
      if (changed) {
        await append(tx, actor, 'role_changed', `R-${roleId}`, 'ok', { change: grant ? 'granted' : 'revoked', commands: changed, upstream: upstreamId });
      }
      return { ok: true, changed };
    });
  }

  const roleLimits = async () => store.listRoleLimits(reader);

  async function setRoleLimits(actor, roleId, { ratePerMin, ratePerDay } = {}) {
    const target = `R-${roleId}`;
    if (!optionalLimit(ratePerMin, RANGES.ratePerMin) || !optionalLimit(ratePerDay, RANGES.ratePerDay)) return fail('invalid');
    return change(actor, 'limit change', async tx => {
      const current = await store.getRoleLimits(tx, roleId, { forUpdate: true });
      if (!current) return fail('not_found');
      if (current.ratePerMin === ratePerMin && current.ratePerDay === ratePerDay) return { ok: true };
      await store.setRoleLimits(tx, roleId, { ratePerMin, ratePerDay }, date());
      await append(tx, actor, 'role_changed', target, 'ok', { change: 'limits' });
      return { ok: true };
    });
  }

  async function limits() {
    const s = await store.getSettings(reader);
    return { ratePerMin: s.ratePerMin, ratePerDay: s.ratePerDay };
  }

  async function setLimits(actor, { ratePerMin, ratePerDay } = {}) {
    const valid = (v, max) => Number.isSafeInteger(v) && v >= 1 && v <= max;
    if (!valid(ratePerMin, RANGES.ratePerMin) || !valid(ratePerDay, RANGES.ratePerDay)) return fail('invalid');
    return change(actor, 'limit change', async tx => {
      const s = await store.getSettings(tx, { forUpdate: true });
      if (s.ratePerMin === ratePerMin && s.ratePerDay === ratePerDay) return { ok: true };
      await store.setSetting(tx, 'ratePerMin', ratePerMin, date());
      await store.setSetting(tx, 'ratePerDay', ratePerDay, date());
      await append(tx, actor, 'setting_changed', 'rate_limits', 'ok', { from: `${s.ratePerMin}/${s.ratePerDay}`, to: `${ratePerMin}/${ratePerDay}` });
      return { ok: true };
    });
  }

  // ---- reading an API description (US5, FR-029, FR-031) ----

  // One GET of <base>/openapi.json. Only GET operations that pass the hard denylist are returned, as path, method,
  // summary and parameter names and types; nothing else of the document leaves the server.
  async function readSpec(actor, upstreamId) {
    const upstream = await store.getUpstream(reader, upstreamId);
    if (!upstream) return fail('not_found');
    const slot = executor ? await executor.withSlot(() => executor.get(`${upstream.baseUrl}/openapi.json`)) : { ok: false };
    let doc = null;
    if (slot.ok && slot.value.ok) {
      try { doc = JSON.parse(slot.value.text); } catch { doc = null; }
    }
    const paths = doc && doc.paths && typeof doc.paths === 'object' ? doc.paths : null;
    const endpoints = [];
    let hidden = 0;
    if (paths) {
      for (const [path, ops] of Object.entries(paths)) {
        for (const [method, op] of Object.entries(ops || {})) {
          if (method.toLowerCase() !== 'get') { hidden += 1; continue; }
          const verdict = denylist.check(path);
          if (!verdict.ok && !verdict.soft) { hidden += 1; continue; }
          endpoints.push({
            method: 'GET', path: String(path).slice(0, 300), summary: String((op && op.summary) || '').slice(0, 120), soft: !verdict.ok,
            params: (Array.isArray(op && op.parameters) ? op.parameters : []).slice(0, 10).map(p => ({
              name: String(p.name || '').slice(0, 40), in: p.in === 'path' ? 'path' : 'query',
              type: p.schema && p.schema.type === 'integer' ? 'int' : 'name',
            })),
          });
          if (endpoints.length >= 300) break;
        }
      }
    }
    try {
      await transaction(tx => append(tx, actor, 'upstream_spec_read', `UP-${upstreamId}`, paths ? 'ok' : 'error',
        paths ? { endpoints: endpoints.length, hidden } : null));
    } catch (err) {
      log.error(`spec read not recorded (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
    if (!paths) {
      log.info('API description not read', actor.ref);
      return fail('unavailable');
    }
    endpoints.sort((a, b) => (a.path < b.path ? -1 : 1));
    return { ok: true, endpoints, hidden };
  }

  // ---- the seed (research G10; FR-027, FR-027b) ----

  // Adds what is missing from the seed file once per file version. Grants nothing. A deleted seed command stays deleted.
  async function seed(data, { upstreamHost }) {
    const actor = { username: 'system', ref: newRef('A'), system: true };
    const out = await change(actor, 'catalog seed', async tx => {
      const settings = await store.getSettings(tx, { forUpdate: true });
      if (settings.seedVersion >= data.version) return { ok: true, seeded: false };
      const listIds = new Map((await store.listValueLists(tx)).map(l => [l.name.toUpperCase(), l.id]));
      for (const list of data.valueLists || []) {
        if (listIds.has(list.name.toUpperCase())) continue;
        const id = await store.insertValueList(tx, list.name, date());
        await store.addItems(tx, id, list.items || []);
        listIds.set(list.name.toUpperCase(), id);
      }
      const upstreamIds = new Map();
      for (const u of data.upstreams) {
        const found = await store.getUpstreamByName(tx, u.name);
        if (found) { upstreamIds.set(u.name, found.id); continue; }
        const url = upstreamUrl.parse(`http://${upstreamHost}:${u.port}`);
        if (!url.ok) throw Object.assign(new Error('seed upstream'), { code: 'SEED_UPSTREAM' });
        upstreamIds.set(u.name, await store.insertUpstream(tx, { name: u.name, baseUrl: url.base, enabled: true }, date()));
      }
      let added = 0;
      for (const c of data.commands) {
        if (await store.findKeyword(tx, c.keyword)) continue;
        const params = c.params.map(p => (p.source && p.source.kind === 'list' && p.source.list
          ? { ...p, source: { kind: 'list', listId: listIds.get(p.source.list.toUpperCase()) } } : p));
        const id = await store.insertCommand(tx, {
          upstreamId: upstreamIds.get(c.upstream), pathTemplate: c.path, descriptionEn: c.descriptionEn, descriptionMs: c.descriptionMs,
          example: c.example, params, output: c.output, timeoutS: c.liveDevice ? 60 : 15, liveDevice: c.liveDevice,
          cacheTtlS: c.cacheTtlS || 0, ratePerMin: null, ratePerDay: null, allowSensitivePath: false, enabled: c.enabled,
        }, date());
        await store.setKeywords(tx, id, parseKeywords([c.keyword, ...(c.aliases || [])]));
        added += 1;
      }
      await store.setSetting(tx, 'seedVersion', data.version, date());
      await append(tx, actor, 'command_changed', null, 'ok', { change: 'seeded', count: added });
      return { ok: true, seeded: true, commands: added, upstreams: upstreamIds.size };
    });
    if (out.ok && out.seeded) log.info(`catalog seeded (${out.commands} commands, ${out.upstreams} upstreams)`, actor.ref);
    else if (!out.ok) log.error('catalog seed failed', actor.ref);
    return out;
  }

  return {
    createCommand, updateCommand, setEnabled, deleteCommand, listCommands, getCommand,
    listUpstreams, createUpstream, updateUpstream, deleteUpstream,
    listValueLists, valueListItems, createList, updateList, deleteList,
    roleCommands, setRoleCommands, grantUpstream, roleLimits, setRoleLimits, limits, setLimits,
    readSpec, seed,
  };
}

module.exports = { createCatalogService, parseKeywords, blockedReason, RESERVED };
