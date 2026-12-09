'use strict';
// In-memory twin of lib/gateway/catalogStore.js: the same functions and return shapes, the same unique keys (upstream and
// value list names ignoring case, keywords across every command), cascades (deleting a command removes its keywords and
// grants; deleting a list removes its items) and the RESTRICT on deleting an upstream that has commands. `x` is ignored.
// snapshot()/restore() let a fake transaction roll back.
//
// Roles come from the fake registration store (`regStore._db().roles`), as the real store reads `roles`. The day count
// reads the committed audit records of the fake env (`env.records`, stamped in `env.timeOf`).

const { COUNTED_EVENTS } = require('../../lib/gateway/catalogStore');

const dup = key => Object.assign(new Error(`Duplicate entry for key '${key}'`), { code: 'ER_DUP_ENTRY' });
const noParent = () => Object.assign(new Error('Cannot add or update a child row'), { code: 'ER_NO_REFERENCED_ROW_2' });
const referenced = () => Object.assign(new Error('Cannot delete or update a parent row'), { code: 'ER_ROW_IS_REFERENCED_2' });
const lower = s => String(s).toLowerCase();
const clone = v => (v === undefined || v === null ? v : structuredClone(v));

function createFakeCatalogStore(regStore, env = null) {
  let db = {
    upstreams: new Map(), commands: new Map(), keywords: new Map(), grants: new Set(), lists: new Map(), items: new Set(),
    roleLimits: new Map(), settings: { ratePerMin: 10, ratePerDay: 150, seedVersion: 0, allowIface: false },
    next: { upstreams: 1, commands: 1, lists: 1 },
  };
  const roles = () => regStore._db().roles;
  const gk = (r, c) => `${r}:${c}`;
  const ik = (l, v) => `${l}\u0000${lower(v)}`;
  const keywordsOf = id => [...db.keywords.entries()].filter(([, k]) => k.commandId === id)
    .map(([keyword, k]) => ({ keyword, isPrimary: k.isPrimary }))
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || (a.keyword < b.keyword ? -1 : 1));
  const commandOut = c => ({ ...clone(c), keywords: keywordsOf(c.id) });
  const byName = (a, b) => (lower(a.name) < lower(b.name) ? -1 : lower(a.name) > lower(b.name) ? 1 : a.id - b.id);
  const upstreamOut = u => ({ id: u.id, name: u.name, baseUrl: u.baseUrl, enabled: u.enabled,
    commandCount: [...db.commands.values()].filter(c => c.upstreamId === u.id).length });
  const grantList = () => [...db.grants].map(k => k.split(':').map(Number)).filter(([r]) => roles().has(r))
    .map(([roleId, commandId]) => ({ roleId, commandId }));

  const store = {
    snapshot: () => structuredClone(db),
    restore: snap => { db = structuredClone(snap); },
    _db: () => db,

    // ---- upstreams ----
    async listUpstreams() { return [...db.upstreams.values()].sort(byName).map(upstreamOut); },
    async getUpstream(_x, id) { const u = db.upstreams.get(Number(id)); return u ? upstreamOut(u) : null; },
    async getUpstreamByName(_x, name) {
      const u = [...db.upstreams.values()].find(o => lower(o.name) === lower(name));
      return u ? upstreamOut(u) : null;
    },
    async insertUpstream(_x, { name, baseUrl, enabled = true }) {
      if ([...db.upstreams.values()].some(o => lower(o.name) === lower(name))) throw dup('upstreams.uq_upstreams_name');
      const id = db.next.upstreams++;
      db.upstreams.set(id, { id, name, baseUrl, enabled: Boolean(enabled) });
      return id;
    },
    async updateUpstream(_x, id, fields) {
      const u = db.upstreams.get(Number(id));
      if (!u) return 0;
      if (fields.name !== undefined && [...db.upstreams.values()].some(o => o.id !== u.id && lower(o.name) === lower(fields.name))) {
        throw dup('upstreams.uq_upstreams_name');
      }
      for (const k of ['name', 'baseUrl', 'enabled']) if (fields[k] !== undefined) u[k] = fields[k];
      return 1;
    },
    async deleteUpstream(_x, id) {
      if ([...db.commands.values()].some(c => c.upstreamId === Number(id))) throw referenced();
      return db.upstreams.delete(Number(id)) ? 1 : 0;
    },

    // ---- commands ----
    async listCommands() { return [...db.commands.values()].sort((a, b) => a.id - b.id).map(commandOut); },
    async getCommand(_x, id) { const c = db.commands.get(Number(id)); return c ? commandOut(c) : null; },
    async insertCommand(_x, fields) {
      if (!db.upstreams.has(fields.upstreamId)) throw noParent();
      const id = db.next.commands++;
      db.commands.set(id, { id, upstreamId: fields.upstreamId, pathTemplate: fields.pathTemplate, descriptionEn: fields.descriptionEn,
        descriptionMs: fields.descriptionMs, example: fields.example || '', params: clone(fields.params), output: clone(fields.output),
        timeoutS: fields.timeoutS || 15, liveDevice: Boolean(fields.liveDevice), cacheTtlS: fields.cacheTtlS || 0,
        ratePerMin: fields.ratePerMin ?? null, ratePerDay: fields.ratePerDay ?? null,
        allowSensitivePath: Boolean(fields.allowSensitivePath), enabled: fields.enabled === undefined ? true : Boolean(fields.enabled), version: 1 });
      return id;
    },
    async updateCommand(_x, id, fields) {
      const c = db.commands.get(Number(id));
      if (!c) return 0;
      if (fields.upstreamId !== undefined && !db.upstreams.has(fields.upstreamId)) throw noParent();
      for (const [k, v] of Object.entries(fields)) if (v !== undefined) c[k] = clone(v);
      c.version += 1;
      return 1;
    },
    async deleteCommand(_x, id) {
      if (!db.commands.delete(Number(id))) return 0;
      for (const [k, v] of db.keywords) if (v.commandId === Number(id)) db.keywords.delete(k);
      for (const k of db.grants) if (k.endsWith(`:${Number(id)}`)) db.grants.delete(k);
      return 1;
    },
    async setKeywords(_x, commandId, keywords) {
      for (const [k, v] of db.keywords) if (v.commandId === commandId) db.keywords.delete(k);
      for (const k of keywords) {
        if (db.keywords.has(k.keyword.toUpperCase())) throw dup('command_keywords.PRIMARY');
        db.keywords.set(k.keyword.toUpperCase(), { commandId, isPrimary: Boolean(k.isPrimary) });
      }
    },
    async findKeyword(_x, keyword) { const k = db.keywords.get(keyword.toUpperCase()); return k ? k.commandId : null; },

    // ---- role grants ----
    async listGrants() { return grantList(); },
    async grantsOfRole(_x, roleId) { return grantList().filter(g => g.roleId === Number(roleId)).map(g => g.commandId); },
    async addGrants(_x, roleId, commandIds) {
      if (!roles().has(Number(roleId))) throw noParent();
      let added = 0;
      for (const id of commandIds) {
        if (!db.commands.has(Number(id))) continue;   // INSERT IGNORE turns a missing parent into a warning
        if (!db.grants.has(gk(roleId, id))) { db.grants.add(gk(roleId, id)); added += 1; }
      }
      return added;
    },
    async removeGrants(_x, roleId, commandIds) {
      let removed = 0;
      for (const id of commandIds) if (db.grants.delete(gk(roleId, id))) removed += 1;
      return removed;
    },

    // ---- value lists ----
    async listValueLists() {
      return [...db.lists.values()].sort(byName).map(l => ({ id: l.id, name: l.name,
        itemCount: [...db.items].filter(k => k.startsWith(`${l.id}\u0000`)).length }));
    },
    async getValueList(_x, id) { const l = db.lists.get(Number(id)); return l ? { id: l.id, name: l.name } : null; },
    async listItems(_x, listId) { return [...(db.lists.get(Number(listId))?.values.values() || [])].sort(); },
    async allItems() {
      return [...db.lists.values()].flatMap(l => [...l.values.values()].sort().map(value => ({ listId: l.id, value })));
    },
    async insertValueList(_x, name) {
      if ([...db.lists.values()].some(l => lower(l.name) === lower(name))) throw dup('value_lists.uq_value_lists_name');
      const id = db.next.lists++;
      db.lists.set(id, { id, name, values: new Map() });
      return id;
    },
    async renameValueList(_x, id, name) {
      if ([...db.lists.values()].some(l => l.id !== Number(id) && lower(l.name) === lower(name))) throw dup('value_lists.uq_value_lists_name');
      const l = db.lists.get(Number(id));
      if (!l) return 0;
      l.name = name;
      return 1;
    },
    async deleteValueList(_x, id) {
      for (const k of db.items) if (k.startsWith(`${Number(id)}\u0000`)) db.items.delete(k);
      return db.lists.delete(Number(id)) ? 1 : 0;
    },
    async addItems(_x, listId, values) {
      const l = db.lists.get(Number(listId));
      if (!l) throw noParent();
      let added = 0;
      for (const v of values) {
        const key = ik(listId, v);
        if (!db.items.has(key)) { db.items.add(key); l.values.set(lower(v), v); added += 1; }
      }
      return added;
    },
    async removeItems(_x, listId, values) {
      const l = db.lists.get(Number(listId));
      let removed = 0;
      for (const v of values) {
        if (db.items.delete(ik(listId, v))) { l.values.delete(lower(v)); removed += 1; }
      }
      return removed;
    },
    async countItems(_x, listId) { return db.lists.get(Number(listId))?.values.size || 0; },

    // ---- role limits ----
    async listRoleLimits() {
      return [...roles().keys()].map(roleId => ({ roleId, ...(db.roleLimits.get(roleId) || { ratePerMin: null, ratePerDay: null }) }));
    },
    async getRoleLimits(_x, roleId) {
      if (!roles().has(Number(roleId))) return null;
      return { ...(db.roleLimits.get(Number(roleId)) || { ratePerMin: null, ratePerDay: null }) };
    },
    async setRoleLimits(_x, roleId, { ratePerMin, ratePerDay }) {
      if (!roles().has(Number(roleId))) return 0;
      db.roleLimits.set(Number(roleId), { ratePerMin, ratePerDay });
      return 1;
    },

    // ---- settings ----
    async getSettings() { return { ...db.settings }; },
    async setSetting(_x, key, value) {
      if (!(key in db.settings)) throw new TypeError('unknown setting');
      db.settings[key] = value;
    },

    // ---- the day count ----
    async countCommandEvents(_x, { actorId, since, command = null, exclude = [] }) {
      if (!env) return 0;
      return env.records.filter(r => COUNTED_EVENTS.includes(r.event) && r.actor_id === actorId
        && (env.timeOf.get(r) ?? 0) >= since.getTime()
        && (command === null || r.command === command)
        && (!exclude.length || r.command === null || r.command === undefined || !exclude.includes(r.command))).length;
    },
  };
  return store;
}

module.exports = { createFakeCatalogStore };
