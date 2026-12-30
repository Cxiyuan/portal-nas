import { createHash } from "node:crypto";

import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";

import type { RadiusUser, RadiusUsersResponse } from "../types";
import {
  DEFAULT_CONCURRENT_LIMIT,
  parseConcurrentLimit,
  SIMULTANEOUS_USE_ATTRIBUTE,
} from "../radius-limits";
import { HttpError } from "./http";
import { getPool, radiusTable } from "./mariadb";
import type { RadiusTimeoutDefaults } from "./settings";

const CHECK_TABLE = radiusTable("radcheck");
const REPLY_TABLE = radiusTable("radreply");
const GROUP_CHECK_TABLE = radiusTable("radgroupcheck");
const USER_GROUP_TABLE = radiusTable("radusergroup");

const SESSION_TIMEOUT = "Session-Timeout";
const IDLE_TIMEOUT = "Idle-Timeout";
const INTERIM_INTERVAL = "Acct-Interim-Interval";
const HEALTH_PROBE_USERNAME = "__audit_health_probe__";

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, (char) => `!${char}`);
}

function userLockName(username: string): string {
  return `audit_radius_${createHash("sha1").update(username).digest("hex")}`;
}

async function acquireUserLock(
  connection: PoolConnection,
  username: string,
): Promise<string> {
  const name = userLockName(username);
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT GET_LOCK(?, 5) AS locked",
    [name],
  );
  if (Number(rows[0]?.locked) !== 1) {
    throw new HttpError(409, "该 RADIUS 用户正在被修改，请稍后重试");
  }
  return name;
}

async function releaseUserLock(
  connection: PoolConnection,
  name: string,
): Promise<void> {
  try {
    await connection.query("SELECT RELEASE_LOCK(?)", [name]);
  } catch {
    // Pooled connections are reused; release() alone does not guarantee the
    // advisory lock is cleared, so RELEASE_LOCK is always attempted above.
  }
}

function parseTimeout(value: string | undefined): number | null {
  if (!value) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return Math.floor(number);
}

export async function listRadiusUsers(
  q: string | undefined,
  page: number,
  pageSize: number,
): Promise<RadiusUsersResponse> {
  const pool = getPool();
  const like = `%${escapeLike(q ?? "")}%`;
  const offset = (page - 1) * pageSize;

  const [totalRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total
       FROM (
         SELECT username FROM ${CHECK_TABLE} WHERE username LIKE ? ESCAPE '!'
           AND username <> ?
         UNION
         SELECT username FROM ${REPLY_TABLE} WHERE username LIKE ? ESCAPE '!'
           AND username <> ?
       ) u`,
    [like, HEALTH_PROBE_USERNAME, like, HEALTH_PROBE_USERNAME],
  );

  const total = Number(totalRows[0]?.total ?? 0);

  const [nameRows] = await pool.query<RowDataPacket[]>(
    `SELECT u.username AS username
       FROM (
         SELECT username FROM ${CHECK_TABLE} WHERE username LIKE ? ESCAPE '!'
           AND username <> ?
         UNION
         SELECT username FROM ${REPLY_TABLE} WHERE username LIKE ? ESCAPE '!'
           AND username <> ?
       ) u
      ORDER BY u.username ASC
      LIMIT ? OFFSET ?`,
    [like, HEALTH_PROBE_USERNAME, like, HEALTH_PROBE_USERNAME, pageSize, offset],
  );

  const usernames = nameRows.map((row) => String(row.username));
  if (usernames.length === 0) {
    return { items: [], total, page, pageSize };
  }

  const inClause = placeholders(usernames.length);
  const [attributeRows] = await pool.query<RowDataPacket[]>(
    `SELECT username, attribute, value
       FROM ${REPLY_TABLE}
      WHERE username IN (${inClause})`,
    usernames,
  );

  const [passwordRows] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT username
       FROM ${CHECK_TABLE}
      WHERE attribute = 'Cleartext-Password'
        AND username IN (${inClause})`,
    usernames,
  );

  const passwordUsers = new Set(
    passwordRows.map((row) => String(row.username)),
  );

  const replyMap = new Map<string, Map<string, string>>();
  for (const row of attributeRows) {
    const username = String(row.username);
    const attributes = replyMap.get(username) ?? new Map<string, string>();
    attributes.set(String(row.attribute), String(row.value));
    replyMap.set(username, attributes);
  }

  // Personal Simultaneous-Use overrides live in radcheck. Values outside the
  // supported 1-6 range are ignored, matching the effective-value SQL used by
  // FreeRADIUS (the group/default fallback is computed there).
  const [personalLimitRows] = await pool.query<RowDataPacket[]>(
    `SELECT username, value
       FROM ${CHECK_TABLE}
      WHERE attribute = ?
        AND username IN (${inClause})
      ORDER BY id ASC`,
    [SIMULTANEOUS_USE_ATTRIBUTE, ...usernames],
  );
  const personalLimits = new Map<string, number>();
  for (const row of personalLimitRows) {
    const username = String(row.username);
    if (personalLimits.has(username)) continue;
    const limit = parseConcurrentLimit(
      row.value === null ? null : String(row.value),
    );
    if (limit !== null) {
      personalLimits.set(username, limit);
    }
  }

  const usersWithoutPersonal = usernames.filter(
    (username) => !personalLimits.has(username),
  );
  const groupLimits = new Map<string, number>();
  if (usersWithoutPersonal.length > 0) {
    const missingInClause = placeholders(usersWithoutPersonal.length);
    const [groupLimitRows] = await pool.query<RowDataPacket[]>(
      `SELECT ug.username AS username, gc.value AS value
         FROM ${USER_GROUP_TABLE} ug
         JOIN ${GROUP_CHECK_TABLE} gc ON gc.groupname = ug.groupname
        WHERE ug.username IN (${missingInClause})
          AND gc.attribute = ?
        ORDER BY ug.username ASC, gc.id ASC`,
      [...usersWithoutPersonal, SIMULTANEOUS_USE_ATTRIBUTE],
    );
    // Strictest valid group limit wins: when a user belongs to several
    // groups, the smallest valid 1-6 value is effective. Out-of-range
    // legacy values are ignored. This matches the FreeRADIUS
    // authorize_check_query group subquery; radusergroup.priority is not
    // used for the concurrency decision.
    for (const row of groupLimitRows) {
      const limit = parseConcurrentLimit(
        row.value === null ? null : String(row.value),
      );
      if (limit === null) continue;
      const username = String(row.username);
      const current = groupLimits.get(username);
      if (current === undefined || limit < current) {
        groupLimits.set(username, limit);
      }
    }
  }

  const items: RadiusUser[] = usernames.map((username) => {
    const attributes = replyMap.get(username);
    const concurrentLimit = personalLimits.get(username) ?? null;
    const groupLimit = groupLimits.get(username) ?? null;
    const effectiveConcurrentLimit =
      concurrentLimit ?? groupLimit ?? DEFAULT_CONCURRENT_LIMIT;
    return {
      username,
      hasPassword: passwordUsers.has(username),
      sessionTimeout: parseTimeout(attributes?.get(SESSION_TIMEOUT)),
      idleTimeout: parseTimeout(attributes?.get(IDLE_TIMEOUT)),
      interimInterval: parseTimeout(attributes?.get(INTERIM_INTERVAL)),
      concurrentLimit,
      effectiveConcurrentLimit,
      concurrentLimitSource:
        concurrentLimit !== null
          ? "user"
          : groupLimit !== null
            ? "group"
            : "default",
    };
  });

  return { items, total, page, pageSize };
}

export interface CreateRadiusUserInput {
  username: string;
  password: string;
  sessionTimeout?: number | null;
  idleTimeout?: number | null;
  interimInterval?: number | null;
  concurrentLimit?: number | null;
}

export interface UpdateRadiusUserInput {
  password?: string;
  sessionTimeout?: number | null;
  idleTimeout?: number | null;
  interimInterval?: number | null;
  concurrentLimit?: number | null;
}

async function userExists(
  connection: PoolConnection,
  username: string,
): Promise<boolean> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT username FROM ${CHECK_TABLE} WHERE username = ?
     UNION
     SELECT username FROM ${REPLY_TABLE} WHERE username = ?
     LIMIT 1`,
    [username, username],
  );
  return rows.length > 0;
}

async function setReply(
  connection: PoolConnection,
  username: string,
  attribute: string,
  value: number | null,
): Promise<void> {
  await connection.execute(
    `DELETE FROM ${REPLY_TABLE} WHERE username = ? AND attribute = ?`,
    [username, attribute],
  );
  if (value !== null && value > 0) {
    await connection.execute(
      `INSERT INTO ${REPLY_TABLE} (username, attribute, op, value)
       VALUES (?, ?, ':=', ?)`,
      [username, attribute, String(value)],
    );
  }
}

async function setConcurrentLimit(
  connection: PoolConnection,
  username: string,
  value: number | null,
): Promise<void> {
  await connection.execute(
    `DELETE FROM ${CHECK_TABLE} WHERE username = ? AND attribute = ?`,
    [username, SIMULTANEOUS_USE_ATTRIBUTE],
  );
  if (value !== null) {
    await connection.execute(
      `INSERT INTO ${CHECK_TABLE} (username, attribute, op, value)
       VALUES (?, ?, ':=', ?)`,
      [username, SIMULTANEOUS_USE_ATTRIBUTE, String(value)],
    );
  }
}

export async function createRadiusUser(
  input: CreateRadiusUserInput,
  defaults: RadiusTimeoutDefaults,
): Promise<void> {
  if (input.username === HEALTH_PROBE_USERNAME) {
    throw new HttpError(400, "该用户名为系统保留");
  }
  const pool = getPool();
  const connection = await pool.getConnection();
  let started = false;
  let lockName: string | null = null;

  try {
    lockName = await acquireUserLock(connection, input.username);
    await connection.beginTransaction();
    started = true;

    if (await userExists(connection, input.username)) {
      throw new HttpError(409, "该 RADIUS 用户名已存在");
    }

    await connection.execute(
      `INSERT INTO ${CHECK_TABLE} (username, attribute, op, value)
       VALUES (?, 'Cleartext-Password', ':=', ?)`,
      [input.username, input.password],
    );

    const timeouts: Array<[string, number | null]> = [
      [
        SESSION_TIMEOUT,
        input.sessionTimeout === undefined
          ? defaults.sessionTimeout
          : input.sessionTimeout,
      ],
      [
        IDLE_TIMEOUT,
        input.idleTimeout === undefined
          ? defaults.idleTimeout
          : input.idleTimeout,
      ],
      [
        INTERIM_INTERVAL,
        input.interimInterval === undefined
          ? defaults.interimInterval
          : input.interimInterval,
      ],
    ];

    for (const [attribute, value] of timeouts) {
      if (value !== null && value > 0) {
        await setReply(connection, input.username, attribute, value);
      }
    }

    if (input.concurrentLimit !== undefined) {
      await setConcurrentLimit(
        connection,
        input.username,
        input.concurrentLimit,
      );
    }

    await connection.commit();
  } catch (error) {
    if (started) {
      try {
        await connection.rollback();
      } catch {
        // ignore rollback failure
      }
    }
    if (error instanceof HttpError) throw error;
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
      throw new HttpError(409, "该 RADIUS 用户名已存在");
    }
    throw error;
  } finally {
    if (lockName) await releaseUserLock(connection, lockName);
    connection.release();
  }
}

export async function updateRadiusUser(
  username: string,
  input: UpdateRadiusUserInput,
): Promise<void> {
  if (username === HEALTH_PROBE_USERNAME) {
    throw new HttpError(400, "该用户名为系统保留");
  }
  const pool = getPool();
  const connection = await pool.getConnection();
  let started = false;
  let lockName: string | null = null;

  try {
    lockName = await acquireUserLock(connection, username);
    await connection.beginTransaction();
    started = true;

    if (!(await userExists(connection, username))) {
      throw new HttpError(404, "RADIUS 用户不存在");
    }

    if (input.password !== undefined && input.password !== "") {
      await connection.execute(
        `DELETE FROM ${CHECK_TABLE}
          WHERE username = ? AND attribute = 'Cleartext-Password'`,
        [username],
      );
      await connection.execute(
        `INSERT INTO ${CHECK_TABLE} (username, attribute, op, value)
         VALUES (?, 'Cleartext-Password', ':=', ?)`,
        [username, input.password],
      );
    }

    if (input.sessionTimeout !== undefined) {
      await setReply(connection, username, SESSION_TIMEOUT, input.sessionTimeout);
    }
    if (input.idleTimeout !== undefined) {
      await setReply(connection, username, IDLE_TIMEOUT, input.idleTimeout);
    }
    if (input.interimInterval !== undefined) {
      await setReply(
        connection,
        username,
        INTERIM_INTERVAL,
        input.interimInterval,
      );
    }
    if (input.concurrentLimit !== undefined) {
      await setConcurrentLimit(connection, username, input.concurrentLimit);
    }

    await connection.commit();
  } catch (error) {
    if (started) {
      try {
        await connection.rollback();
      } catch {
        // ignore rollback failure
      }
    }
    throw error;
  } finally {
    if (lockName) await releaseUserLock(connection, lockName);
    connection.release();
  }
}

export async function deleteRadiusUser(username: string): Promise<void> {
  if (username === HEALTH_PROBE_USERNAME) {
    throw new HttpError(400, "该用户名为系统保留");
  }
  const pool = getPool();
  const connection = await pool.getConnection();
  let started = false;
  let lockName: string | null = null;

  try {
    lockName = await acquireUserLock(connection, username);
    await connection.beginTransaction();
    started = true;

    if (!(await userExists(connection, username))) {
      throw new HttpError(404, "RADIUS 用户不存在");
    }

    // Remove the group memberships in the same transaction. Without this the
    // departed user stays in radusergroup and shows up as a phantom member;
    // group saves would then fail validation until it is removed manually.
    await connection.execute(
      `DELETE FROM ${USER_GROUP_TABLE} WHERE username = ?`,
      [username],
    );
    await connection.execute(
      `DELETE FROM ${REPLY_TABLE} WHERE username = ?`,
      [username],
    );
    await connection.execute(
      `DELETE FROM ${CHECK_TABLE} WHERE username = ?`,
      [username],
    );

    await connection.commit();
  } catch (error) {
    if (started) {
      try {
        await connection.rollback();
      } catch {
        // ignore rollback failure
      }
    }
    throw error;
  } finally {
    if (lockName) await releaseUserLock(connection, lockName);
    connection.release();
  }
}
