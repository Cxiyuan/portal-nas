/**
 * Password policy shared by the change-password API and the login flow.
 *
 * `admin123` is kept as the bootstrap default because the owner explicitly
 * wants the first login to work out of the box. It is never accepted as a
 * *new* password, and any account that still uses it is forced to change it
 * before the rest of the API becomes available.
 */

export const DEFAULT_ADMIN_PASSWORD = "admin123";
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

export function isDefaultPassword(password: string): boolean {
  return password === DEFAULT_ADMIN_PASSWORD;
}

/** Returns human-readable policy violations; an empty array means accepted. */
export function passwordPolicyErrors(
  password: string,
  username: string,
): string[] {
  const errors: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) {
    errors.push(`新密码至少 ${PASSWORD_MIN_LENGTH} 位`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    errors.push(`新密码不能超过 ${PASSWORD_MAX_LENGTH} 位`);
  }
  if (isDefaultPassword(password)) {
    errors.push("新密码不能使用默认密码 admin123");
  }
  if (username && password.toLowerCase() === username.toLowerCase()) {
    errors.push("新密码不能与用户名相同");
  }
  if (/^\d+$/.test(password)) {
    errors.push("新密码不能为纯数字");
  }
  return errors;
}
