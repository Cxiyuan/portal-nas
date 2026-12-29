// Shared username rules for RADIUS accounts. Keep this module free of
// server-only imports so the admin dialog and API validation stay in sync.

export const RADIUS_USERNAME_MAX_CHARS = 64;
// RFC 2865 User-Name is a single RADIUS attribute (max 253 octets). Leave
// headroom for the attribute header and keep 64 CJK characters (192 bytes)
// working; 4-byte scripts are capped by this byte limit.
export const RADIUS_USERNAME_MAX_BYTES = 200;

// Unicode letters/digits plus the separators already supported by the
// console. U+00B7 (·) is included for names such as 阿依古丽·买买提.
const RADIUS_USERNAME_PATTERN = /^[\p{L}\p{M}\p{N}_.@·-]+$/u;

// Used by ops-agent GET /health/radius. A real user with this name would make
// the probe return Access-Accept and turn the health page red.
const RESERVED_USERNAMES = new Set(["__audit_health_probe__"]);

export function normalizeRadiusUsername(value: string): string {
  return value.trim().normalize("NFC");
}

/**
 * Same Unicode rules as usernames, with wording aimed at group names.
 * Returns null when the group name is valid.
 */
export function radiusGroupNameError(value: string): string | null {
  const message = radiusUsernameError(value);
  return message ? message.replaceAll("用户名", "组名") : null;
}

export function radiusUsernameError(value: string): string | null {
  const username = normalizeRadiusUsername(value);
  if (!username) return "请输入用户名";
  if (RESERVED_USERNAMES.has(username)) return "该用户名为系统保留";
  if ([...username].length > RADIUS_USERNAME_MAX_CHARS) {
    return `用户名不能超过 ${RADIUS_USERNAME_MAX_CHARS} 个字符`;
  }
  if (
    new TextEncoder().encode(username).length > RADIUS_USERNAME_MAX_BYTES
  ) {
    return "用户名过长，请缩短后再试";
  }
  if (!RADIUS_USERNAME_PATTERN.test(username)) {
    return "用户名仅支持中英文、数字及 _ . @ · -，长度 1-64";
  }
  return null;
}
