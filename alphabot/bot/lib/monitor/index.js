'use strict';
// Assembles feature 005's services (specs/005-monitoring-retention/plan.md "Source Code"). Everything that touches SQL goes
// through `query` (lib/monitor/auditQuery.js, or its fake in tests).

const { auditQuery } = require('./auditQuery');
const { createAuditService } = require('./auditService');
const { createExportService } = require('./exportService');
const { createOverviewService } = require('./overviewService');
const { createRetentionService } = require('./retentionService');

// The limits the Overview shows (command limits, and team sends today against their cap); both live in the `alphabot` database.
function limitReader({ teamStore, catalogStore }) {
  if (!teamStore || !catalogStore) return null;
  return {
    async read(x, since) {
      const [perDayCap, rates, used] = await Promise.all([teamStore.getSendLimit(x), catalogStore.getSettings(x), teamStore.countSendsSince(x, since)]);
      return { commandsPerMin: rates.ratePerMin, commandsPerDay: rates.ratePerDay, teamSendsPerDay: perDayCap, teamSendsToday: used };
    },
  };
}

function createMonitor({ query = auditQuery, reader, view, audit, transaction, wa, health, scheduler, store, teamStore = null, catalogStore = null,
  now = Date.now, log, setTimer, clearTimer, verifyPageSize }) {
  const audits = createAuditService({ query, reader, view, audit, transaction, now, log, pageSize: verifyPageSize });
  const exporter = createExportService({ query, reader, view, audit, transaction, now, log });
  const overview = createOverviewService({ query, reader, wa, health, limits: limitReader({ teamStore, catalogStore }), now, log, setTimer, clearTimer });
  const retention = createRetentionService({ query, reader, store, scheduler, audit, transaction, now, log });
  return { audits, exporter, overview, retention, query };
}

module.exports = { createMonitor };
