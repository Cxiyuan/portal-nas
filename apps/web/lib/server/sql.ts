export function assertIdentifier(
  value: string | undefined,
  fallback: string,
): string {
  const candidate = (value ?? "").trim();
  const normalized = candidate || fallback;
  if (!/^[A-Za-z0-9_]+$/.test(normalized)) {
    throw new Error(`Invalid SQL identifier: ${normalized}`);
  }
  return normalized;
}
