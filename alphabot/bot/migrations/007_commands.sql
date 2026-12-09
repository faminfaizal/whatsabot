-- 007_commands: the command catalog (feature 004; specs/004-command-gateway/data-model.md): upstreams, commands, their
-- keywords and aliases, which roles may run which commands, value lists, two optional limit columns on roles and the
-- settings rows for the default limits, the catalog seed marker and the interface-name switch.
-- Statements are separated by lines containing only "--;;" (migrate.js). Never edit this file once applied.

CREATE TABLE IF NOT EXISTS alphabot.upstreams (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(30)  NOT NULL,
  base_url    VARCHAR(100) NOT NULL,
  enabled     TINYINT(1)   NOT NULL DEFAULT 1,
  created_at  DATETIME(3)  NOT NULL,
  updated_at  DATETIME(3)  NOT NULL,
  UNIQUE KEY uq_upstreams_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.commands (
  id                    INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  upstream_id           INT UNSIGNED NOT NULL,
  path_template         VARCHAR(300) NOT NULL,
  description_en        VARCHAR(200) NOT NULL,
  description_ms        VARCHAR(200) NOT NULL,
  example               VARCHAR(120) NOT NULL DEFAULT '',
  params                JSON         NOT NULL,
  output                JSON         NOT NULL,
  timeout_s             TINYINT UNSIGNED NOT NULL DEFAULT 15,
  live_device           TINYINT(1)   NOT NULL DEFAULT 0,
  cache_ttl_s           INT UNSIGNED NOT NULL DEFAULT 0,
  rate_per_min          INT UNSIGNED NULL,
  rate_per_day          INT UNSIGNED NULL,
  allow_sensitive_path  TINYINT(1)   NOT NULL DEFAULT 0,
  enabled               TINYINT(1)   NOT NULL DEFAULT 1,
  version               INT UNSIGNED NOT NULL DEFAULT 1,
  created_at            DATETIME(3)  NOT NULL,
  updated_at            DATETIME(3)  NOT NULL,
  KEY ix_commands_upstream (upstream_id),
  CONSTRAINT fk_commands_upstream FOREIGN KEY (upstream_id) REFERENCES alphabot.upstreams (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.command_keywords (
  keyword     VARCHAR(30)  NOT NULL PRIMARY KEY,
  command_id  INT UNSIGNED NOT NULL,
  is_primary  TINYINT(1)   NOT NULL DEFAULT 0,
  KEY ix_command_keywords_command (command_id),
  CONSTRAINT fk_command_keywords_command FOREIGN KEY (command_id) REFERENCES alphabot.commands (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.role_commands (
  role_id     INT UNSIGNED NOT NULL,
  command_id  INT UNSIGNED NOT NULL,
  PRIMARY KEY (role_id, command_id),
  KEY ix_role_commands_command (command_id),
  CONSTRAINT fk_role_commands_role FOREIGN KEY (role_id) REFERENCES alphabot.roles (id) ON DELETE CASCADE,
  CONSTRAINT fk_role_commands_command FOREIGN KEY (command_id) REFERENCES alphabot.commands (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.value_lists (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(30)  NOT NULL,
  created_at  DATETIME(3)  NOT NULL,
  updated_at  DATETIME(3)  NOT NULL,
  UNIQUE KEY uq_value_lists_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.value_list_items (
  list_id  INT UNSIGNED NOT NULL,
  value    VARCHAR(64)  NOT NULL,
  PRIMARY KEY (list_id, value),
  CONSTRAINT fk_value_list_items_list FOREIGN KEY (list_id) REFERENCES alphabot.value_lists (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
ALTER TABLE alphabot.roles
  ADD COLUMN rate_per_min INT UNSIGNED NULL,
  ADD COLUMN rate_per_day INT UNSIGNED NULL
--;;
INSERT IGNORE INTO alphabot.settings (name, value, updated_at)
VALUES ('rate_per_min', '10', UTC_TIMESTAMP(3)),
       ('rate_per_day', '150', UTC_TIMESTAMP(3)),
       ('catalog_seed_version', '0', UTC_TIMESTAMP(3)),
       ('allow_iface', '0', UTC_TIMESTAMP(3))
