-- 004_registration: roles, users, registrations, approvers and three settings rows
-- (specs/002-whatsapp-registration/data-model.md; research W8, W10, W14, W16).
-- Statements are separated by lines containing only "--;;" (migrate.js). Never edit this file once applied.

CREATE TABLE IF NOT EXISTS alphabot.roles (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name             VARCHAR(20)  NOT NULL,
  description      VARCHAR(200) NOT NULL DEFAULT '',
  enabled          TINYINT(1)   NOT NULL DEFAULT 1,
  group_grantable  TINYINT(1)   NOT NULL DEFAULT 0,
  created_at       DATETIME(3)  NOT NULL,
  updated_at       DATETIME(3)  NOT NULL,
  UNIQUE KEY uq_roles_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.users (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  phone              VARCHAR(20)  NULL,
  lid                VARCHAR(40)  NULL,
  name               VARCHAR(80)  NULL,
  staff_id           VARCHAR(32)  NULL,
  department         VARCHAR(80)  NULL,
  lang               ENUM('en','ms') NOT NULL,
  role_id            INT UNSIGNED NOT NULL,
  state              ENUM('active','suspended','revoked') NOT NULL,
  access_expires_at  DATETIME(3)  NULL,
  last_seen_at       DATETIME(3)  NULL,
  registration_id    INT UNSIGNED NULL,
  revoked_at         DATETIME(3)  NULL,
  purged_at          DATETIME(3)  NULL,
  created_at         DATETIME(3)  NOT NULL,
  updated_at         DATETIME(3)  NOT NULL,
  UNIQUE KEY uq_users_phone (phone),
  UNIQUE KEY uq_users_lid (lid),
  KEY ix_users_staff_id (staff_id),
  KEY ix_users_state_revoked (state, revoked_at),
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES alphabot.roles (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.registrations (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ref              VARCHAR(16)  NOT NULL,
  phone            VARCHAR(20)  NOT NULL,
  lid              VARCHAR(40)  NULL,
  name             VARCHAR(80)  NOT NULL,
  staff_id         VARCHAR(32)  NOT NULL,
  department       VARCHAR(80)  NOT NULL,
  reason           VARCHAR(300) NOT NULL,
  lang             ENUM('en','ms') NOT NULL,
  status           ENUM('pending','approved','rejected','expired') NOT NULL,
  pending_phone    VARCHAR(20)  GENERATED ALWAYS AS (IF(status = 'pending', phone, NULL)) STORED,
  created_at       DATETIME(3)  NOT NULL,
  expires_at       DATETIME(3)  NOT NULL,
  decided_at       DATETIME(3)  NULL,
  decided_via      ENUM('group','dashboard','system') NULL,
  decided_by       VARCHAR(64)  NULL,
  role_id          INT UNSIGNED NULL,
  reject_reason    VARCHAR(300) NULL,
  user_id          INT UNSIGNED NULL,
  notify_state     ENUM('pending','sent','dropped') NULL,
  group_posted_at  DATETIME(3)  NULL,
  UNIQUE KEY uq_registrations_ref (ref),
  UNIQUE KEY uq_registrations_pending_phone (pending_phone),
  KEY ix_registrations_status_expires (status, expires_at),
  KEY ix_registrations_notify (notify_state, decided_at),
  KEY ix_registrations_status_decided (status, decided_at),
  KEY ix_registrations_staff_id (staff_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.approvers (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  group_jid     VARCHAR(64) NOT NULL,
  phone         VARCHAR(20) NULL,
  lid           VARCHAR(40) NULL,
  display_name  VARCHAR(80) NOT NULL,
  added_by      VARCHAR(32) NOT NULL,
  created_at    DATETIME(3) NOT NULL,
  UNIQUE KEY uq_approvers_group_phone (group_jid, phone),
  UNIQUE KEY uq_approvers_group_lid (group_jid, lid),
  CONSTRAINT ck_approvers_identity CHECK (phone IS NOT NULL OR lid IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
INSERT IGNORE INTO alphabot.roles (name, description, enabled, group_grantable, created_at, updated_at)
VALUES ('STAFF', 'Default role for approved staff', 1, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
--;;
INSERT IGNORE INTO alphabot.settings (name, value, updated_at)
VALUES ('admin_group_jid', '', UTC_TIMESTAMP(3)), ('registration_expiry_hours', '72', UTC_TIMESTAMP(3))
--;;
INSERT IGNORE INTO alphabot.settings (name, value, updated_at)
SELECT 'default_role_id', CAST(id AS CHAR), UTC_TIMESTAMP(3) FROM alphabot.roles WHERE name = 'STAFF'
