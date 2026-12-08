'use strict';
// Role management (feature 002 US4; FR-036, FR-037; research W16). Each change commits with its role_changed record
// (target R-<id>, detail change/from/to with role names only). The FR-037 rules are checked inside the transaction
// with the rows locked (FOR UPDATE), so two admins can't break them together:
//   - the default role can't be disabled or deleted, and only an enabled role can become the default
//   - at least one role stays enabled
//   - a role any user holds can't be deleted
// A change refused by these rules writes a denied role_changed with the change it tried.
//
// Results: { ok: true, id? } or { ok: false, code: 'invalid' | 'not_found' | 'taken' | 'default_role' | 'last_enabled'
// | 'in_use' | 'disabled_role' | 'unavailable', users? }.

const NAME_RE = /^[A-Za-z0-9-]{2,20}$/;
const fail = (code, extra = {}) => ({ ok: false, code, ...extra });
const errCode = err => (err && (err.code || err.name)) || 'unknown';

class RuleRefusal extends Error {
  constructor(code, change, extra = {}) { super(code); this.code = code; this.change = change; this.extra = extra; }
}

function createRoleService({ store, audit, transaction, reader, now = Date.now, log }) {
  const date = () => new Date(now());
  const record = (tx, actor, target, result, detail) => audit.append(tx, { request_id: actor.ref, actor_type: 'admin',
    actor_id: actor.username, event: 'role_changed', target, result, detail });

  // Runs a change; a RuleRefusal rolls it back and writes its denied record in a second transaction.
  async function run(actor, target, fn) {
    try {
      return await transaction(tx => fn(tx));
    } catch (err) {
      if (err instanceof RuleRefusal) {
        try {
          await transaction(tx => record(tx, actor, target, 'denied', { change: err.change }));
        } catch (e) {
          log.error(`refused role change not recorded (${errCode(e)})`, actor.ref);
          return fail('unavailable');
        }
        return fail(err.code, err.extra);
      }
      if (err && err.code === 'ER_DUP_ENTRY') return fail('taken');
      log.error(`role change failed (${errCode(err)})`, actor.ref);
      return fail('unavailable');
    }
  }

  const validName = name => typeof name === 'string' && NAME_RE.test(name.trim());
  const validDescription = d => d === undefined || (typeof d === 'string' && d.length <= 200);

  // actor: { username, ref }
  async function create(actor, { name, description = '' }) {
    if (!validName(name) || !validDescription(description)) return fail('invalid');
    const upper = name.trim().toUpperCase();
    return run(actor, null, async tx => {
      const id = await store.insertRole(tx, { name: upper, description: description.trim(), enabled: true, groupGrantable: false }, date());
      await record(tx, actor, `R-${id}`, 'ok', { change: 'created', to: upper });
      return { ok: true, id };
    });
  }

  // fields: any of name, description, enabled (boolean), groupGrantable (boolean). One record per changed field.
  async function update(actor, id, fields) {
    const { name, description, enabled, groupGrantable } = fields;
    if ((name !== undefined && !validName(name)) || !validDescription(description)
      || (enabled !== undefined && typeof enabled !== 'boolean')
      || (groupGrantable !== undefined && typeof groupGrantable !== 'boolean')) return fail('invalid');
    const target = `R-${id}`;
    return run(actor, target, async tx => {
      const role = await store.getRole(tx, id, { forUpdate: true });
      if (!role) return fail('not_found');
      const settings = await store.getRegSettings(tx);
      const changes = [];
      const set = {};
      if (name !== undefined && name.trim().toUpperCase() !== role.name) {
        set.name = name.trim().toUpperCase();
        changes.push({ change: 'renamed', from: role.name, to: set.name });
      }
      if (description !== undefined && description.trim() !== role.description) {
        set.description = description.trim();
        changes.push({ change: 'described' });
      }
      if (enabled !== undefined && enabled !== role.enabled) {
        if (!enabled) {
          if (role.id === settings.defaultRoleId) throw new RuleRefusal('default_role', 'disabled');
          if (await store.countEnabledRoles(tx) <= 1) throw new RuleRefusal('last_enabled', 'disabled');
        }
        set.enabled = enabled;
        changes.push({ change: enabled ? 'enabled' : 'disabled' });
      }
      if (groupGrantable !== undefined && groupGrantable !== role.groupGrantable) {
        set.groupGrantable = groupGrantable;
        changes.push({ change: 'grantable', to: groupGrantable ? 'on' : 'off' });
      }
      if (!changes.length) return { ok: true };
      await store.updateRole(tx, id, set, date());
      for (const detail of changes) await record(tx, actor, target, 'ok', detail);
      return { ok: true };
    });
  }

  async function makeDefault(actor, id) {
    const target = `R-${id}`;
    return run(actor, target, async tx => {
      const role = await store.getRole(tx, id, { forUpdate: true });
      if (!role) return fail('not_found');
      if (!role.enabled) throw new RuleRefusal('disabled_role', 'default');
      const settings = await store.getRegSettings(tx);
      if (settings.defaultRoleId === role.id) return { ok: true };
      const old = settings.defaultRoleId ? await store.getRole(tx, settings.defaultRoleId) : null;
      await store.setRegSetting(tx, 'defaultRoleId', role.id, date());
      await record(tx, actor, target, 'ok', { change: 'default', from: old ? old.name : null, to: role.name });
      return { ok: true };
    });
  }

  async function remove(actor, id) {
    const target = `R-${id}`;
    return run(actor, target, async tx => {
      const role = await store.getRole(tx, id, { forUpdate: true });
      if (!role) return fail('not_found');
      const settings = await store.getRegSettings(tx);
      if (role.id === settings.defaultRoleId) throw new RuleRefusal('default_role', 'deleted');
      if (role.enabled && await store.countEnabledRoles(tx) <= 1) throw new RuleRefusal('last_enabled', 'deleted');
      const out = await store.deleteRoleIfUnused(tx, id);
      if (out.missing) return fail('not_found');
      if (!out.deleted) throw new RuleRefusal('in_use', 'deleted', { users: out.users });
      await record(tx, actor, target, 'ok', { change: 'deleted', from: role.name });
      return { ok: true };
    });
  }

  async function list() {
    const [roles, settings] = await Promise.all([store.listRoles(reader), store.getRegSettings(reader)]);
    return roles.map(r => ({ id: r.id, name: r.name, description: r.description, enabled: r.enabled,
      groupGrantable: r.groupGrantable, isDefault: r.id === settings.defaultRoleId, userCount: r.userCount || 0 }));
  }

  return { create, update, makeDefault, remove, list };
}

module.exports = { createRoleService, NAME_RE };
