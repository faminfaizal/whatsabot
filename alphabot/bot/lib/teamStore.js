'use strict';
// SQL store for teams, memberships, team sends and deliveries (specs/003-teams-messaging/data-model.md). The only SQL for
// these five tables. Prepared statements only (`execute`), fully qualified table names. Every function takes `x`,
// anything with execute(sql, params): the pool or a transaction's tx. test/helpers/fakeTeamStore.js implements the same
// interface in memory.
//
// Rows come back as camelCase objects. LIMIT/OFFSET values and `IN (?, ?, …)` placeholder lists are built from checked
// integers, never from user text (the same rule as registrationStore.js).

const PAGE_MAX = 50;
const INSERT_CHUNK = 200;

const lockClause = ({ forUpdate = false } = {}) => (forUpdate ? ' FOR UPDATE' : '');
const holes = n => Array.from({ length: n }, () => '?').join(', ');
const ids = list => list.map(Number).filter(Number.isSafeInteger);

function pageArgs({ page = 1, pageSize = PAGE_MAX } = {}) {
  const size = Number.isSafeInteger(pageSize) && pageSize > 0 && pageSize <= PAGE_MAX ? pageSize : PAGE_MAX;
  const p = Number.isSafeInteger(page) && page > 0 ? page : 1;
  return { limit: size, offset: (p - 1) * size };
}

const toTeam = r => (r ? { id: Number(r.id), name: r.name, members: r.members === undefined ? undefined : Number(r.members) } : null);

const toSend = r => (r ? { id: Number(r.id), sentBy: r.sent_by, text: r.text, status: r.status, recipients: Number(r.recipients),
  skippedAtStart: Number(r.skipped_at_start), createdAt: r.created_at, startedAt: r.started_at, endedAt: r.ended_at,
  expiresAt: r.expires_at } : null);

const SEND_COLS = 'id, sent_by, text, status, recipients, skipped_at_start, created_at, started_at, ended_at, expires_at';

// The history's counts: a delivery on the wire counts as waiting.
function countsOf(rows) {
  const c = { waiting: 0, sending: 0, sent: 0, failed: 0, skipped: 0 };
  for (const r of rows) c[r.status] += Number(r.n);
  return c;
}
const publicCounts = c => ({ sent: c.sent, waiting: c.waiting + c.sending, failed: c.failed, skipped: c.skipped });

const teamStore = {
  // ---- teams ----
  async listTeams(x) {
    const [rows] = await x.execute(`SELECT t.id, t.name, (SELECT COUNT(*) FROM alphabot.user_teams ut WHERE ut.team_id = t.id) AS members
      FROM alphabot.teams t ORDER BY t.name, t.id`);
    return rows.map(toTeam);
  },

  async getTeam(x, id, opts) {
    const [rows] = await x.execute(`SELECT id, name FROM alphabot.teams WHERE id = ?${lockClause(opts)}`, [id]);
    return toTeam(rows[0]);
  },

  async getTeamsByIds(x, list) {
    const wanted = ids(list);
    if (!wanted.length) return [];
    const [rows] = await x.execute(`SELECT id, name FROM alphabot.teams WHERE id IN (${holes(wanted.length)})`, wanted);
    return rows.map(toTeam);
  },

  // A duplicate name (ignoring case) fails with ER_DUP_ENTRY on uq_teams_name. → id
  async insertTeam(x, name, now) {
    const [res] = await x.execute('INSERT INTO alphabot.teams (name, created_at, updated_at) VALUES (?, ?, ?)', [name, now, now]);
    return Number(res.insertId);
  },

  async renameTeam(x, id, name, now) {
    const [res] = await x.execute('UPDATE alphabot.teams SET name = ?, updated_at = ? WHERE id = ?', [name, now, id]);
    return res.affectedRows;
  },

  // Memberships go with the team (ON DELETE CASCADE). → { deleted, members }
  async deleteTeam(x, id) {
    const [found] = await x.execute('SELECT id FROM alphabot.teams WHERE id = ? FOR UPDATE', [id]);
    if (!found.length) return { deleted: false, members: 0 };
    const [[c]] = await x.execute('SELECT COUNT(*) AS n FROM alphabot.user_teams WHERE team_id = ?', [id]);
    await x.execute('DELETE FROM alphabot.teams WHERE id = ?', [id]);
    return { deleted: true, members: Number(c.n) };
  },

  // ---- memberships ----
  // → [{ teamId, name, optedOut }] ordered by team name
  async teamsOfUser(x, userId, opts) {
    const [rows] = await x.execute(`SELECT ut.team_id, t.name, ut.opted_out_at FROM alphabot.user_teams ut
      JOIN alphabot.teams t ON t.id = ut.team_id WHERE ut.user_id = ? ORDER BY t.name, t.id${lockClause(opts)}`, [userId]);
    return rows.map(r => ({ teamId: Number(r.team_id), name: r.name, optedOut: Boolean(r.opted_out_at) }));
  },

  // → [{ userId, teamId, name, optedOut }]
  async teamsOfUsers(x, userIds) {
    const wanted = ids(userIds);
    if (!wanted.length) return [];
    const [rows] = await x.execute(`SELECT ut.user_id, ut.team_id, t.name, ut.opted_out_at FROM alphabot.user_teams ut
      JOIN alphabot.teams t ON t.id = ut.team_id WHERE ut.user_id IN (${holes(wanted.length)}) ORDER BY t.name, t.id`, wanted);
    return rows.map(r => ({ userId: Number(r.user_id), teamId: Number(r.team_id), name: r.name, optedOut: Boolean(r.opted_out_at) }));
  },

  // → [{ userId, name, phone, state, accessExpiresAt, optedOut }] (owners and admins only, at the route)
  async membersOfTeam(x, teamId) {
    const [rows] = await x.execute(`SELECT u.id, u.name, u.phone, u.state, u.access_expires_at, ut.opted_out_at
      FROM alphabot.user_teams ut JOIN alphabot.users u ON u.id = ut.user_id WHERE ut.team_id = ? ORDER BY u.name, u.id`, [teamId]);
    return rows.map(r => ({ userId: Number(r.id), name: r.name, phone: r.phone, state: r.state,
      accessExpiresAt: r.access_expires_at, optedOut: Boolean(r.opted_out_at) }));
  },

  // The user's complete set of teams. The user's rows are locked, the difference is applied.
  // The caller has checked that every id exists. → { added: [ids], removed: [ids] }, both ascending
  async setUserTeams(x, userId, teamIds, now) {
    const [cur] = await x.execute('SELECT team_id FROM alphabot.user_teams WHERE user_id = ? FOR UPDATE', [userId]);
    const have = new Set(cur.map(r => Number(r.team_id)));
    const want = new Set(ids(teamIds));
    const added = [...want].filter(id => !have.has(id)).sort((a, b) => a - b);
    const removed = [...have].filter(id => !want.has(id)).sort((a, b) => a - b);
    for (const teamId of added) {
      await x.execute('INSERT INTO alphabot.user_teams (user_id, team_id, created_at) VALUES (?, ?, ?)', [userId, teamId, now]);
    }
    if (removed.length) {
      await x.execute(`DELETE FROM alphabot.user_teams WHERE user_id = ? AND team_id IN (${holes(removed.length)})`, [userId, ...removed]);
    }
    return { added, removed };
  },

  // Stop (true) or start (false) one membership. Changes the row only when its state differs. → affected rows (0 or 1)
  async setOptOut(x, userId, teamId, optedOut, now) {
    const sql = optedOut
      ? 'UPDATE alphabot.user_teams SET opted_out_at = ? WHERE user_id = ? AND team_id = ? AND opted_out_at IS NULL'
      : 'UPDATE alphabot.user_teams SET opted_out_at = NULL WHERE user_id = ? AND team_id = ? AND opted_out_at IS NOT NULL';
    const [res] = await x.execute(sql, optedOut ? [now, userId, teamId] : [userId, teamId]);
    return res.affectedRows;
  },

  async deleteUserMemberships(x, userId) {
    const [res] = await x.execute('DELETE FROM alphabot.user_teams WHERE user_id = ?', [userId]);
    return res.affectedRows;
  },

  // ---- sends ----
  // The members of the chosen teams, one row per membership. The service groups them by user (research T5).
  async recipientRows(x, teamIds) {
    const wanted = ids(teamIds);
    if (!wanted.length) return [];
    const [rows] = await x.execute(`SELECT ut.user_id, ut.team_id, ut.opted_out_at, u.phone, u.state, u.access_expires_at
      FROM alphabot.user_teams ut JOIN alphabot.users u ON u.id = ut.user_id
      WHERE ut.team_id IN (${holes(wanted.length)}) ORDER BY ut.user_id, ut.team_id`, wanted);
    return rows.map(r => ({ userId: Number(r.user_id), teamId: Number(r.team_id), optedOut: Boolean(r.opted_out_at),
      phone: r.phone, state: r.state, accessExpiresAt: r.access_expires_at }));
  },

  // The send, its chosen teams and every delivery in one call (the caller's transaction makes them one unit).
  // s: { sentBy, text, teams: [{ id, name }], deliveries: [{ userId, teamNames, status, reason }], recipients, skippedAtStart,
  //      createdAt, expiresAt }. → id
  async insertSend(x, s) {
    const [res] = await x.execute(`INSERT INTO alphabot.team_sends (sent_by, text, status, recipients, skipped_at_start, created_at, expires_at)
      VALUES (?, ?, 'waiting', ?, ?, ?, ?)`, [s.sentBy, s.text, s.recipients, s.skippedAtStart, s.createdAt, s.expiresAt]);
    const id = Number(res.insertId);
    for (const t of s.teams) {
      await x.execute('INSERT INTO alphabot.team_send_teams (send_id, team_id, team_name) VALUES (?, ?, ?)', [id, t.id, t.name]);
    }
    for (let i = 0; i < s.deliveries.length; i += INSERT_CHUNK) {
      const chunk = s.deliveries.slice(i, i + INSERT_CHUNK);
      await x.execute(`INSERT INTO alphabot.team_deliveries (send_id, user_id, team_names, status, reason, updated_at) VALUES
        ${chunk.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`,
      chunk.flatMap(d => [id, d.userId, d.teamNames, d.status, d.reason || null, s.createdAt]));
    }
    return id;
  },

  // The send with its team names and delivery counts. null when there is none.
  async getSend(x, id, opts) {
    const [rows] = await x.execute(`SELECT ${SEND_COLS} FROM alphabot.team_sends WHERE id = ?${lockClause(opts)}`, [id]);
    if (!rows.length) return null;
    return (await teamStore._withDetails(x, rows.map(toSend)))[0];
  },

  // Newest first. → { rows, total }
  async listSends(x, { page, pageSize } = {}) {
    const { limit, offset } = pageArgs({ page, pageSize });
    const [rows] = await x.execute(`SELECT ${SEND_COLS} FROM alphabot.team_sends ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`);
    const [[t]] = await x.execute('SELECT COUNT(*) AS n FROM alphabot.team_sends');
    return { rows: await teamStore._withDetails(x, rows.map(toSend)), total: Number(t.n) };
  },

  async _withDetails(x, sends) {
    if (!sends.length) return sends;
    const wanted = sends.map(s => s.id);
    const [names] = await x.execute(`SELECT send_id, team_name FROM alphabot.team_send_teams
      WHERE send_id IN (${holes(wanted.length)}) ORDER BY send_id, team_id`, wanted);
    const [counts] = await x.execute(`SELECT send_id, status, COUNT(*) AS n FROM alphabot.team_deliveries
      WHERE send_id IN (${holes(wanted.length)}) GROUP BY send_id, status`, wanted);
    return sends.map(s => ({ ...s,
      teams: names.filter(r => Number(r.send_id) === s.id).map(r => r.team_name),
      counts: publicCounts(countsOf(counts.filter(r => Number(r.send_id) === s.id))) }));
  },

  // The teams chosen for a send, as named when it was confirmed. → [{ teamId, teamName }]
  async chosenTeams(x, sendId) {
    const [rows] = await x.execute('SELECT team_id, team_name FROM alphabot.team_send_teams WHERE send_id = ? ORDER BY team_id', [sendId]);
    return rows.map(r => ({ teamId: Number(r.team_id), teamName: r.team_name }));
  },

  // The daily cap on team sends (the Settings tab; default 10 while no row exists). Same `settings` row as registrationStore.
  async getSendLimit(x) {
    const [rows] = await x.execute('SELECT value FROM alphabot.settings WHERE name = ?', ['team_sends_per_day']);
    const n = rows.length ? Number(rows[0].value) : 10;
    return Number.isSafeInteger(n) && n >= 1 ? n : 10;
  },

  async countSendsSince(x, since) {
    const [[r]] = await x.execute('SELECT COUNT(*) AS n FROM alphabot.team_sends WHERE created_at >= ?', [since]);
    return Number(r.n);
  },

  // Serialises send confirmations (research T4). Hold the lock until the transaction ends.
  async lockGuard(x) {
    await x.execute("SELECT value FROM alphabot.settings WHERE name = 'team_send_guard' FOR UPDATE");
  },

  // Moves a send from one of the `from` statuses to `to`. Sets started_at on 'running' and ended_at on an ending status.
  // → affected rows (0 when the send was not in a `from` status)
  async setSendStatus(x, id, to, from, now) {
    const sets = ['status = ?'];
    const params = [to];
    if (to === 'running') { sets.push('started_at = COALESCE(started_at, ?)'); params.push(now); }
    if (['finished', 'cancelled', 'incomplete'].includes(to)) { sets.push('ended_at = ?'); params.push(now); }
    const [res] = await x.execute(`UPDATE alphabot.team_sends SET ${sets.join(', ')} WHERE id = ? AND status IN (${holes(from.length)})`,
      [...params, id, ...from]);
    return res.affectedRows;
  },

  // The oldest send still to deliver (waiting or running), or null. `except`: send ids to pass over.
  async oldestActiveSend(x, except = []) {
    const skip = ids(except);
    const [rows] = await x.execute(`SELECT ${SEND_COLS} FROM alphabot.team_sends WHERE status IN ('waiting', 'running')
      ${skip.length ? `AND id NOT IN (${holes(skip.length)})` : ''} ORDER BY id LIMIT 1`, skip);
    return toSend(rows[0]);
  },

  async expiredSends(x, now) {
    const [rows] = await x.execute(`SELECT ${SEND_COLS} FROM alphabot.team_sends
      WHERE status IN ('waiting', 'running') AND expires_at <= ? ORDER BY id LIMIT 100`, [now]);
    return rows.map(toSend);
  },

  // ---- deliveries ----
  // Takes the next waiting delivery of the send and sets it `sending`, in the caller's transaction (research T2).
  // → { userId, teamNames } or null when none is waiting
  async claimNextDelivery(x, sendId, now) {
    const [rows] = await x.execute(`SELECT user_id, team_names FROM alphabot.team_deliveries
      WHERE send_id = ? AND status = 'waiting' ORDER BY user_id LIMIT 1 FOR UPDATE`, [sendId]);
    if (!rows.length) return null;
    const userId = Number(rows[0].user_id);
    const [res] = await x.execute(`UPDATE alphabot.team_deliveries SET status = 'sending', updated_at = ?
      WHERE send_id = ? AND user_id = ? AND status = 'waiting'`, [now, sendId, userId]);
    return res.affectedRows ? { userId, teamNames: rows[0].team_names } : null;
  },

  // Ends one delivery: from `sending` (or from `waiting` when from = 'waiting') to sent, failed or skipped, with a reason.
  // → affected rows
  async setDelivery(x, sendId, userId, { to, reason = null, from = 'sending' }, now) {
    const [res] = await x.execute(`UPDATE alphabot.team_deliveries SET status = ?, reason = ?, updated_at = ?
      WHERE send_id = ? AND user_id = ? AND status = ?`, [to, reason, now, sendId, userId, from]);
    return res.affectedRows;
  },

  // Every delivery left `sending` by a process that died. → [{ sendId, userId }]
  async sendingDeliveries(x) {
    const [rows] = await x.execute("SELECT send_id, user_id FROM alphabot.team_deliveries WHERE status = 'sending' ORDER BY send_id, user_id");
    return rows.map(r => ({ sendId: Number(r.send_id), userId: Number(r.user_id) }));
  },

  async waitingDeliveries(x, sendId) {
    const [rows] = await x.execute("SELECT user_id FROM alphabot.team_deliveries WHERE send_id = ? AND status = 'waiting' ORDER BY user_id", [sendId]);
    return rows.map(r => ({ userId: Number(r.user_id) }));
  },

  // Cancel: every waiting delivery of the send becomes skipped, reason cancelled. → how many
  async skipWaiting(x, sendId, reason, now) {
    const [res] = await x.execute(`UPDATE alphabot.team_deliveries SET status = 'skipped', reason = ?, updated_at = ?
      WHERE send_id = ? AND status = 'waiting'`, [reason, now, sendId]);
    return res.affectedRows;
  },

  // → { waiting, sending, sent, failed, skipped }
  async deliveryCounts(x, sendId) {
    const [rows] = await x.execute('SELECT status, COUNT(*) AS n FROM alphabot.team_deliveries WHERE send_id = ? GROUP BY status', [sendId]);
    return countsOf(rows);
  },

  // For owners and admins. → [{ userId, name, phone, teamNames, status, reason }]
  async deliveriesOfSend(x, sendId) {
    const [rows] = await x.execute(`SELECT d.user_id, u.name, u.phone, d.team_names, d.status, d.reason FROM alphabot.team_deliveries d
      LEFT JOIN alphabot.users u ON u.id = d.user_id WHERE d.send_id = ? ORDER BY u.name, d.user_id`, [sendId]);
    return rows.map(r => ({ userId: Number(r.user_id), name: r.name, phone: r.phone, teamNames: r.team_names,
      status: r.status, reason: r.reason }));
  },

  // ---- retention (research T10) ----
  // Deliveries of sends that ended before `cutoff`. → rows deleted
  async purgeDeliveries(x, cutoff) {
    // A subquery, not DELETE d … JOIN: the app connection has no default database, and MySQL resolves an alias target there.
    const [res] = await x.execute(`DELETE FROM alphabot.team_deliveries WHERE send_id IN (
      SELECT id FROM alphabot.team_sends WHERE ended_at IS NOT NULL AND ended_at < ?)`, [cutoff]);
    return res.affectedRows;
  },

  // Sends that ended before `cutoff`, with their chosen teams and any deliveries left (ON DELETE CASCADE). → sends deleted
  async purgeSends(x, cutoff) {
    const [res] = await x.execute('DELETE FROM alphabot.team_sends WHERE ended_at IS NOT NULL AND ended_at < ?', [cutoff]);
    return res.affectedRows;
  },
};

module.exports = { teamStore, PAGE_MAX };
