const SIX_GROUP = /^[0-9a-f]{1,2}$/;
const TWELVE_HEX = /^[0-9a-f]{12}$/;

/**
 * Normalize a user-supplied MAC to the canonical lowercase colon form the
 * session-collector uses (`aa:bb:cc:dd:ee:ff`).
 *
 * Accepts `:`, `-`, `.`, whitespace or no separators, and one- or two-digit
 * groups (`a:b:c:d:e:f`), mirroring `normalize_mac` in the collector. Returns
 * null when the value cannot be a 48-bit MAC address.
 */
export function normalizeMac(value: string): string | null {
  const raw = value.trim().toLowerCase();
  if (!raw) return null;

  const parts = raw.split(/[:.-]/);
  if (parts.length === 6 && parts.every((part) => SIX_GROUP.test(part))) {
    return parts.map((part) => part.padStart(2, "0")).join(":");
  }

  const compact = raw.replace(/[\s:.-]/g, "");
  if (!TWELVE_HEX.test(compact)) return null;
  return compact.match(/.{2}/g)!.join(":");
}
