/**
 * sypi-core/perm-client — pure permission-ruleset client. Rules are JSONL
 * per `sypi/permissions/<ruleset>.jsonl`; first match wins, no match →
 * "ask", headless downgrades "ask" to "deny" (safe default).
 */
import { appendFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Errors, Check } from "typebox/value";
import {
  evaluate,
  PERMISSION_RULE_SCHEMA,
  type PermissionDecision,
  type PermissionQuery,
  type PermissionRule,
} from "../packages/coding-agent/src/core/permission-rules.ts";
import { readFileMtimeCached, resolveProfile, rulesetFor, type MtimeEntry } from "./profile.ts";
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

type RulesetParseResult =
  | { readonly ok: true; readonly rules: PermissionRule[] }
  | { readonly ok: false; readonly error: PermissionRulesetError };

function invalidRule(path: string, line: number, reason: string): RulesetParseResult {
  return {
    ok: false,
    error: new PermissionRulesetError(
      `permission ruleset "${path}" line ${line} is invalid: ${reason} - fix or remove the line`,
    ),
  };
}

function unreadableRuleset(path: string, error: unknown): RulesetParseResult {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === "ENOENT") return { ok: true, rules: [] };
  const message = error instanceof Error ? error.message : "unreadable";
  return {
    ok: false,
    error: new PermissionRulesetError(
      `permission ruleset "${path}" is unavailable: ${message} - restore or remove the ruleset`,
    ),
  };
}

/** Parse every JSONL rule strictly; one malformed line invalidates the ruleset. */
function parseRuleset(path: string, raw: string): RulesetParseResult {
  const rules: PermissionRule[] = [];
  const lines = raw.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) continue;
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return invalidRule(path, index + 1, "expected valid JSON");
    }
    if (!Check(PERMISSION_RULE_SCHEMA, parsed)) {
      const first = [...Errors(PERMISSION_RULE_SCHEMA, parsed)][0];
      const reason =
        first === undefined
          ? "expected a permission rule"
          : `${first.instancePath === "" ? "rule" : first.instancePath}: ${first.message}`;
      return invalidRule(path, index + 1, reason);
    }
    rules.push(parsed);
  }
  return { ok: true, rules };
}

/**
 * mtime-keyed cache of parsed rulesets — loadRuleset runs on every tool_call,
 * so an unchanged file is served without re-parsing; a hand-edit bumps mtime.
 */
const rulesetCache = new Map<string, MtimeEntry<RulesetParseResult>>();

/** Drop the ruleset cache (tests). */
export function resetRulesetCache(): void {
  rulesetCache.clear();
}

/** Load a ruleset. Missing file → []; malformed data throws and authorizes nothing. */
export function loadRuleset(name: string): PermissionRule[] {
  const path = rulesetPath(name);
  const result = readFileMtimeCached(
    rulesetCache,
    path,
    (raw) => parseRuleset(path, raw),
    (error): RulesetParseResult => unreadableRuleset(path, error),
  );
  if (!result.ok) throw result.error;
  return result.rules;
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
  rulesetCache.delete(path);
}

/** Append one rule and invalidate the hot-path cache before the next decision. */
export function appendRulesetRule(name: string, rule: PermissionRule): void {
  const path = rulesetPath(name);
  appendFileSync(path, `${JSON.stringify(rule)}\n`);
  rulesetCache.delete(path);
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
