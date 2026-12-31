import type { Role } from "../types";

export interface AdminUserState {
  role: Role;
  enabled: boolean;
  /** Count of OTHER enabled admins, excluding the target row. */
  otherEnabledAdmins: number;
}

export interface AdminUserNextState {
  role?: Role;
  enabled?: boolean;
}

/**
 * Pure last-admin guard shared by the service layer and standalone tests.
 * Returns a user-facing reason when the change must be rejected.
 */
export function adminGuardViolation(
  current: AdminUserState,
  next: AdminUserNextState,
): string | null {
  if (!current.enabled || current.role !== "admin") return null;

  const nextRole = next.role ?? current.role;
  const nextEnabled = next.enabled ?? current.enabled;
  const removesEnabledAdmin = !nextEnabled || nextRole !== "admin";
  if (!removesEnabledAdmin || current.otherEnabledAdmins > 0) return null;

  if (!nextEnabled && nextRole !== "admin") {
    return "不能禁用或降级最后一个启用的管理员";
  }
  if (!nextEnabled) {
    return "不能禁用最后一个启用的管理员";
  }
  return "不能将最后一个启用的管理员降级为审计员";
}
