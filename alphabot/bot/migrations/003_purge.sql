-- 003_purge: the audit retention purge (research R10 "Purge"; FR-030 to FR-032; constitution V).
-- A SQL SECURITY DEFINER procedure owned by alphabot_migrate (the only account that may delete audit rows), so the
-- app account can CALL it (grant: deploy/mysql-grant-purge.sql) but still can't DELETE anything itself.
-- It is a procedure, not a function: stored functions need log_bin_trust_function_creators when binary logging is on.
--
-- Steps: refuse under 90 days; take the same GET_LOCK('alphabot_audit') the appenders use; read the tail hash BEFORE
-- deleting; delete the contiguous oldest rows (ids up to the newest row older than the cutoff); write ONE audit_purged
-- anchor every run, even when nothing was deleted; release the lock. The anchor continues the chain as it stood before
-- the delete (prev_hash = old tail), and records boundary_prev_hash = the prev_hash of the oldest kept row, or the old
-- tail when every row went, so the verifier accepts the log's new first row.
--
-- The anchor's hash is built in SQL in canonical form v1 (lib/auditChain.js): for each field in order,
-- "<byte length>:<value>", or "-1:" for NULL. Keep the two identical; test/db/purge.test.js cross-checks them.
-- Never edit this file once applied.

DROP PROCEDURE IF EXISTS alphabot_audit.purge_older_than
--;;
CREATE DEFINER = CURRENT_USER PROCEDURE alphabot_audit.purge_older_than(IN p_days INT)
  SQL SECURITY DEFINER
  MODIFIES SQL DATA
BEGIN
  DECLARE v_got INT;
  DECLARE v_ts DATETIME(3);
  DECLARE v_cutoff DATETIME(3);
  DECLARE v_max_id BIGINT UNSIGNED;
  DECLARE v_deleted BIGINT DEFAULT 0;
  DECLARE v_tail CHAR(64);
  DECLARE v_boundary CHAR(64);
  DECLARE v_ts_text VARCHAR(24);
  DECLARE v_cutoff_text VARCHAR(24);
  DECLARE v_request VARCHAR(16) DEFAULT 'PURGE';
  DECLARE v_detail VARCHAR(1024);
  DECLARE v_canon TEXT;
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    DO RELEASE_LOCK('alphabot_audit');
    RESIGNAL;
  END;

  IF p_days IS NULL OR p_days < 90 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'retention must be at least 90 days';
  END IF;

  SET v_got = GET_LOCK('alphabot_audit', 5);
  IF v_got IS NULL OR v_got <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit lock not acquired';
  END IF;

  SET v_ts = UTC_TIMESTAMP(3);
  SET v_cutoff = v_ts - INTERVAL p_days DAY;

  START TRANSACTION;

  SET v_tail = (SELECT hash FROM alphabot_audit.audit_log ORDER BY id DESC LIMIT 1);
  IF v_tail IS NULL THEN
    SET v_tail = REPEAT('0', 64);
  END IF;

  SET v_max_id = (SELECT MAX(id) FROM alphabot_audit.audit_log WHERE ts < v_cutoff);
  IF v_max_id IS NOT NULL THEN
    DELETE FROM alphabot_audit.audit_log WHERE id <= v_max_id;
    SET v_deleted = ROW_COUNT();
  END IF;

  SET v_boundary = (SELECT prev_hash FROM alphabot_audit.audit_log ORDER BY id ASC LIMIT 1);
  IF v_boundary IS NULL THEN
    SET v_boundary = v_tail;
  END IF;

  SET v_ts_text = CONCAT(DATE_FORMAT(v_ts, '%Y-%m-%dT%H:%i:%s'), '.', LPAD(FLOOR(MICROSECOND(v_ts) / 1000), 3, '0'), 'Z');
  SET v_cutoff_text = CONCAT(DATE_FORMAT(v_cutoff, '%Y-%m-%dT%H:%i:%s'), '.', LPAD(FLOOR(MICROSECOND(v_cutoff) / 1000), 3, '0'), 'Z');
  SET v_detail = CONCAT('{"deleted":', v_deleted, ',"cutoff":"', v_cutoff_text, '","boundary_prev_hash":"', v_boundary, '"}');

  -- Field order: ts, request_id, actor_type, actor_id, event, target, client_ip, command, params, upstream,
  -- http_status, latency_ms, bytes (these eight after event are NULL), result, detail, prev_hash.
  SET v_canon = CONCAT(
    LENGTH(v_ts_text), ':', v_ts_text,
    LENGTH(v_request), ':', v_request,
    LENGTH('system'), ':', 'system',
    LENGTH('system'), ':', 'system',
    LENGTH('audit_purged'), ':', 'audit_purged',
    REPEAT('-1:', 8),
    LENGTH('ok'), ':', 'ok',
    LENGTH(v_detail), ':', v_detail,
    LENGTH(v_tail), ':', v_tail
  );

  INSERT INTO alphabot_audit.audit_log
    (ts, request_id, actor_type, actor_id, event, target, client_ip, command, params, upstream,
     http_status, latency_ms, bytes, result, detail, prev_hash, hash)
  VALUES
    (v_ts, v_request, 'system', 'system', 'audit_purged', NULL, NULL, NULL, NULL, NULL,
     NULL, NULL, NULL, 'ok', v_detail, v_tail, SHA2(v_canon, 256));

  COMMIT;
  DO RELEASE_LOCK('alphabot_audit');
  SELECT v_deleted AS deleted;
END
