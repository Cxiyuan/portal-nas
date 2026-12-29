import mysql, { type Pool } from "mysql2/promise";

import { assertIdentifier } from "./sql";

export const UI_DB = assertIdentifier(
  process.env.DB_NAME ?? process.env.MARIADB_DATABASE,
  "audit_ui",
);

export const RADIUS_DB = assertIdentifier(process.env.RADIUS_DB_NAME, "radius");

function createPool(): Pool {
  const port = Number(
    process.env.DB_PORT ?? process.env.MARIADB_PORT ?? "3306",
  );

  return mysql.createPool({
    host: process.env.DB_HOST ?? process.env.MARIADB_HOST ?? "mariadb",
    port: Number.isFinite(port) ? port : 3306,
    user: process.env.DB_USER ?? process.env.MARIADB_USER ?? "audit_ui",
    password:
      process.env.DB_PASSWORD ??
      process.env.MARIADB_PASSWORD ??
      "",
    database: UI_DB,
    charset: "utf8mb4",
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    enableKeepAlive: true,
    timezone: "local",
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: false,
    connectTimeout: 10_000,
  });
}

const globalForDb = globalThis as typeof globalThis & {
  __auditMariaPool?: Pool;
};

export function getPool(): Pool {
  if (!globalForDb.__auditMariaPool) {
    globalForDb.__auditMariaPool = createPool();
  }
  return globalForDb.__auditMariaPool;
}

export function uiTable(
  table: "users" | "settings" | "audit_log" | "assets",
): string {
  return `\`${UI_DB}\`.\`${table}\``;
}

export function radiusTable(
  table:
    | "radcheck"
    | "radreply"
    | "radgroupcheck"
    | "radgroupreply"
    | "radusergroup"
    | "nas"
    | "nasreload"
    | "radacct"
    | "radpostauth",
): string {
  return `\`${RADIUS_DB}\`.\`${table}\``;
}
