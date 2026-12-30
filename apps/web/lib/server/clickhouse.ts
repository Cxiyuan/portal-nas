import { createClient } from "@clickhouse/client";

import { assertIdentifier } from "./sql";

type AppClickHouseClient = ReturnType<typeof createClient>;

export const CH_DB = assertIdentifier(
  process.env.CLICKHOUSE_DB ?? process.env.CH_DB,
  "audit",
);

export type ChTableName =
  | "events"
  | "auth_sessions"
  | "auth_sessions_current"
  | "zeek_conn"
  | "zeek_dns"
  | "zeek_ssl"
  | "zeek_http"
  | "zeek_quic";

export function chTable(name: ChTableName): string {
  return `\`${CH_DB}\`.\`${name}\``;
}

function create(): AppClickHouseClient {
  const url =
    process.env.CLICKHOUSE_URL ??
    process.env.CH_URL ??
    `http://${process.env.CH_HOST ?? "clickhouse"}:${process.env.CH_PORT ?? "8123"}`;

  return createClient({
    url,
    username:
      process.env.CLICKHOUSE_USER ?? process.env.CH_USER ?? "default",
    password: process.env.CLICKHOUSE_PASSWORD ?? process.env.CH_PASSWORD ?? "",
    database: CH_DB,
    application: "audit-web",
    request_timeout: 60_000,
  });
}

const globalForCh = globalThis as typeof globalThis & {
  __auditClickHouse?: AppClickHouseClient;
};

export function getClickHouse(): AppClickHouseClient {
  if (!globalForCh.__auditClickHouse) {
    globalForCh.__auditClickHouse = create();
  }
  return globalForCh.__auditClickHouse;
}

export type ClickHouseParams = Record<string, string | number>;
export type ClickHouseSettings = Record<string, string | number>;

export interface ChQueryOptions {
  /**
   * Skip the process-wide web query slot. Only for tiny probes (SELECT 1)
   * whose result says nothing about query cost; heavy dashboard/events
   * queries must stay queued so the ClickHouse memory budget is not
   * overcommitted again (R4 / code 241).
   */
  skipQueue?: boolean;
}

const MAX_MEMORY_USAGE =
  process.env.CH_MAX_MEMORY_USAGE?.trim() || "1610612736"; // 1.5 GiB
const MAX_GROUP_BY =
  process.env.CH_MAX_BYTES_BEFORE_EXTERNAL_GROUP_BY?.trim() || "536870912";
const MAX_BYTES_IN_JOIN =
  process.env.CH_MAX_BYTES_IN_JOIN?.trim() || "1073741824";
const MAX_THREADS = Number(process.env.CH_MAX_THREADS ?? "2") || 2;

// Polling clients can issue several dashboard/account queries at once. The
// ClickHouse server has a single memory budget, so cap web-side concurrency
// instead of letting overcommit kill a query with HTTP 500.
const MAX_CONCURRENT_QUERIES = 1;
let activeQueries = 0;
const queryWaiters: Array<() => void> = [];

async function acquireQuerySlot(): Promise<void> {
  if (activeQueries < MAX_CONCURRENT_QUERIES) {
    activeQueries += 1;
    return;
  }
  await new Promise<void>((resolve) => queryWaiters.push(resolve));
  // The releasing query transfers its slot to this waiter; activeQueries is
  // intentionally left unchanged here.
}

function releaseQuerySlot(): void {
  const next = queryWaiters.shift();
  if (next) {
    next();
    return;
  }
  activeQueries = Math.max(0, activeQueries - 1);
}

export async function chJson<T>(
  query: string,
  params?: ClickHouseParams,
  settings?: ClickHouseSettings,
  options: ChQueryOptions = {},
): Promise<T[]> {
  const queued = options.skipQueue !== true;
  if (queued) await acquireQuerySlot();
  try {
    const result = await getClickHouse().query({
      query,
      query_params: params,
      format: "JSONEachRow",
      clickhouse_settings: {
        // Bounded per-query memory and spill-to-disk settings. The container
        // mem_limit and ClickHouse's profile-level overcommit denominators
        // (0 = never select a query for overcommit kill) are the hard guard.
        max_memory_usage: MAX_MEMORY_USAGE,
        max_threads: MAX_THREADS,
        max_bytes_before_external_group_by: MAX_GROUP_BY,
        max_bytes_before_external_sort: MAX_GROUP_BY,
        max_bytes_in_join: MAX_BYTES_IN_JOIN,
        // ClickHouse 25.8 ASOF JOIN supports full_sorting_merge, not
        // grace_hash. Non-ASOF joins use the same safe default.
        join_algorithm: "full_sorting_merge",
        memory_overcommit_ratio_denominator: "0",
        memory_overcommit_ratio_denominator_for_user: "0",
        ...settings,
      },
    });
    return await result.json<T>();
  } finally {
    if (queued) releaseQuerySlot();
  }
}
