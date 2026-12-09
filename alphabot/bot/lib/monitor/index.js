'use strict';
// Assembles feature 005's services (specs/005-monitoring-retention/plan.md "Source Code"). Everything that touches SQL goes
// through `query` (lib/monitor/auditQuery.js, or its fake in tests).

const { auditQuery } = require('./auditQuery');
const { createAuditService } = require('./auditService');
const { createExportService } = require('./exportService');
const { createOverviewService } = require('./overviewService');
const { createRetentionService } = require('./retentionService');

function createMonitor({ query = auditQuery, reader, view, audit, transaction, wa, health, scheduler, store, now = Date.now, log,
  setTimer, clearTimer, verifyPageSize }) {
  const audits = createAuditService({ query, reader, view, audit, transaction, now, log, pageSize: verifyPageSize });
  const exporter = createExportService({ query, reader, view, audit, transaction, now, log });
  const overview = createOverviewService({ query, reader, wa, health, now, log, setTimer, clearTimer });
  const retention = createRetentionService({ query, reader, store, scheduler, audit, transaction, now, log });
  return { audits, exporter, overview, retention, query };
}

module.exports = { createMonitor };
