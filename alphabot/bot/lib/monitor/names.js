'use strict';
// Names next to user refs (feature 005, research M3; FR-003). Names are joined when records are read, never written into
// the audit. Only `id` and `name` are read from the users table (auditQuery.names); a purged user, or a ref that is not a
// user, gets no name.

const USER_REF_RE = /^U-(\d{1,9})$/;

// The users' ids named by the actor and target of these rows.
function userIdsOf(rows) {
  const ids = new Set();
  for (const r of rows) {
    for (const ref of [r.actor_id, r.target]) {
      const m = typeof ref === 'string' ? USER_REF_RE.exec(ref) : null;
      if (m) ids.add(Number(m[1]));
    }
  }
  return [...ids];
}

// A function ref -> name | null for these rows: one names() read for the whole set.
async function nameLookup(query, reader, rows) {
  const ids = userIdsOf(rows);
  const byId = ids.length ? await query.names(reader, ids) : new Map();
  return ref => {
    const m = typeof ref === 'string' ? USER_REF_RE.exec(ref) : null;
    return m ? byId.get(Number(m[1])) || null : null;
  };
}

// Upstream id (as stored in the audit) -> catalog name, for the upstreams that still exist.
async function upstreamNames(view, log) {
  try {
    const snap = await view.snapshot();
    return new Map([...snap.upstreams].map(([id, u]) => [String(id), u.name]));
  } catch {
    if (log) log.warn('upstream names unavailable');
    return new Map();
  }
}

const parseJson = text => {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch { return null; }
};

const iso = ts => (ts ? new Date(ts).toISOString() : null);

module.exports = { nameLookup, upstreamNames, userIdsOf, parseJson, iso, USER_REF_RE };
