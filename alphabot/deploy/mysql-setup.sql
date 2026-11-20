-- AlphaBot: databases and least-privilege accounts (specs/001-admin-foundation/contracts/operator.md §1).
-- [OPERATOR] Run once, as a MySQL admin, in batch mode so it stops at the first error:
--
--     mysql -u root -p < mysql-setup.sql
--
-- (`source` inside an interactive mysql session does NOT stop on errors; don't use it.)
--
-- Before running, replace every placeholder with a quoted string, in a server-local copy that is never committed:
--   __STEP0_CLIENT_HOST__  the client host MySQL sees for the bot (from the Step 0 inspection, PLAN.md
--                          "MySQL design"), for example '172.18.0.1'
--   __APP_PASSWORD__       a new random password for alphabot_app       (goes in .env.alphabot)
--   __MIGRATE_PASSWORD__   a new random password for alphabot_migrate   (goes in .env.alphabot-migrate)
--
-- The first statement is a guard: while any placeholder is still a bare word it fails with "Unknown column",
-- and nothing else runs (FR-034).
--
-- Re-running is safe: databases and users are created only if missing (an existing user's password is NOT
-- changed), and the grants are idempotent.
-- After the first migrate, also run mysql-grant-purge.sql (EXECUTE on the purge procedure needs it to exist).

DO __STEP0_CLIENT_HOST__, __APP_PASSWORD__, __MIGRATE_PASSWORD__;

CREATE DATABASE IF NOT EXISTS alphabot CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE IF NOT EXISTS alphabot_audit CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

-- The running bot. On the audit log it may only add and read rows (constitution V).
CREATE USER IF NOT EXISTS 'alphabot_app'@__STEP0_CLIENT_HOST__ IDENTIFIED BY __APP_PASSWORD__ REQUIRE SSL;
GRANT SELECT, INSERT, UPDATE, DELETE ON alphabot.* TO 'alphabot_app'@__STEP0_CLIENT_HOST__;
GRANT SELECT, INSERT ON alphabot_audit.* TO 'alphabot_app'@__STEP0_CLIENT_HOST__;

-- Migrations only (alphabot-migrate service). Schema changes and the purge procedure; no GRANT OPTION.
CREATE USER IF NOT EXISTS 'alphabot_migrate'@__STEP0_CLIENT_HOST__ IDENTIFIED BY __MIGRATE_PASSWORD__ REQUIRE SSL;
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, CREATE ROUTINE, ALTER ROUTINE
  ON alphabot.* TO 'alphabot_migrate'@__STEP0_CLIENT_HOST__;
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, CREATE ROUTINE, ALTER ROUTINE
  ON alphabot_audit.* TO 'alphabot_migrate'@__STEP0_CLIENT_HOST__;
