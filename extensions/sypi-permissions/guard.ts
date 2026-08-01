import { PermissionGuardStore, type GuardConfig } from "@synthryn/sypi-coding-agent";
import { stateDir } from "../../core/paths.ts";

export * from "@synthryn/sypi-coding-agent";

/** Guard config file for a ruleset: `sypi/permissions/<ruleset>.guard.json`. */
const guardStore = new PermissionGuardStore({ directory: () => stateDir("permissions") });

export function guardConfigPath(ruleset: string): string {
  return guardStore.path(ruleset);
}

/** Load per-ruleset guard config; missing/malformed → safe defaults ({}). */
export function loadGuardConfig(ruleset: string): GuardConfig {
  return guardStore.load(ruleset);
}
