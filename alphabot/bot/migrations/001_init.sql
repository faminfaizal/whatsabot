-- 001_init: app tables in `alphabot` (specs/001-admin-foundation/data-model.md).
-- Statements are separated by lines containing only "--;;" (migrate.js). Never edit this file once applied.

CREATE TABLE IF NOT EXISTS alphabot.schema_migrations (
  version     VARCHAR(64) NOT NULL PRIMARY KEY,
  checksum    CHAR(64)    NOT NULL,
  applied_at  DATETIME(3) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.admins (
  id                    INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username              VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  role                  ENUM('owner','admin','auditor') NOT NULL,
  status                ENUM('active','disabled') NOT NULL DEFAULT 'active',
  password_hash         VARCHAR(160) NOT NULL,
  must_change_password  TINYINT(1)   NOT NULL DEFAULT 1,
  otp_expires_at        DATETIME(3)  NULL,
  totp_secret_enc       VARCHAR(160) NULL,
  totp_last_step        BIGINT       NULL,
  session_version       INT UNSIGNED NOT NULL DEFAULT 0,
  last_login_at         DATETIME(3)  NULL,
  created_at            DATETIME(3)  NOT NULL,
  updated_at            DATETIME(3)  NOT NULL,
  created_by            VARCHAR(32)  NULL,
  UNIQUE KEY uq_admins_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.settings (
  name        VARCHAR(64)   NOT NULL PRIMARY KEY,
  value       VARCHAR(1024) NOT NULL,
  updated_at  DATETIME(3)   NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
INSERT IGNORE INTO alphabot.settings (name, value, updated_at)
VALUES ('audit_retention_days', '365', UTC_TIMESTAMP(3))
