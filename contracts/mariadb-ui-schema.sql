-- MariaDB schema for the web application (database: audit_ui).
-- FreeRADIUS tables live in the separate `radius` database.
--
-- deploy/scripts/deploy.sh re-applies this file on EVERY deploy (including
-- upgrades of an existing volume). Keep it idempotent:
--   * new tables: CREATE TABLE IF NOT EXISTS
--   * new columns on existing tables (MariaDB 10.11):
--       ALTER TABLE <table> ADD COLUMN IF NOT EXISTS <col> ...;
--   * new indexes: create them conditionally via information_schema or use
--     a CREATE INDEX IF NOT EXISTS-compatible construction.
-- Never add a destructive statement here.

CREATE DATABASE IF NOT EXISTS audit_ui CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE audit_ui;

CREATE TABLE IF NOT EXISTS users (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    username      VARCHAR(128) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          ENUM('admin','auditor') NOT NULL DEFAULT 'auditor',
    enabled       TINYINT(1) NOT NULL DEFAULT 1,
    created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_users_username (username)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS settings (
    setting_key   VARCHAR(128) NOT NULL,
    setting_value TEXT NOT NULL,
    is_secret     TINYINT(1) NOT NULL DEFAULT 0,
    updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (setting_key)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS audit_log (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    actor         VARCHAR(128) NOT NULL,
    action        VARCHAR(128) NOT NULL,
    detail        JSON NULL,
    created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_audit_log_created (created_at),
    KEY idx_audit_log_actor (actor)
) ENGINE=InnoDB;

-- Optional device/asset mapping for printers and other non-user devices.
CREATE TABLE IF NOT EXISTS assets (
    mac           VARCHAR(32) NOT NULL,
    asset_id      VARCHAR(128) NOT NULL,
    owner         VARCHAR(128) NULL,
    department    VARCHAR(128) NULL,
    description   VARCHAR(255) NULL,
    updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (mac)
) ENGINE=InnoDB;
