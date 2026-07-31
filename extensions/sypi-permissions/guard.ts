import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isGuardConfig,
  type GuardConfig,
} from "../../packages/coding-agent/src/core/permission-command-guard.ts";
import { stateDir } from "../../core/paths.ts";

export * from "../../packages/coding-agent/src/core/permission-command-guard.ts";

/** Guard config file for a ruleset: `sypi/permissions/<ruleset>.guard.json`. */
export function guardConfigPath(ruleset: string): string {
  return join(stateDir("permissions"), `${ruleset}.guard.json`);
}

/** Load per-ruleset guard config; missing/malformed → safe defaults ({}). */
export function loadGuardConfig(ruleset: string): GuardConfig {
  try {
    const parsed: unknown = JSON.parse(readFileSync(guardConfigPath(ruleset), "utf8"));
    if (isGuardConfig(parsed)) return parsed;
  } catch {
    // missing or malformed file → all built-ins on, no custom patterns
  }
  return {};
}
