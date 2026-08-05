import { extensionStateDir, PermissionGuardStore } from "@synthryn/sypi-coding-agent";
export * from "@synthryn/sypi-coding-agent";
/** Guard config file for a ruleset: `sypi/permissions/<ruleset>.guard.json`. */
const guardStore = new PermissionGuardStore({ directory: () => extensionStateDir("permissions") });
export function guardConfigPath(ruleset) {
  return guardStore.path(ruleset);
}
/** Load per-ruleset guard config; missing/malformed → safe defaults ({}). */
export function loadGuardConfig(ruleset) {
  return guardStore.load(ruleset);
}
