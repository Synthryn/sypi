export const SERVICE = "sypi-mysql";
export function sshAccount(name) {
  return `${name}#ssh`;
}
export const UNLOCK_TTL_MS = 30 * 60 * 1000;
