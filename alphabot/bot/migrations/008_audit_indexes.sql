-- 008_audit_indexes: four secondary indexes on the append-only audit log (feature 005; specs/005-monitoring-retention/
-- data-model.md "alphabot_audit.audit_log"; research M2). They serve the Activity and Audit searches at about
-- 1,000,000 records. Indexes only: no column, row or hash changes, so the chain and the privilege split are untouched.
-- Each is built online (ALGORITHM=INPLACE, LOCK=NONE), so appends continue while it builds.
-- Statements are separated by lines containing only "--;;" (migrate.js). Never edit this file once applied.

ALTER TABLE alphabot_audit.audit_log ADD INDEX ix_audit_actor (actor_id, id), ALGORITHM=INPLACE, LOCK=NONE
--;;
ALTER TABLE alphabot_audit.audit_log ADD INDEX ix_audit_command (command, id), ALGORITHM=INPLACE, LOCK=NONE
--;;
ALTER TABLE alphabot_audit.audit_log ADD INDEX ix_audit_target (target, id), ALGORITHM=INPLACE, LOCK=NONE
--;;
ALTER TABLE alphabot_audit.audit_log ADD INDEX ix_audit_result (result, id), ALGORITHM=INPLACE, LOCK=NONE
