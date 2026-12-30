import { isIP } from "node:net";

import { z } from "zod";

import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "@/lib/password-policy";
import {
  MAX_CONCURRENT_LIMIT,
  MIN_CONCURRENT_LIMIT,
} from "@/lib/radius-limits";
import {
  normalizeRadiusUsername,
  radiusGroupNameError,
  radiusUsernameError,
} from "@/lib/radius-username";

function emptyToUndefined(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  return value;
}

const optionalText = (max: number) =>
  z.preprocess(emptyToUndefined, z.string().trim().max(max).optional());

const pageField = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(1000).default(1),
);

const pageSizeField = (fallback: number, max = 200) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(max).default(fallback),
  );

const timeFields = {
  range: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^\d{1,3}[mhd]$/, "时间范围格式无效")
      .optional(),
  ),
  from: z.preprocess(emptyToUndefined, z.string().max(64).optional()),
  to: z.preprocess(emptyToUndefined, z.string().max(64).optional()),
};

export const overviewQuerySchema = z.object({ ...timeFields });

export const eventsQuerySchema = z.object({
  ...timeFields,
  type: z.preprocess(
    emptyToUndefined,
    z.enum(["dns", "tls", "http", "quic"]).optional(),
  ),
  identity: z.preprocess(
    emptyToUndefined,
    z.enum(["mapped", "unmapped"]).optional(),
  ),
  account: optionalText(128),
  ip: optionalText(64),
  serverIp: optionalText(64),
  domain: optionalText(256),
  q: optionalText(256),
  order: z.preprocess(
    emptyToUndefined,
    z.enum(["asc", "desc"]).default("desc"),
  ),
  page: pageField,
  pageSize: pageSizeField(50),
});

export const sessionsQuerySchema = z.object({
  ...timeFields,
  state: z.preprocess(
    emptyToUndefined,
    z.enum(["online", "history"]).default("online"),
  ),
  account: optionalText(128),
  ip: optionalText(64),
  page: pageField,
  pageSize: pageSizeField(50),
});

export const accountQuerySchema = z.object({ ...timeFields });

export const accountParamSchema = z.string().min(1).max(128);

export const accountDisconnectSchema = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("account") }),
  z.object({
    scope: z.literal("ip"),
    ip: z
      .string()
      .trim()
      .min(1, "请输入 IP 地址")
      .max(64, "IP 地址过长")
      .refine((value) => isIP(value) !== 0, "IP 地址格式无效"),
  }),
]);

export type AccountDisconnectInput = z.infer<
  typeof accountDisconnectSchema
>;

export const loginSchema = z.object({
  username: z.string().trim().min(1, "请输入用户名").max(128),
  password: z.string().min(1, "请输入密码").max(PASSWORD_MAX_LENGTH),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "请输入当前密码").max(PASSWORD_MAX_LENGTH),
  newPassword: z
    .string()
    .min(PASSWORD_MIN_LENGTH, `新密码至少 ${PASSWORD_MIN_LENGTH} 位`)
    .max(PASSWORD_MAX_LENGTH, `新密码不能超过 ${PASSWORD_MAX_LENGTH} 位`),
});

const sessionTimeout = z.number().int().min(0).max(86400);
const idleTimeout = z.number().int().min(0).max(86400);
const interimInterval = z.number().int().min(0).max(3600);
const concurrentLimit = z
  .number()
  .int("并发在线数必须是整数")
  .min(MIN_CONCURRENT_LIMIT, "并发在线数不能小于 1")
  .max(MAX_CONCURRENT_LIMIT, "并发在线数不能大于 6");

export const radiusUserCreateSchema = z.object({
  username: z
    .string()
    .transform(normalizeRadiusUsername)
    .superRefine((value, ctx) => {
      const message = radiusUsernameError(value);
      if (message) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
      }
    }),
  password: z.string().min(1, "请输入密码").max(128),
  sessionTimeout: sessionTimeout.nullable().optional(),
  idleTimeout: idleTimeout.nullable().optional(),
  interimInterval: interimInterval.nullable().optional(),
  concurrentLimit: concurrentLimit.nullable().optional(),
});

export const radiusUserUpdateSchema = z.object({
  password: z.preprocess(
    (value) => (value === "" || value === null ? undefined : value),
    z.string().min(1, "密码不能为空").max(128).optional(),
  ),
  sessionTimeout: sessionTimeout.nullable().optional(),
  idleTimeout: idleTimeout.nullable().optional(),
  interimInterval: interimInterval.nullable().optional(),
  concurrentLimit: concurrentLimit.nullable().optional(),
});

export const radiusUsernameParamSchema = z
  .string()
  .transform(normalizeRadiusUsername)
  .superRefine((value, ctx) => {
    const message = radiusUsernameError(value);
    if (message) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    }
  });

export const radiusUsersQuerySchema = z.object({
  q: optionalText(128),
  page: pageField,
  pageSize: pageSizeField(20, 100),
});

const RADIUS_ATTRIBUTE_OPS = [
  ":=",
  "==",
  "=",
  "!=",
  "=~",
  "!~",
  ">=",
  "<=",
  "+=",
  "-=",
] as const;

export const radiusAttributeSchema = z.object({
  attribute: z
    .string()
    .trim()
    .regex(
      /^[A-Za-z0-9-]{1,64}$/,
      "属性名仅支持字母、数字和 -，长度 1-64",
    ),
  op: z.preprocess(
    emptyToUndefined,
    z.enum(RADIUS_ATTRIBUTE_OPS).default(":="),
  ),
  value: z
    .string()
    .min(1, "属性值不能为空")
    .max(253, "属性值不能超过 253 个字符")
    .refine(
      (value) => !/[\r\n\0]/.test(value),
      "属性值不能包含换行或空字符",
    ),
});

export const radiusAttributeListSchema = z
  .array(radiusAttributeSchema)
  .max(200, "单个用户组最多 200 条属性")
  .default([]);

export const radiusGroupNameSchema = z
  .string()
  .transform(normalizeRadiusUsername)
  .superRefine((value, ctx) => {
    const message = radiusGroupNameError(value);
    if (message) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    }
  });

export const radiusGroupParamSchema = radiusGroupNameSchema;

const radiusGroupContentSchema = {
  checkAttributes: radiusAttributeListSchema,
  replyAttributes: radiusAttributeListSchema,
  members: z
    .array(radiusUsernameParamSchema)
    .max(1000, "单个用户组最多 1000 个成员")
    .default([]),
  concurrentLimit: concurrentLimit.nullable().optional(),
};

export const radiusGroupCreateSchema = z.object({
  groupname: radiusGroupNameSchema,
  ...radiusGroupContentSchema,
});

export const radiusGroupUpdateSchema = z.object({
  ...radiusGroupContentSchema,
});

export const radiusGroupsQuerySchema = z.object({
  q: optionalText(128),
  page: pageField,
  pageSize: pageSizeField(20, 100),
});

const RADIUS_NAS_TYPES = [
  "other",
  "cisco",
  "juniper",
  "mikrotik",
  "windows",
  "pfsense",
  "opnsense",
] as const;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

const radiusNasSecret = z
  .string()
  .min(1, "请输入共享密钥")
  .max(128, "共享密钥不能超过 128 个字符")
  .refine(
    (value) => !CONTROL_CHAR_PATTERN.test(value),
    "共享密钥不能包含控制字符",
  );

// Keep null (clear the value) but treat an empty form field as "unchanged".
const radiusNasPortsField = z.preprocess(
  (value) => {
    if (value === null) return null;
    if (typeof value === "string" && value.trim() === "") return undefined;
    return value;
  },
  z.coerce.number().int().min(0).max(65535).nullable().optional(),
);

export const radiusNasCreateSchema = z.object({
  nasname: z
    .string()
    .trim()
    .min(1, "请输入 NAS 地址")
    .max(128, "NAS 地址不能超过 128 个字符")
    .regex(/^[A-Za-z0-9_.:/-]+$/, "NAS 地址格式无效"),
  shortname: optionalText(32),
  type: z.preprocess(
    emptyToUndefined,
    z.enum(RADIUS_NAS_TYPES).default("other"),
  ),
  ports: radiusNasPortsField,
  secret: radiusNasSecret,
  server: optionalText(64),
  community: optionalText(50),
  description: optionalText(200),
});

// Update fields keep an explicit empty string so the UI can clear a value;
// omitting the property leaves it unchanged.
const optionalEditableText = (max: number) =>
  z.string().trim().max(max).optional();

export const radiusNasUpdateSchema = z.object({
  nasname: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .min(1, "NAS 地址不能为空")
      .max(128, "NAS 地址不能超过 128 个字符")
      .regex(/^[A-Za-z0-9_.:/-]+$/, "NAS 地址格式无效")
      .optional(),
  ),
  shortname: optionalEditableText(32),
  type: z.preprocess(
    emptyToUndefined,
    z.enum(RADIUS_NAS_TYPES).optional(),
  ),
  ports: radiusNasPortsField,
  secret: z.preprocess(
    (value) => (value === "" || value === null ? undefined : value),
    radiusNasSecret.optional(),
  ),
  server: optionalEditableText(64),
  community: optionalEditableText(50),
  description: optionalEditableText(200),
});

export const radiusNasQuerySchema = z.object({
  q: optionalText(128),
  page: pageField,
  pageSize: pageSizeField(20, 100),
});

export const radiusNasParamSchema = z.coerce.number().int().min(1);

export const radiusAuthLogQuerySchema = z.object({
  q: optionalText(128),
  reply: z.preprocess(
    emptyToUndefined,
    z.enum(["Access-Accept", "Access-Reject"]).optional(),
  ),
  range: z.preprocess(
    emptyToUndefined,
    z.enum(["1h", "24h", "7d", "30d", "all"]).default("24h"),
  ),
  page: pageField,
  pageSize: pageSizeField(20, 100),
});

export const settingsUpdateSchema = z.object({
  values: z.record(z.string().min(1).max(128), z.string().max(1024)),
});

export type EventsQuery = z.infer<typeof eventsQuerySchema>;
export type SessionsQuery = z.infer<typeof sessionsQuerySchema>;
export type RadiusUserCreateInput = z.infer<typeof radiusUserCreateSchema>;
export type RadiusUserUpdateInput = z.infer<typeof radiusUserUpdateSchema>;

export const auditLogQuerySchema = z.object({
  page: pageField,
  pageSize: pageSizeField(50),
});
