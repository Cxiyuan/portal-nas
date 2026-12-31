import type { AssetDeviceType } from "./asset-meta";

export type Role = "admin" | "auditor";

export interface SessionUser {
  username: string;
  role: Role;
  /**
   * True when the account still uses the bootstrap default password. Such a
   * session may only call change-password / logout / me until it is rotated.
   */
  mustChangePassword?: boolean;
}

export type EventType = "dns" | "tls" | "http" | "quic";

export type IdentityStatus = "mapped" | "unmapped";

export interface TrendPoint {
  time: string;
  dns: number;
  tls: number;
  http: number;
  quic: number;
}

export interface DomainCount {
  domain: string;
  count: number;
}

export interface IpCount {
  ip: string;
  count: number;
}

export interface EventItem {
  ts: string;
  type: EventType;
  account: string | null;
  identityStatus: IdentityStatus;
  principalType: string | null;
  ip: string;
  /** Destination/server IP (empty for DNS events). */
  serverIp: string;
  host: string;
  target: string;
  detail: string;
  uid: string;
  communityId: string;
}

export interface EventsResponse {
  items: EventItem[];
  total: number;
  page: number;
  pageSize: number;
  order: "asc" | "desc";
}

export interface SessionItem {
  sessionId: string;
  account: string;
  principalType: string;
  ip: string;
  mac: string;
  start: string;
  end: string | null;
  bytesIn: number;
  bytesOut: number;
  authMethod: string;
  zone: number;
  nasId: string;
  endReason: string;
}

export interface RecentSession {
  sessionId: string;
  account: string;
  principalType: string;
  ip: string;
  mac: string;
  start: string;
  /** API contract alias for the session start time. */
  since: string;
}

export interface SessionsResponse {
  items: SessionItem[];
  total: number;
  page: number;
  pageSize: number;
  state: "online" | "history";
}

export interface OverviewResponse {
  onlineUsers: number;
  onlineDevices: number;
  activeIps: number;
  events: Record<EventType, number>;
  /** Successful HTTP Host, established TLS SNI, and observed QUIC SNI; never DNS qnames. */
  topDomains: DomainCount[];
  /** Actual server_ip of successful HTTP, established TLS, and observed QUIC connections. */
  topIps: IpCount[];
  recentSessions: RecentSession[];
  trend: TrendPoint[];
  generatedAt: string;
}

export interface AccountIpHistory {
  ip: string;
  first: string;
  last: string;
  sessions: number;
}

export interface AccountOnlineIp {
  ip: string;
  /** Number of open sessions currently using this IP. */
  sessions: number;
  firstSeen: string;
  lastSeen: string;
}

export interface AccountOnline {
  /** Unique open session IDs for the account (a multi-IP session counts once). */
  count: number;
  ips: AccountOnlineIp[];
}

export interface AccountDetailResponse {
  account: string;
  range: { from: string; to: string };
  ips: AccountIpHistory[];
  /** Currently open user sessions, never historical IPs. */
  online: AccountOnline;
  /** Same connection-based definition as Overview topDomains. */
  topDomains: DomainCount[];
  eventCounts: Record<EventType, number>;
  sessions: SessionItem[];
  timeline: TrendPoint[];
  totals: { events: number; sessions: number };
  generatedAt: string;
}

export type AccountDisconnectScope = "account" | "ip";

export type AccountDisconnectTargetStatus =
  | "disconnected"
  | "already_offline"
  | "partial"
  | "failed"
  | "not_online";

export interface AccountDisconnectTargetResult {
  ip: string;
  sessions: number;
  disconnectedSessions: number;
  alreadyOfflineSessions: number;
  failedSessions: number;
  status: AccountDisconnectTargetStatus;
  error?: string;
}

export interface AccountDisconnectResponse {
  ok: boolean;
  account: string;
  scope: AccountDisconnectScope;
  ip: string | null;
  results: AccountDisconnectTargetResult[];
  /** Unique sessions confirmed disconnected (not a sum of per-IP rows). */
  disconnectedSessions: number;
  /** Unique sessions OPNsense already no longer knew about. */
  alreadyOfflineSessions: number;
  failedSessions: number;
  message?: string;
  generatedAt: string;
}

export type ConcurrentLimitSource = "user" | "group" | "default";

export interface RadiusUser {
  username: string;
  hasPassword: boolean;
  sessionTimeout: number | null;
  idleTimeout: number | null;
  interimInterval: number | null;
  /** Explicit personal Simultaneous-Use value (1-6), null = no override. */
  concurrentLimit: number | null;
  /** Effective limit after user -> group -> default resolution. */
  effectiveConcurrentLimit: number;
  concurrentLimitSource: ConcurrentLimitSource;
}

export interface RadiusUsersResponse {
  items: RadiusUser[];
  total: number;
  page: number;
  pageSize: number;
}

export interface RadiusAttribute {
  attribute: string;
  op: string;
  value: string;
}

export interface RadiusGroup {
  groupname: string;
  members: string[];
  memberCount: number;
  checkAttributes: RadiusAttribute[];
  replyAttributes: RadiusAttribute[];
  /** Group-level Simultaneous-Use value (1-6), null = no group override. */
  concurrentLimit: number | null;
}

export interface RadiusGroupsResponse {
  items: RadiusGroup[];
  total: number;
  page: number;
  pageSize: number;
}

export interface RadiusNas {
  id: number;
  nasname: string;
  shortname: string;
  type: string;
  ports: number | null;
  hasSecret: boolean;
  server: string;
  community: string;
  description: string;
}

export interface RadiusNasResponse {
  items: RadiusNas[];
  total: number;
  page: number;
  pageSize: number;
}

export interface RadiusAuthLogEntry {
  id: number;
  username: string;
  reply: string;
  authdate: string;
  class: string | null;
}

export interface RadiusAuthLogResponse {
  items: RadiusAuthLogEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Asset {
  mac: string;
  assetId: string;
  owner: string;
  department: string;
  deviceType: AssetDeviceType;
  description: string;
  updatedAt: string;
}

export interface AssetsResponse {
  items: Asset[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AssetImportIssue {
  line: number;
  message: string;
}

export interface AssetImportResponse {
  ok: boolean;
  /** Data rows found in the CSV (valid or not). */
  total: number;
  created: number;
  updated: number;
  errors: AssetImportIssue[];
  error?: string;
}

export type SettingGroup =
  | "radius"
  | "zeek"
  | "clickhouse"
  | "collector"
  | "opnsense";

export type SettingInput = "number" | "text" | "url" | "password" | "logs";

export interface SettingOption {
  value: string;
  label: string;
}

export interface SettingItem {
  key: string;
  group: SettingGroup;
  label: string;
  description: string;
  input: SettingInput;
  value: string | null;
  isSecret: boolean;
  configured: boolean;
  masked?: string;
  source: "database" | "default";
  min?: number;
  max?: number;
  placeholder?: string;
  options?: SettingOption[];
}

export interface SettingsResponse {
  items: SettingItem[];
}

export interface HealthCheck {
  ok: boolean;
  latencyMs?: number;
  lastEventAt?: string | null;
  lastPollAt?: string | null;
  openSessions?: number;
  suspectClientIps?: number;
  multiClientIpSessions?: number;
  /** Collector: radacct Start/Interim accounting freshness. */
  accountingOk?: boolean | null;
  accountingLastWriteAt?: string | null;
  accountingOpenRows?: number;
  accountingMatchedSessions?: number;
  accountingActiveSessions?: number;
  accountingDetail?: string;
  version?: string;
  source?: string;
  detail?: string;
  dependencies?: Record<string, boolean>;
  error?: string;
}

export interface RadiusHealth extends HealthCheck {
  probeReply?: string;
  invalidAuthenticatorCount?: number;
  lastInvalidAuthenticatorAt?: string | null;
  logAvailable?: boolean;
}

export interface HealthResponse {
  clickhouse: HealthCheck;
  mariadb: HealthCheck;
  zeek: HealthCheck;
  collector: HealthCheck;
  opsAgent: HealthCheck;
  radius: RadiusHealth;
  checkedAt: string;
}

export interface ApplyResult {
  ok: boolean;
  service?: string;
  appliedAt?: string;
  restarted?: string[];
  retentionDays?: number;
  tables?: string[];
  message?: string;
}

export interface ApiErrorPayload {
  error: string;
  details?: string[];
}

export interface LoginResponse {
  user: SessionUser;
}

export interface LoginMfaRequiredResponse {
  mfaRequired: true;
  challengeExpiresAt: string;
}

export type LoginResult = LoginResponse | LoginMfaRequiredResponse;

export interface MfaStatusResponse {
  enabled: boolean;
  setupPending: boolean;
  recoveryCodesRemaining: number;
  /** True when this account is the only enabled console admin. */
  lastAdmin: boolean;
}

export interface MfaSetupResponse {
  /** Base32 secret; returned once and never placed in a JWT. */
  secret: string;
  otpauthUrl: string;
  /** PNG data URL for the otpauth QR code. */
  qrDataUrl: string;
}

export interface MfaEnableResponse {
  /** Recovery codes are shown exactly once; only bcrypt hashes are stored. */
  recoveryCodes: string[];
}

export interface AdminUserItem {
  username: string;
  role: Role;
  enabled: boolean;
  mfaEnabled: boolean;
  /** A secret exists but the first verification code has not been confirmed. */
  mfaPending: boolean;
  createdAt: string;
  updatedAt: string;
  /** The row belongs to the administrator viewing the list. */
  self: boolean;
}

export interface AdminUsersResponse {
  items: AdminUserItem[];
  total: number;
  page: number;
  pageSize: number;
}
