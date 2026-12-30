import type { RowDataPacket } from "mysql2";

import type {
  SettingGroup,
  SettingInput,
  SettingItem,
  SettingOption,
} from "../types";
import { HttpError } from "./http";
import { getPool, uiTable } from "./mariadb";

export interface SettingDefinition {
  key: string;
  group: SettingGroup;
  label: string;
  description: string;
  input: SettingInput;
  secret?: boolean;
  min?: number;
  max?: number;
  placeholder?: string;
  options?: SettingOption[];
  defaultValue: string;
  envFallback?: string;
}

export const SECRET_MASK = "••••••••";

const LOG_OPTIONS: SettingOption[] = [
  { value: "conn", label: "CONN 连接" },
  { value: "dns", label: "DNS 查询" },
  { value: "ssl", label: "TLS / SSL 握手" },
  { value: "http", label: "HTTP 明文" },
  { value: "quic", label: "QUIC 连接" },
];

const LOG_VALUES = LOG_OPTIONS.map((option) => option.value);
const LOG_SET = new Set(LOG_VALUES);

export const SETTING_DEFINITIONS: SettingDefinition[] = [
  {
    key: "radius.defaultSessionTimeout",
    group: "radius",
    label: "默认会话超时",
    description:
      "新建 RADIUS 用户时默认写入 Session-Timeout，单位秒；0 表示不限制。",
    input: "number",
    min: 0,
    max: 86400,
    defaultValue: "3600",
    placeholder: "例如 3600",
  },
  {
    key: "radius.defaultIdleTimeout",
    group: "radius",
    label: "默认空闲超时",
    description:
      "新建 RADIUS 用户时默认写入 Idle-Timeout，单位秒；0 表示不限制。",
    input: "number",
    min: 0,
    max: 86400,
    defaultValue: "600",
    placeholder: "例如 600",
  },
  {
    key: "radius.interimInterval",
    group: "radius",
    label: "默认计费更新间隔",
    description:
      "新建 RADIUS 用户时默认写入 Acct-Interim-Interval，单位秒；0 表示不写入。",
    input: "number",
    min: 0,
    max: 3600,
    defaultValue: "300",
    placeholder: "例如 300",
  },
  {
    key: "zeek.interface",
    group: "zeek",
    label: "抓包网卡",
    description:
      "SPAN 镜像所在的宿主机网卡名，例如 ens192。应用 Zeek 配置前必须填写。",
    input: "text",
    defaultValue: (process.env.ZEEK_INTERFACE ?? "").trim(),
    placeholder: "例如 ens192",
  },
  {
    key: "zeek.bpfFilter",
    group: "zeek",
    label: "BPF 过滤表达式",
    description:
      "用于排除服务器、工控与数据中心网段，例如 not net 10.44.77.0/24。",
    input: "text",
    defaultValue: (process.env.ZEEK_BPF_FILTER ?? "").trim(),
    placeholder: "not net 10.0.0.0/8",
  },
  {
    key: "zeek.enabledLogs",
    group: "zeek",
    label: "启用日志",
    description: "Zeek 只加载选中的协议日志，至少保留一项。",
    input: "logs",
    defaultValue:
      (process.env.ZEEK_ENABLED_LOGS ?? "conn,dns,ssl,http,quic").trim() ||
      "conn,dns,ssl,http,quic",
    options: LOG_OPTIONS,
  },
  {
    key: "clickhouse.retentionDays",
    group: "clickhouse",
    label: "事件保留天数",
    description:
      "应用到五张 zeek_* 事件表的 TTL；认证会话表按合同保持 365 天。",
    input: "number",
    min: 1,
    max: 3650,
    defaultValue:
      (process.env.CH_RETENTION_DAYS ?? "180").trim() || "180",
    placeholder: "例如 180",
  },
  {
    key: "collector.pollSeconds",
    group: "collector",
    label: "轮询间隔",
    description:
      "会话采集器轮询 OPNsense Session API 的间隔，单位秒。",
    input: "number",
    min: 2,
    max: 3600,
    defaultValue:
      (process.env.COLLECTOR_POLL_SECONDS ?? "10").trim() || "10",
    placeholder: "例如 10",
  },
  {
    key: "opnsense.baseUrl",
    group: "opnsense",
    label: "OPNsense 地址",
    description: "会话采集器访问的 OPNsense 基础地址，需包含 http(s) 协议。",
    input: "url",
    defaultValue: (process.env.OPNSENSE_URL ?? "").trim(),
    placeholder: "https://10.44.77.254",
  },
  {
    key: "opnsense.apiKey",
    group: "opnsense",
    label: "API Key（key=）",
    description:
      "填入 OPNsense 下载的 apikey.txt 中 key= 后面的字符串；仅写入，不回显；留空表示保持不变。",
    input: "password",
    secret: true,
    defaultValue: "",
    envFallback: "OPNSENSE_API_KEY",
    placeholder: "apikey.txt 中 key= 后的值",
  },
  {
    key: "opnsense.apiSecret",
    group: "opnsense",
    label: "API Secret（secret=）",
    description:
      "填入 apikey.txt 中 secret= 后面的字符串（不是 OPNsense 登录密码）；仅写入，不回显；留空表示保持不变。",
    input: "password",
    secret: true,
    defaultValue: "",
    envFallback: "OPNSENSE_API_SECRET",
    placeholder: "apikey.txt 中 secret= 后的值",
  },
];

const DEFINITION_BY_KEY = new Map<string, SettingDefinition>(
  SETTING_DEFINITIONS.map(
    (definition) => [definition.key, definition] as const,
  ),
);

const CONTROL_CHARS = /[\r\n\0]/;
const BPF_FORBIDDEN = new Set([
  "\r",
  "\n",
  "\0",
  ";",
  "$",
  "`",
  '"',
  "'",
  "\\",
  "#",
]);
const INTERFACE_PATTERN = /^[A-Za-z0-9_.:@-]{1,32}$/;

function invalid(message: string): never {
  throw new HttpError(400, message);
}

export function validateSettingValue(
  definition: SettingDefinition,
  rawValue: string,
): string {
  const value = rawValue.trim();

  if (definition.secret) {
    if (value.length > 255) {
      invalid(`${definition.label} 长度不能超过 255`);
    }
    if (CONTROL_CHARS.test(value) || value.includes("\\")) {
      invalid(`${definition.label} 包含非法字符`);
    }
    return value;
  }

  if (definition.input === "number") {
    if (!/^\d+$/.test(value)) {
      invalid(`${definition.label} 必须是整数`);
    }
    const number = Number(value);
    if (
      (definition.min !== undefined && number < definition.min) ||
      (definition.max !== undefined && number > definition.max)
    ) {
      invalid(
        `${definition.label} 必须在 ${definition.min ?? 0} 到 ${
          definition.max ?? 0
        } 之间`,
      );
    }
    return String(number);
  }

  if (definition.input === "logs") {
    const names = value
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    if (names.length === 0) {
      invalid("至少选择一项日志");
    }
    const unknown = names.filter((name) => !LOG_SET.has(name));
    if (unknown.length > 0) {
      invalid(`未知的日志类型：${unknown.join(", ")}`);
    }
    return LOG_VALUES.filter((name) => names.includes(name)).join(",");
  }

  if (definition.input === "url") {
    if (!value) return "";
    if (value.length > 255) {
      invalid(`${definition.label} 长度不能超过 255`);
    }
    let parsed: URL | null = null;
    try {
      parsed = new URL(value);
    } catch {
      invalid(`${definition.label} 必须是有效的 http(s) 地址`);
    }
    if (
      !parsed ||
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !parsed.hostname
    ) {
      invalid(`${definition.label} 必须是有效的 http(s) 地址`);
    }
    return value;
  }

  if (definition.key === "zeek.interface") {
    if (!value) return "";
    if (!INTERFACE_PATTERN.test(value)) {
      invalid("抓包网卡名仅支持字母、数字及 _ . : @ -，最长 32 位");
    }
    return value;
  }

  if (definition.key === "zeek.bpfFilter") {
    if (value.length > 512) {
      invalid("BPF 过滤表达式不能超过 512 个字符");
    }
    if (Array.from(value).some((char) => BPF_FORBIDDEN.has(char))) {
      invalid("BPF 过滤表达式包含不允许的字符");
    }
    return value;
  }

  if (value.length > 512) {
    invalid(`${definition.label} 长度不能超过 512`);
  }
  if (CONTROL_CHARS.test(value)) {
    invalid(`${definition.label} 包含非法字符`);
  }
  return value;
}

async function readStoredSettings(): Promise<Map<string, string>> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT setting_key, setting_value FROM ${uiTable("settings")}`,
  );
  const stored = new Map<string, string>();
  for (const row of rows) {
    stored.set(String(row.setting_key), String(row.setting_value ?? ""));
  }
  return stored;
}

function toSettingItem(
  definition: SettingDefinition,
  stored: Map<string, string>,
): SettingItem {
  const storedValue = stored.get(definition.key);
  const hasRow = storedValue !== undefined;
  const source = hasRow ? "database" : "default";

  if (definition.secret) {
    const configuredInDb = Boolean((storedValue ?? "").trim());
    const configuredInEnv = Boolean(
      definition.envFallback &&
        (process.env[definition.envFallback] ?? "").trim(),
    );
    const configured = configuredInDb || configuredInEnv;
    return {
      key: definition.key,
      group: definition.group,
      label: definition.label,
      description: definition.description,
      input: definition.input,
      value: null,
      isSecret: true,
      configured,
      masked: configured ? SECRET_MASK : undefined,
      source,
      min: definition.min,
      max: definition.max,
      placeholder: definition.placeholder,
      options: definition.options,
    };
  }

  return {
    key: definition.key,
    group: definition.group,
    label: definition.label,
    description: definition.description,
    input: definition.input,
    value: hasRow ? (storedValue ?? "") : definition.defaultValue,
    isSecret: false,
    configured: true,
    source,
    min: definition.min,
    max: definition.max,
    placeholder: definition.placeholder,
    options: definition.options,
  };
}

export async function getSettingItems(): Promise<SettingItem[]> {
  const stored = await readStoredSettings();
  return SETTING_DEFINITIONS.map((definition) =>
    toSettingItem(definition, stored),
  );
}

export async function updateSettings(
  values: Record<string, string>,
): Promise<SettingItem[]> {
  const prepared: Array<{ key: string; value: string; isSecret: boolean }> = [];

  for (const [key, rawValue] of Object.entries(values)) {
    const definition = DEFINITION_BY_KEY.get(key);
    if (!definition) {
      throw new HttpError(400, `未知设置项：${key}`);
    }

    if (definition.secret) {
      const secretValue = String(rawValue ?? "").trim();
      if (
        !secretValue ||
        secretValue === SECRET_MASK ||
        secretValue === "***"
      ) {
        continue;
      }
      prepared.push({
        key,
        value: validateSettingValue(definition, secretValue),
        isSecret: true,
      });
      continue;
    }

    prepared.push({
      key,
      value: validateSettingValue(definition, String(rawValue ?? "")),
      isSecret: false,
    });
  }

  if (prepared.length > 0) {
    const pool = getPool();
    const connection = await pool.getConnection();
    let started = false;
    try {
      await connection.beginTransaction();
      started = true;
      for (const item of prepared) {
        await connection.execute(
          `INSERT INTO ${uiTable("settings")}
             (setting_key, setting_value, is_secret)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE setting_value = ?, is_secret = ?`,
          [
            item.key,
            item.value,
            item.isSecret ? 1 : 0,
            item.value,
            item.isSecret ? 1 : 0,
          ],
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
      throw error;
    } finally {
      connection.release();
    }
  }

  return getSettingItems();
}

export interface RadiusTimeoutDefaults {
  sessionTimeout: number | null;
  idleTimeout: number | null;
  interimInterval: number | null;
}

function positiveTimeout(
  raw: string | undefined,
  fallback: string,
  max: number,
): number | null {
  const value = Number(raw ?? fallback);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(Math.floor(value), max);
}

export async function getRadiusTimeoutDefaults(): Promise<RadiusTimeoutDefaults> {
  const stored = await readStoredSettings();
  const read = (key: string, fallback: string, max: number) =>
    positiveTimeout(
      stored.get(key),
      DEFINITION_BY_KEY.get(key)?.defaultValue ?? fallback,
      max,
    );

  return {
    sessionTimeout: read("radius.defaultSessionTimeout", "3600", 86400),
    idleTimeout: read("radius.defaultIdleTimeout", "600", 86400),
    interimInterval: read("radius.interimInterval", "300", 3600),
  };
}

export interface OpnsenseApiConfig {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  zoneId: number;
  verifyTls: boolean;
}

function envInteger(
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    return fallback;
  }
  return value;
}

function envBoolean(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  return fallback;
}

/**
 * Server-only OPNsense credentials for mutations (force disconnect).
 * Values saved in the settings UI win over the environment fallbacks.
 * Never return this object from an API route.
 */
export async function getOpnsenseApiConfig(): Promise<OpnsenseApiConfig> {
  const stored = await readStoredSettings();
  const read = (key: string, envName: string): string => {
    const storedValue = (stored.get(key) ?? "").trim();
    if (storedValue) return storedValue;
    return (process.env[envName] ?? "").trim();
  };

  const baseUrl = read("opnsense.baseUrl", "OPNSENSE_URL");
  const apiKey = read("opnsense.apiKey", "OPNSENSE_API_KEY");
  const apiSecret = read("opnsense.apiSecret", "OPNSENSE_API_SECRET");

  if (!baseUrl) {
    throw new HttpError(503, "尚未配置 OPNsense 地址");
  }
  if (!apiKey || !apiSecret) {
    throw new HttpError(503, "尚未配置 OPNsense API 凭据");
  }

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new HttpError(503, "OPNsense 地址无效");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password
  ) {
    throw new HttpError(503, "OPNsense 地址必须是有效的 http(s) 地址");
  }

  return {
    baseUrl,
    apiKey,
    apiSecret,
    zoneId: envInteger("OPNSENSE_ZONE_ID", 0, 0, 65535),
    // The project's OPNsense uses a self-signed certificate by default;
    // deployments set OPNSENSE_VERIFY_TLS=false like the collector does.
    verifyTls: envBoolean("OPNSENSE_VERIFY_TLS", true),
  };
}
