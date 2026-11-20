-- 002_audit: the append-only audit log in `alphabot_audit` (data-model.md audit_log; research R10).
-- Every column exists from the start: the table is append-only (no ALTER later) and the hash covers all of them.
-- params is TEXT, not JSON: MySQL's JSON type re-orders keys, which would break hash recomputation.
-- Never edit this file once applied.

CREATE TABLE IF NOT EXISTS alphabot_audit.audit_log (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ts           DATETIME(3)  NOT NULL,
  request_id   VARCHAR(16)  NOT NULL,
  actor_type   ENUM('user','approver','admin','system') NOT NULL,
  actor_id     VARCHAR(64)  NOT NULL,
  event        VARCHAR(48)  NOT NULL,
  target       VARCHAR(64)  NULL,
  client_ip    VARCHAR(45)  NULL,
  command      VARCHAR(64)  NULL,
  params       TEXT         NULL,
  upstream     VARCHAR(32)  NULL,
  http_status  SMALLINT UNSIGNED NULL,
  latency_ms   INT UNSIGNED NULL,
  bytes        INT UNSIGNED NULL,
  result       ENUM('ok','denied','error','rate_limited') NOT NULL,
  detail       VARCHAR(1024) NULL,
  prev_hash    CHAR(64)     NOT NULL,
  hash         CHAR(64)     NOT NULL,
  KEY ix_audit_ts (ts),
  KEY ix_audit_request (request_id),
  KEY ix_audit_event_ts (event, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
