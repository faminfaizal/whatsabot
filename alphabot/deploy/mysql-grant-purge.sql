-- AlphaBot: lets the app account run the audit purge (specs/001-admin-foundation/contracts/operator.md §3).
-- [OPERATOR] Run once, as a MySQL admin, AFTER the first migrate (the procedure comes from migration 003), in batch mode:
--
--     mysql -u root -p < mysql-grant-purge.sql
--
-- Before running, replace the placeholder with the same quoted client host you used in mysql-setup.sql, in a
-- server-local copy that is never committed:
--   __STEP0_CLIENT_HOST__  for example '172.18.0.1'
--
-- The first statement is a guard: while the placeholder is still a bare word it fails with "Unknown column" and
-- nothing else runs (FR-034). Re-running is safe: GRANT is idempotent.
-- This is the only way the app account touches audit deletion: it can EXECUTE this one procedure, which refuses
-- fewer than 90 days and always writes an audit_purged anchor. It still has no DELETE on the audit log.

DO __STEP0_CLIENT_HOST__;

GRANT EXECUTE ON PROCEDURE alphabot_audit.purge_older_than TO 'alphabot_app'@__STEP0_CLIENT_HOST__;
