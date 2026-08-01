/**
 * sypi-core/perm-client — pure permission-ruleset client. Rules are JSONL
 * per `sypi/permissions/<ruleset>.jsonl`; first match wins, no match →
 * "ask", headless downgrades "ask" to "deny" (safe default).
 */
import { appendFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  evaluate,
  type PermissionDecision,
  type PermissionQuery,
  type PermissionRule,
} from "../packages/coding-agent/src/core/permission-rules.ts";
import { PermissionRulesetStore } from "../packages/coding-agent/src/core/permission-ruleset-store.ts";
import { resolveProfile, rulesetFor } from "./profile.ts";
import { stateDir } from "./paths.ts";

export {
  commandGlobMatches,
  evaluate,
  globToRegExp,
  ruleMatches,
} from "../packages/coding-agent/src/core/permission-rules.ts";
export type {
  PermissionDecision,
  PermissionQuery,
  PermissionRule,
} from "../packages/coding-agent/src/core/permission-rules.ts";

// A ruleset name becomes part of a state-file path. Keep it a single segment so
// a trusted profile cannot redirect permission reads or writes outside state.
const RULESET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

function requireRulesetName(name: string): string {
  if (!RULESET_NAME_PATTERN.test(name)) {
    throw new Error(`invalid permission ruleset name ${JSON.stringify(name)}`);
  }
  return name;
}

export class PermissionRulesetError extends Error {
  override readonly name = "PermissionRulesetError";
}

export interface CheckOptions {
  /** Ruleset name; defaults to the active profile's ruleset. */
  ruleset?: string;
  /** No interactive UI available — "ask" becomes "deny". */
  headless?: boolean;
  /** Project cwd for profile override resolution. */
  cwd?: string;
  /** Honor a project profile only after the host has trusted this project. */
  projectTrusted?: boolean;
}

export function rulesetPath(name: string): string {
  return join(stateDir("permissions"), `${requireRulesetName(name)}.jsonl`);
}

const packageRulesets = new PermissionRulesetStore({ directory: () => stateDir("permissions") });

/** Drop the ruleset cache (tests). */
export function resetRulesetCache(): void {
  packageRulesets.reset();
}

/** Load a ruleset. Missing file → []; malformed data throws and authorizes nothing. */
export function loadRuleset(name: string): PermissionRule[] {
  return packageRulesets.load(name);
}

/** Names of all ruleset files on disk (sorted). */
export function listRulesets(): string[] {
  try {
    return readdirSync(stateDir("permissions"))
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => f.slice(0, -".jsonl".length))
      .filter((name) => RULESET_NAME_PATTERN.test(name))
      .toSorted();
  } catch {
    return [];
  }
}

/**
 * Overwrite a ruleset file with `rules` (full-file rewrite, JSONL). Unlike an
 * append, this can remove or replace rules — the interactive editor needs it.
 */
export function writeRuleset(name: string, rules: readonly PermissionRule[]): void {
  const body = rules.map((rule) => JSON.stringify(rule)).join("\n");
  const path = rulesetPath(name);
  writeFileSync(path, rules.length > 0 ? `${body}\n` : "");
  // Drop the cached parse so an immediate loadRuleset reflects this write even if
  // the new mtime collides with the cached one (same-millisecond rewrite).
  packageRulesets.reset();
}

/** Append one rule and invalidate the hot-path cache before the next decision. */
export function appendRulesetRule(name: string, rule: PermissionRule): void {
  const path = rulesetPath(name);
  appendFileSync(path, `${JSON.stringify(rule)}\n`);
  packageRulesets.reset();
}

/**
 * Check a query against a ruleset. Defaults to the active profile's ruleset;
 * headless downgrades "ask" to "deny".
 */
export function check(query: PermissionQuery, options?: CheckOptions): PermissionDecision {
  const ruleset =
    options?.ruleset ?? rulesetFor(resolveProfile(options?.cwd, options?.projectTrusted === true));
  const decision = evaluate(loadRuleset(ruleset), query);
  if (decision === "ask" && options?.headless === true) return "deny";
  return decision;
}
