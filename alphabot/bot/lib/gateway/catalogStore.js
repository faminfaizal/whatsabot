'use strict';
// SQL store for the command catalog (specs/004-command-gateway/data-model.md): upstreams, commands and their keywords,
// role grants, value lists, the per-role limit columns, the four settings rows this feature adds and the day count read
// from the audit log. The only SQL for these tables. Prepared statements only (`execute`), fully qualified table names.
// Every function takes `x`, anything with execute(sql, params): the pool or a transaction's tx.
// test/helpers/fakeCatalogStore.js implements the same interface in memory.
//
// `IN (?, ?, …)` placeholder lists are built from the number of values, never from the values.

const lockClause = ({ forUpdate = false } = {}) => (forUpdate ? ' FOR UPDATE' : '');
const holes = n => Array.from({ length: n }, () => '?').join(', ');
const bool = v => Boolean(Number(v));
const num = v => (v === null || v === undefined ? null : Number(v));
const parseJson = v => (typeof v === 'string' ? JSON.parse(v) : v);

const SETTING_NAMES = Object.freeze({ ratePerMin: 'rate_per_min', ratePerDay: 'rate_per_day', seedVersion: 'catalog_seed_version', allowIface: 'allow_iface' });
// The events that count towards a user's daily limit (research G7). A rate_limited record does not.
const COUNTED_EVENTS = Object.freeze(['command_ok', 'command_error', 'command_denied']);

const toUpstream = r => (r ? { id: Number(r.id), name: r.name, baseUrl: r.base_url, enabled: bool(r.enabled),
  commandCount: r.command_count === undefined ? undefined : Number(r.command_count) } : null);

const COMMAND_COLS = `c.id, c.upstream_id, c.path_template, c.description_en, c.description_ms, c.example, c.params, c.output,
  c.timeout_s, c.live_device, c.cache_ttl_s, c.rate_per_min, c.rate_per_day, c.allow_sensitive_path, c.enabled, c.version`;
const toCommand = (r, keywords = []) => (r ? {
  id: Number(r.id), upstreamId: Number(r.upstream_id), pathTemplate: r.path_template, descriptionEn: r.description_en,
  descriptionMs: r.description_ms, example: r.example, params: parseJson(r.params), output: parseJson(r.output),
  timeoutS: Number(r.timeout_s), liveDevice: bool(r.live_device), cacheTtlS: Number(r.cache_ttl_s),
  ratePerMin: num(r.rate_per_min), ratePerDay: num(r.rate_per_day), allowSensitivePath: bool(r.allow_sensitive_path),
  enabled: bool(r.enabled), version: Number(r.version), keywords,
} : null);

// Command field name → column, for inserts and updates.
const COMMAND_FIELDS = Object.freeze({
  upstreamId: 'upstream_id', pathTemplate: 'path_template', descriptionEn: 'description_en', descriptionMs: 'description_ms',
  example: 'example', params: 'params', output: 'output', timeoutS: 'timeout_s', liveDevice: 'live_device', cacheTtlS: 'cache_ttl_s',
  ratePerMin: 'rate_per_min', ratePerDay: 'rate_per_day', allowSensitivePath: 'allow_sensitive_path', enabled: 'enabled',
});
const columnValue = (field, v) => {
  if (field === 'params' || field === 'output') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v === undefined ? null : v;
};

const keywordRows = rows => {
  const byCommand = new Map();
  for (const r of rows) {
    const id = Number(r.command_id);
    if (!byCommand.has(id)) byCommand.set(id, []);
    byCommand.get(id).push({ keyword: r.keyword, isPrimary: bool(r.is_primary) });
  }
  for (const list of byCommand.values()) list.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || (a.keyword < b.keyword ? -1 : 1));
  return byCommand;
};

const catalogStore = {
  // ---- upstreams ----
  async listUpstreams(x) {
    const [rows] = await x.execute(`SELECT u.id, u.name, u.base_url, u.enabled,
      (SELECT COUNT(*) FROM alphabot.commands c WHERE c.upstream_id = u.id) AS command_count
      FROM alphabot.upstreams u ORDER BY u.name, u.id`);
    return rows.map(toUpstream);
  },
  async getUpstream(x, id, opts) {
    const [rows] = await x.execute(`SELECT id, name, base_url, enabled FROM alphabot.upstreams WHERE id = ?${lockClause(opts)}`, [id]);
    return toUpstream(rows[0]);
  },
  async getUpstreamByName(x, name) {
    const [rows] = await x.execute('SELECT id, name, base_url, enabled FROM alphabot.upstreams WHERE name = ?', [name]);
    return toUpstream(rows[0]);
  },
  // A duplicate name (ignoring case) fails with ER_DUP_ENTRY on uq_upstreams_name. → id
  async insertUpstream(x, { name, baseUrl, enabled = true }, now) {
    const [res] = await x.execute('INSERT INTO alphabot.upstreams (name, base_url, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [name, baseUrl, enabled ? 1 : 0, now, now]);
    return Number(res.insertId);
  },
  async updateUpstream(x, id, fields, now) {
    const columns = { name: 'name', baseUrl: 'base_url', enabled: 'enabled' };
    const keys = Object.keys(columns).filter(k => fields[k] !== undefined);
    if (!keys.length) return 0;
    const [res] = await x.execute(`UPDATE alphabot.upstreams SET ${keys.map(k => `${columns[k]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      [...keys.map(k => columnValue(k, fields[k])), now, id]);
    return res.affectedRows;
  },
  // Fails with ER_ROW_IS_REFERENCED_2 while commands use it.
  async deleteUpstream(x, id) {
    const [res] = await x.execute('DELETE FROM alphabot.upstreams WHERE id = ?', [id]);
    return res.affectedRows;
  },

  // ---- commands ----
  async listCommands(x) {
    const [rows] = await x.execute(`SELECT ${COMMAND_COLS} FROM alphabot.commands c ORDER BY c.id`);
    const [keys] = await x.execute('SELECT keyword, command_id, is_primary FROM alphabot.command_keywords');
    const byCommand = keywordRows(keys);
    return rows.map(r => toCommand(r, byCommand.get(Number(r.id)) || []));
  },
  async getCommand(x, id, opts) {
    const [rows] = await x.execute(`SELECT ${COMMAND_COLS} FROM alphabot.commands c WHERE c.id = ?${lockClause(opts)}`, [id]);
    if (!rows.length) return null;
    const [keys] = await x.execute('SELECT keyword, command_id, is_primary FROM alphabot.command_keywords WHERE command_id = ?', [id]);
    return toCommand(rows[0], keywordRows(keys).get(Number(rows[0].id)) || []);
  },
  async insertCommand(x, fields, now) {
    const keys = Object.keys(COMMAND_FIELDS).filter(k => fields[k] !== undefined);
    const [res] = await x.execute(
      `INSERT INTO alphabot.commands (${keys.map(k => COMMAND_FIELDS[k]).join(', ')}, created_at, updated_at) VALUES (${holes(keys.length)}, ?, ?)`,
      [...keys.map(k => columnValue(k, fields[k])), now, now]);
    return Number(res.insertId);
  },
  // Bumps `version` on every change.
  async updateCommand(x, id, fields, now) {
    const keys = Object.keys(COMMAND_FIELDS).filter(k => fields[k] !== undefined);
    const sets = [...keys.map(k => `${COMMAND_FIELDS[k]} = ?`), 'version = version + 1', 'updated_at = ?'];
    const [res] = await x.execute(`UPDATE alphabot.commands SET ${sets.join(', ')} WHERE id = ?`,
      [...keys.map(k => columnValue(k, fields[k])), now, id]);
    return res.affectedRows;
  },
  async deleteCommand(x, id) {
    const [res] = await x.execute('DELETE FROM alphabot.commands WHERE id = ?', [id]);
    return res.affectedRows;
  },
  // Replaces a command's keywords. A keyword another command has fails with ER_DUP_ENTRY.
  async setKeywords(x, commandId, keywords) {
    await x.execute('DELETE FROM alphabot.command_keywords WHERE command_id = ?', [commandId]);
    for (const k of keywords) {
      await x.execute('INSERT INTO alphabot.command_keywords (keyword, command_id, is_primary) VALUES (?, ?, ?)',
        [k.keyword, commandId, k.isPrimary ? 1 : 0]);
    }
  },
  async findKeyword(x, keyword) {
    const [rows] = await x.execute('SELECT command_id FROM alphabot.command_keywords WHERE keyword = ?', [keyword]);
    return rows.length ? Number(rows[0].command_id) : null;
  },

  // ---- role grants ----
  async listGrants(x) {
    const [rows] = await x.execute('SELECT role_id, command_id FROM alphabot.role_commands');
    return rows.map(r => ({ roleId: Number(r.role_id), commandId: Number(r.command_id) }));
  },
  async grantsOfRole(x, roleId, opts) {
    const [rows] = await x.execute(`SELECT command_id FROM alphabot.role_commands WHERE role_id = ?${lockClause(opts)}`, [roleId]);
    return rows.map(r => Number(r.command_id));
  },
  async addGrants(x, roleId, commandIds) {
    let added = 0;
    for (const id of commandIds) {
      const [res] = await x.execute('INSERT IGNORE INTO alphabot.role_commands (role_id, command_id) VALUES (?, ?)', [roleId, id]);
      added += res.affectedRows;
    }
    return added;
  },
  async removeGrants(x, roleId, commandIds) {
    if (!commandIds.length) return 0;
    const [res] = await x.execute(`DELETE FROM alphabot.role_commands WHERE role_id = ? AND command_id IN (${holes(commandIds.length)})`,
      [roleId, ...commandIds]);
    return res.affectedRows;
  },

  // ---- value lists ----
  async listValueLists(x) {
    const [rows] = await x.execute(`SELECT v.id, v.name, (SELECT COUNT(*) FROM alphabot.value_list_items i WHERE i.list_id = v.id) AS item_count
      FROM alphabot.value_lists v ORDER BY v.name, v.id`);
    return rows.map(r => ({ id: Number(r.id), name: r.name, itemCount: Number(r.item_count) }));
  },
  async getValueList(x, id, opts) {
    const [rows] = await x.execute(`SELECT id, name FROM alphabot.value_lists WHERE id = ?${lockClause(opts)}`, [id]);
    return rows.length ? { id: Number(rows[0].id), name: rows[0].name } : null;
  },
  async listItems(x, listId) {
    const [rows] = await x.execute('SELECT value FROM alphabot.value_list_items WHERE list_id = ? ORDER BY value', [listId]);
    return rows.map(r => r.value);
  },
  async allItems(x) {
    const [rows] = await x.execute('SELECT list_id, value FROM alphabot.value_list_items ORDER BY list_id, value');
    return rows.map(r => ({ listId: Number(r.list_id), value: r.value }));
  },
  async insertValueList(x, name, now) {
    const [res] = await x.execute('INSERT INTO alphabot.value_lists (name, created_at, updated_at) VALUES (?, ?, ?)', [name, now, now]);
    return Number(res.insertId);
  },
  async renameValueList(x, id, name, now) {
    const [res] = await x.execute('UPDATE alphabot.value_lists SET name = ?, updated_at = ? WHERE id = ?', [name, now, id]);
    return res.affectedRows;
  },
  async deleteValueList(x, id) {
    const [res] = await x.execute('DELETE FROM alphabot.value_lists WHERE id = ?', [id]);
    return res.affectedRows;
  },
  async addItems(x, listId, values) {
    let added = 0;
    for (const value of values) {
      const [res] = await x.execute('INSERT IGNORE INTO alphabot.value_list_items (list_id, value) VALUES (?, ?)', [listId, value]);
      added += res.affectedRows;
    }
    return added;
  },
  async removeItems(x, listId, values) {
    if (!values.length) return 0;
    const [res] = await x.execute(`DELETE FROM alphabot.value_list_items WHERE list_id = ? AND value IN (${holes(values.length)})`,
      [listId, ...values]);
    return res.affectedRows;
  },
  async countItems(x, listId) {
    const [[r]] = await x.execute('SELECT COUNT(*) AS n FROM alphabot.value_list_items WHERE list_id = ?', [listId]);
    return Number(r.n);
  },

  // ---- role limits ----
  async listRoleLimits(x) {
    const [rows] = await x.execute('SELECT id, rate_per_min, rate_per_day FROM alphabot.roles');
    return rows.map(r => ({ roleId: Number(r.id), ratePerMin: num(r.rate_per_min), ratePerDay: num(r.rate_per_day) }));
  },
  // → { ratePerMin, ratePerDay }, or null when there is no such role
  async getRoleLimits(x, roleId, opts) {
    const [rows] = await x.execute(`SELECT rate_per_min, rate_per_day FROM alphabot.roles WHERE id = ?${lockClause(opts)}`, [roleId]);
    return rows.length ? { ratePerMin: num(rows[0].rate_per_min), ratePerDay: num(rows[0].rate_per_day) } : null;
  },
  async setRoleLimits(x, roleId, { ratePerMin, ratePerDay }, now) {
    const [res] = await x.execute('UPDATE alphabot.roles SET rate_per_min = ?, rate_per_day = ?, updated_at = ? WHERE id = ?',
      [ratePerMin, ratePerDay, now, roleId]);
    return res.affectedRows;
  },

  // ---- settings ----
  // → { ratePerMin, ratePerDay, seedVersion, allowIface }
  async getSettings(x, opts) {
    const names = Object.values(SETTING_NAMES);
    const [rows] = await x.execute(`SELECT name, value FROM alphabot.settings WHERE name IN (${holes(names.length)})${lockClause(opts)}`, names);
    const by = new Map(rows.map(r => [r.name, r.value]));
    return {
      ratePerMin: Number(by.get('rate_per_min') || 10),
      ratePerDay: Number(by.get('rate_per_day') || 150),
      seedVersion: Number(by.get('catalog_seed_version') || 0),
      allowIface: by.get('allow_iface') === '1',
    };
  },
  async setSetting(x, key, value, now) {
    const name = SETTING_NAMES[key];
    if (!name) throw new TypeError('unknown setting');
    const text = typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
    await x.execute(`INSERT INTO alphabot.settings (name, value, updated_at) VALUES (?, ?, ?) AS new
      ON DUPLICATE KEY UPDATE value = new.value, updated_at = new.updated_at`, [name, text, now]);
  },

  // ---- the day count (research G7; constitution V) ----
  // A user's counted command records since `since`. With `command`, only that command's; with `exclude`, every command
  // except those listed (the ones that have their own limit). Uses ix_audit_event_ts.
  async countCommandEvents(x, { actorId, since, command = null, exclude = [] }) {
    const where = [`event IN (${holes(COUNTED_EVENTS.length)})`, 'ts >= ?', 'actor_id = ?'];
    const args = [...COUNTED_EVENTS, since, actorId];
    if (command !== null) { where.push('command = ?'); args.push(command); }
    if (exclude.length) { where.push(`(command IS NULL OR command NOT IN (${holes(exclude.length)}))`); args.push(...exclude); }
    const [[r]] = await x.execute(`SELECT COUNT(*) AS n FROM alphabot_audit.audit_log WHERE ${where.join(' AND ')}`, args);
    return Number(r.n);
  },
};

module.exports = { catalogStore, COUNTED_EVENTS, SETTING_NAMES };
