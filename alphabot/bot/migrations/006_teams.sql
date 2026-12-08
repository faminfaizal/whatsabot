-- 006_teams: teams, memberships with per-team opt-out, team sends, their chosen teams and per-person deliveries, and the
-- guard row that serialises send confirmations (specs/003-teams-messaging/data-model.md; research T1, T2, T4, T5).
-- Statements are separated by lines containing only "--;;" (migrate.js). Never edit this file once applied.

CREATE TABLE IF NOT EXISTS alphabot.teams (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(40)  NOT NULL,
  created_at  DATETIME(3)  NOT NULL,
  updated_at  DATETIME(3)  NOT NULL,
  UNIQUE KEY uq_teams_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.user_teams (
  user_id       INT UNSIGNED NOT NULL,
  team_id       INT UNSIGNED NOT NULL,
  opted_out_at  DATETIME(3)  NULL,
  created_at    DATETIME(3)  NOT NULL,
  PRIMARY KEY (user_id, team_id),
  KEY ix_user_teams_team (team_id),
  CONSTRAINT fk_user_teams_user FOREIGN KEY (user_id) REFERENCES alphabot.users (id) ON DELETE CASCADE,
  CONSTRAINT fk_user_teams_team FOREIGN KEY (team_id) REFERENCES alphabot.teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.team_sends (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  sent_by           VARCHAR(32)   NOT NULL,
  text              VARCHAR(1000) NOT NULL,
  status            ENUM('waiting','running','finished','cancelled','incomplete') NOT NULL,
  recipients        INT UNSIGNED  NOT NULL,
  skipped_at_start  INT UNSIGNED  NOT NULL,
  created_at        DATETIME(3)   NOT NULL,
  started_at        DATETIME(3)   NULL,
  ended_at          DATETIME(3)   NULL,
  expires_at        DATETIME(3)   NOT NULL,
  KEY ix_team_sends_status (status, created_at),
  KEY ix_team_sends_created (created_at),
  KEY ix_team_sends_ended (ended_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.team_send_teams (
  send_id    INT UNSIGNED NOT NULL,
  team_id    INT UNSIGNED NOT NULL,
  team_name  VARCHAR(40)  NOT NULL,
  PRIMARY KEY (send_id, team_id),
  CONSTRAINT fk_team_send_teams_send FOREIGN KEY (send_id) REFERENCES alphabot.team_sends (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
CREATE TABLE IF NOT EXISTS alphabot.team_deliveries (
  send_id     INT UNSIGNED NOT NULL,
  user_id     INT UNSIGNED NOT NULL,
  team_names  VARCHAR(255) NOT NULL,
  status      ENUM('waiting','sending','sent','failed','skipped') NOT NULL,
  reason      ENUM('no_access','opted_out','cancelled','send_failed','interrupted','expired') NULL,
  updated_at  DATETIME(3)  NOT NULL,
  PRIMARY KEY (send_id, user_id),
  KEY ix_team_deliveries_status (send_id, status),
  CONSTRAINT fk_team_deliveries_send FOREIGN KEY (send_id) REFERENCES alphabot.team_sends (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
--;;
INSERT IGNORE INTO alphabot.settings (name, value, updated_at)
VALUES ('team_send_guard', '', UTC_TIMESTAMP(3))
