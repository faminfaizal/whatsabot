'use strict';
// Feature 002 retention jobs (research W19; FR-039, FR-039a; SC-011), run daily by purgeScheduler after the audit
// purge. Each job is one transaction: the removal and, only when it removed something, one system audit record
// (registrations_purged / users_purged with detail.count). Constitution V: every system action is audited.

// Feature 003 (research T10): a send's deliveries go 90 days after it ended, the send itself 365 days after; one
// team_sends_purged record when anything was removed. A purged revoked user's memberships go with feature 002's job.

const DAY_MS = 24 * 60 * 60_000;
const REGISTRATION_DAYS = 30;
const REVOKED_USER_DAYS = 365;
const TEAM_DELIVERY_DAYS = 90;
const TEAM_SEND_DAYS = 365;

function createRetention({ store, teamStore = null, audit, transaction, now = Date.now, newRef }) {
  const record = (tx, event, count) => audit.append(tx, { request_id: newRef('W'), actor_type: 'system', actor_id: 'system',
    event, target: null, result: 'ok', detail: { count } });

  async function purgeRegistrations() {
    const cutoff = new Date(now() - REGISTRATION_DAYS * DAY_MS);
    return transaction(async tx => {
      const n = await store.purgeDecidedRegistrations(tx, cutoff);
      if (n) await record(tx, 'registrations_purged', n);
      return n;
    });
  }

  async function purgeUsers() {
    const cutoff = new Date(now() - REVOKED_USER_DAYS * DAY_MS);
    return transaction(async tx => {
      const n = await store.purgeRevokedUsers(tx, cutoff, new Date(now()));
      if (n) await record(tx, 'users_purged', n);
      return n;
    });
  }

  // → sends and deliveries removed, as one count (the record's detail.count)
  async function purgeTeamSends() {
    const t = now();
    return transaction(async tx => {
      const deliveries = await teamStore.purgeDeliveries(tx, new Date(t - TEAM_DELIVERY_DAYS * DAY_MS));
      const sends = await teamStore.purgeSends(tx, new Date(t - TEAM_SEND_DAYS * DAY_MS));
      if (deliveries + sends) await record(tx, 'team_sends_purged', sends);
      return deliveries + sends;
    });
  }

  return {
    purgeRegistrations,
    purgeUsers,
    purgeTeamSends,
    jobs: [
      { name: 'registration retention', run: purgeRegistrations },
      { name: 'revoked-user retention', run: purgeUsers },
      ...(teamStore ? [{ name: 'team message retention', run: purgeTeamSends }] : []),
    ],
  };
}

module.exports = { createRetention, REGISTRATION_DAYS, REVOKED_USER_DAYS, TEAM_DELIVERY_DAYS, TEAM_SEND_DAYS };
