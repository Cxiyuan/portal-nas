import { createHash } from "node:crypto";

import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";

import type {
  RadiusAttribute,
  RadiusGroup,
  RadiusGroupsResponse,
} from "../types";
import {
  parseConcurrentLimit,
  SIMULTANEOUS_USE_ATTRIBUTE,
} from "../radius-limits";
import { HttpError } from "./http";
import { getPool, radiusTable } from "./mariadb";

const GROUP_CHECK_TABLE = radiusTable("radgroupcheck");
const GROUP_REPLY_TABLE = radiusTable("radgroupreply");
const USER_GROUP_TABLE = radiusTable("radusergroup");
const CHECK_TABLE = radiusTable("radcheck");
const REPLY_TABLE = radiusTable("radreply");

export interface RadiusGroupInput {
  groupname: string;
  checkAttributes: RadiusAttribute[];
  replyAttributes: RadiusAttribute[];
  members: string[];
  concurrentLimit?: number | null;
}

export type RadiusGroupUpdateInput = Omit<RadiusGroupInput, "groupname">;

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, (char) => `!${char}`);
}

function groupLockName(groupname: string): string {
  return `audit_radius_group_${createHash("sha1")
    .update(groupname)
    .digest("hex")}`;
}

async function acquireGroupLock(
  connection: PoolConnection,
  groupname: string,
): Promise<string> {
  const name = groupLockName(groupname);
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT GET_LOCK(?, 5) AS locked",
    [name],
  );
  if (Number(rows[0]?.locked) !== 1) {
    throw new HttpError(409, "该用户组正在被修改，请稍后重试");
  }
  return name;
}

async function releaseGroupLock(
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

function emptyGroup(groupname: string): RadiusGroup {
  return {
    groupname,
    members: [],
    memberCount: 0,
    checkAttributes: [],
    replyAttributes: [],
    concurrentLimit: null,
  };
}

function mapAttribute(row: RowDataPacket): RadiusAttribute {
  return {
    attribute: String(row.attribute ?? ""),
    op: String(row.op ?? ":="),
    value: String(row.value ?? ""),
  };
}

async function groupExists(
  connection: PoolConnection,
  groupname: string,
): Promise<boolean> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT groupname FROM ${GROUP_CHECK_TABLE} WHERE groupname = ?
     UNION
     SELECT groupname FROM ${GROUP_REPLY_TABLE} WHERE groupname = ?
     UNION
     SELECT groupname FROM ${USER_GROUP_TABLE} WHERE groupname = ?
     LIMIT 1`,
    [groupname, groupname, groupname],
  );
  return rows.length > 0;
}

async function fetchGroupDetails(
  groupnames: string[],
): Promise<Map<string, RadiusGroup>> {
  const groups = new Map<string, RadiusGroup>();
  for (const groupname of groupnames) {
    groups.set(groupname, emptyGroup(groupname));
  }
  if (groupnames.length === 0) return groups;

  const pool = getPool();
  const inClause = placeholders(groupnames.length);

  const [checkRows] = await pool.query<RowDataPacket[]>(
    `SELECT groupname, attribute, op, value
       FROM ${GROUP_CHECK_TABLE}
      WHERE groupname IN (${inClause})
      ORDER BY id ASC`,
    groupnames,
  );
  for (const row of checkRows) {
    const group = groups.get(String(row.groupname));
    if (!group) continue;
    if (String(row.attribute) === SIMULTANEOUS_USE_ATTRIBUTE) {
      // Simultaneous-Use is exposed through the dedicated concurrentLimit
      // field. It is never returned as a generic check attribute, so the
      // console cannot create a second, conflicting row.
      if (group.concurrentLimit === null) {
        group.concurrentLimit = parseConcurrentLimit(
          row.value === null ? null : String(row.value),
        );
      }
      continue;
    }
    group.checkAttributes.push(mapAttribute(row));
  }

  const [replyRows] = await pool.query<RowDataPacket[]>(
    `SELECT groupname, attribute, op, value
       FROM ${GROUP_REPLY_TABLE}
      WHERE groupname IN (${inClause})
      ORDER BY id ASC`,
    groupnames,
  );
  for (const row of replyRows) {
    if (String(row.attribute) === SIMULTANEOUS_USE_ATTRIBUTE) continue;
    groups.get(String(row.groupname))?.replyAttributes.push(mapAttribute(row));
  }

  const [memberRows] = await pool.query<RowDataPacket[]>(
    `SELECT groupname, username
       FROM ${USER_GROUP_TABLE}
      WHERE groupname IN (${inClause})
      ORDER BY groupname ASC, username ASC`,
    groupnames,
  );
  const memberSets = new Map<string, Set<string>>();
  for (const groupname of groupnames) {
    memberSets.set(groupname, new Set<string>());
  }
  for (const row of memberRows) {
    memberSets.get(String(row.groupname))?.add(String(row.username));
  }
  for (const [groupname, members] of memberSets) {
    const group = groups.get(groupname);
    if (!group) continue;
    group.members = Array.from(members).sort();
    group.memberCount = group.members.length;
  }

  return groups;
}

async function assertMembersExist(
  connection: PoolConnection,
  members: string[],
): Promise<void> {
  if (members.length === 0) return;

  const inClause = placeholders(members.length);
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT username FROM ${CHECK_TABLE} WHERE username IN (${inClause})
     UNION
     SELECT username FROM ${REPLY_TABLE} WHERE username IN (${inClause})`,
    [...members, ...members],
  );
  const found = new Set(rows.map((row) => String(row.username)));
  const missing = members.filter((member) => !found.has(member));
  if (missing.length > 0) {
    throw new HttpError(400, "以下成员不是已存在的 RADIUS 用户", missing);
  }
}

function normalizeMembers(members: string[]): string[] {
  return Array.from(new Set(members)).sort();
}

async function insertAttributes(
  connection: PoolConnection,
  table: string,
  groupname: string,
  attributes: RadiusAttribute[],
): Promise<void> {
  for (const item of attributes) {
    if (item.attribute === SIMULTANEOUS_USE_ATTRIBUTE) continue;
    await connection.execute(
      `INSERT INTO ${table} (groupname, attribute, op, value)
       VALUES (?, ?, ?, ?)`,
      [groupname, item.attribute, item.op, item.value],
    );
  }
}

async function insertGroupConcurrentLimit(
  connection: PoolConnection,
  groupname: string,
  value: number | null,
): Promise<void> {
  if (value === null) return;
  await connection.execute(
    `INSERT INTO ${GROUP_CHECK_TABLE} (groupname, attribute, op, value)
     VALUES (?, ?, ':=', ?)`,
    [groupname, SIMULTANEOUS_USE_ATTRIBUTE, String(value)],
  );
}

async function readGroupConcurrentLimit(
  connection: PoolConnection,
  groupname: string,
): Promise<number | null> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT value
       FROM ${GROUP_CHECK_TABLE}
      WHERE groupname = ? AND attribute = ?
      ORDER BY id ASC`,
    [groupname, SIMULTANEOUS_USE_ATTRIBUTE],
  );
  for (const row of rows) {
    const limit = parseConcurrentLimit(
      row.value === null ? null : String(row.value),
    );
    if (limit !== null) return limit;
  }
  return null;
}

async function insertMembers(
  connection: PoolConnection,
  groupname: string,
  members: string[],
): Promise<void> {
  for (const username of members) {
    await connection.execute(
      `INSERT INTO ${USER_GROUP_TABLE} (username, groupname, priority)
       VALUES (?, ?, 1)`,
      [username, groupname],
    );
  }
}

async function replaceGroupRows(
  connection: PoolConnection,
  groupname: string,
  input: RadiusGroupUpdateInput,
  members: string[],
  concurrentLimit: number | null,
): Promise<void> {
  await connection.execute(
    `DELETE FROM ${GROUP_CHECK_TABLE} WHERE groupname = ?`,
    [groupname],
  );
  await connection.execute(
    `DELETE FROM ${GROUP_REPLY_TABLE} WHERE groupname = ?`,
    [groupname],
  );
  await connection.execute(
    `DELETE FROM ${USER_GROUP_TABLE} WHERE groupname = ?`,
    [groupname],
  );

  await insertAttributes(
    connection,
    GROUP_CHECK_TABLE,
    groupname,
    input.checkAttributes,
  );
  await insertGroupConcurrentLimit(connection, groupname, concurrentLimit);
  await insertAttributes(
    connection,
    GROUP_REPLY_TABLE,
    groupname,
    input.replyAttributes,
  );
  await insertMembers(connection, groupname, members);
}

export async function listRadiusGroups(
  q: string | undefined,
  page: number,
  pageSize: number,
): Promise<RadiusGroupsResponse> {
  const pool = getPool();
  const like = `%${escapeLike(q ?? "")}%`;
  const offset = (page - 1) * pageSize;

  const nameSource = `
         SELECT groupname FROM ${GROUP_CHECK_TABLE}
          WHERE groupname LIKE ? ESCAPE '!'
         UNION
         SELECT groupname FROM ${GROUP_REPLY_TABLE}
          WHERE groupname LIKE ? ESCAPE '!'
         UNION
         SELECT groupname FROM ${USER_GROUP_TABLE}
          WHERE groupname LIKE ? ESCAPE '!'`;

  const [totalRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM (${nameSource}) g`,
    [like, like, like],
  );
  const total = Number(totalRows[0]?.total ?? 0);

  const [nameRows] = await pool.query<RowDataPacket[]>(
    `SELECT g.groupname AS groupname
       FROM (${nameSource}) g
      ORDER BY g.groupname ASC
      LIMIT ? OFFSET ?`,
    [like, like, like, pageSize, offset],
  );

  const groupnames = nameRows.map((row) => String(row.groupname));
  const details = await fetchGroupDetails(groupnames);

  return {
    items: groupnames.map(
      (groupname) => details.get(groupname) ?? emptyGroup(groupname),
    ),
    total,
    page,
    pageSize,
  };
}

export async function getRadiusGroup(
  groupname: string,
): Promise<RadiusGroup | null> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT groupname FROM ${GROUP_CHECK_TABLE} WHERE groupname = ?
     UNION
     SELECT groupname FROM ${GROUP_REPLY_TABLE} WHERE groupname = ?
     UNION
     SELECT groupname FROM ${USER_GROUP_TABLE} WHERE groupname = ?
     LIMIT 1`,
    [groupname, groupname, groupname],
  );
  if (rows.length === 0) return null;

  const details = await fetchGroupDetails([groupname]);
  return details.get(groupname) ?? emptyGroup(groupname);
}

export async function createRadiusGroup(
  input: RadiusGroupInput,
): Promise<void> {
  const members = normalizeMembers(input.members);
  const concurrentLimit = input.concurrentLimit ?? null;
  const checkAttributeCount = input.checkAttributes.filter(
    (item) => item.attribute !== SIMULTANEOUS_USE_ATTRIBUTE,
  ).length;
  const replyAttributeCount = input.replyAttributes.filter(
    (item) => item.attribute !== SIMULTANEOUS_USE_ATTRIBUTE,
  ).length;
  if (
    members.length === 0 &&
    checkAttributeCount === 0 &&
    replyAttributeCount === 0 &&
    concurrentLimit === null
  ) {
    throw new HttpError(400, "用户组至少需要一个成员或一条属性");
  }
  const pool = getPool();
  const connection = await pool.getConnection();
  let started = false;
  let lockName: string | null = null;

  try {
    lockName = await acquireGroupLock(connection, input.groupname);
    await connection.beginTransaction();
    started = true;

    if (await groupExists(connection, input.groupname)) {
      throw new HttpError(409, "该用户组已存在");
    }
    await assertMembersExist(connection, members);

    await insertAttributes(
      connection,
      GROUP_CHECK_TABLE,
      input.groupname,
      input.checkAttributes,
    );
    await insertGroupConcurrentLimit(
      connection,
      input.groupname,
      concurrentLimit,
    );
    await insertAttributes(
      connection,
      GROUP_REPLY_TABLE,
      input.groupname,
      input.replyAttributes,
    );
    await insertMembers(connection, input.groupname, members);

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
      throw new HttpError(409, "该用户组已存在");
    }
    throw error;
  } finally {
    if (lockName) await releaseGroupLock(connection, lockName);
    connection.release();
  }
}

export async function updateRadiusGroup(
  groupname: string,
  input: RadiusGroupUpdateInput,
): Promise<void> {
  const members = normalizeMembers(input.members);
  const pool = getPool();
  const connection = await pool.getConnection();
  let started = false;
  let lockName: string | null = null;

  try {
    lockName = await acquireGroupLock(connection, groupname);
    await connection.beginTransaction();
    started = true;

    if (!(await groupExists(connection, groupname))) {
      throw new HttpError(404, "用户组不存在");
    }

    // Omitting concurrentLimit keeps the stored value; null removes it.
    const concurrentLimit =
      input.concurrentLimit === undefined
        ? await readGroupConcurrentLimit(connection, groupname)
        : input.concurrentLimit;
    const checkAttributeCount = input.checkAttributes.filter(
      (item) => item.attribute !== SIMULTANEOUS_USE_ATTRIBUTE,
    ).length;
    const replyAttributeCount = input.replyAttributes.filter(
      (item) => item.attribute !== SIMULTANEOUS_USE_ATTRIBUTE,
    ).length;
    if (
      members.length === 0 &&
      checkAttributeCount === 0 &&
      replyAttributeCount === 0 &&
      concurrentLimit === null
    ) {
      throw new HttpError(400, "用户组至少需要一个成员或一条属性");
    }

    await assertMembersExist(connection, members);
    await replaceGroupRows(
      connection,
      groupname,
      input,
      members,
      concurrentLimit,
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
    if (lockName) await releaseGroupLock(connection, lockName);
    connection.release();
  }
}

export async function deleteRadiusGroup(groupname: string): Promise<void> {
  const pool = getPool();
  const connection = await pool.getConnection();
  let started = false;
  let lockName: string | null = null;

  try {
    lockName = await acquireGroupLock(connection, groupname);
    await connection.beginTransaction();
    started = true;

    if (!(await groupExists(connection, groupname))) {
      throw new HttpError(404, "用户组不存在");
    }

    await connection.execute(
      `DELETE FROM ${GROUP_CHECK_TABLE} WHERE groupname = ?`,
      [groupname],
    );
    await connection.execute(
      `DELETE FROM ${GROUP_REPLY_TABLE} WHERE groupname = ?`,
      [groupname],
    );
    await connection.execute(
      `DELETE FROM ${USER_GROUP_TABLE} WHERE groupname = ?`,
      [groupname],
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
    if (lockName) await releaseGroupLock(connection, lockName);
    connection.release();
  }
}
