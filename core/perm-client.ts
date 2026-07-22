/**
 * jardopi-core/perm-client — pure permission-ruleset client.
 *
 * Rules are JSONL, one rule per line, per ruleset file at
 * `jardopi/permissions/<ruleset>.jsonl`. First matching rule wins; no match →
 * "ask"; headless (no UI to ask) downgrades "ask" to "deny" — safe default.
 * The interactive prompt + parser-aware bash analysis live in
 * jardopi-permissions; this client stays small and dependency-free.
 */
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  activeProfile,
  readFileMtimeCached,
  readProfile,
  rulesetFor,
  type MtimeEntry,
} from "./profile.ts";
import { stateDir } from "./paths.ts";

export type PermissionDecision = "allow" | "deny" | "ask";

export interface PermissionRule {
  action: PermissionDecision;
  /** Tool name to match ("*" or absent = any tool). */
  tool?: string;
  /** Glob matched against a bash command string. */
  command?: string;
  /** Glob matched against a file path. */
  path?: string;
}

export interface PermissionQuery {
  tool: string;
  command?: string;
  path?: string;
}

export interface CheckOptions {
  /** Ruleset name; defaults to the active profile's ruleset. */
  ruleset?: string;
  /** No interactive UI available — "ask" becomes "deny". */
  headless?: boolean;
  /** Project cwd for profile override resolution. */
  cwd?: string;
}

/** Translate a glob (`*`, `**`, `?`) into an anchored RegExp. */
export function globToRegExp(glob: string): RegExp {
  let out = "^";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        out += ".*";
        i += 1;
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += ".";
    } else if (ch !== undefined && /[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else if (ch !== undefined) {
      out += ch;
    }
  }
  return new RegExp(`${out}$`);
}

/** Command globs are not path-aware: `*` crosses everything, including `/`. */
function commandGlobToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\?/g, ".")
    .replace(/\*+/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function commandMatches(glob: string, command: string): boolean {
  // A command glob may match the whole command or a prefix,
  // so "git push" also matches "git push --force origin main".
  if (commandGlobToRegExp(glob).test(command)) return true;
  return commandGlobToRegExp(glob.endsWith("*") ? glob : `${glob}*`).test(command);
}

/**
 * Public command-glob matcher (prefix-tolerant, `*` crosses spaces and `/`).
 * Used by jardopi-permissions' semantic guard for custom per-profile patterns.
 */
export function commandGlobMatches(glob: string, command: string): boolean {
  return commandMatches(glob, command);
}

/** Does a single rule match a query? */
export function ruleMatches(rule: PermissionRule, query: PermissionQuery): boolean {
  if (rule.tool !== undefined && rule.tool !== "*" && rule.tool !== query.tool) return false;
  if (rule.command !== undefined) {
    if (query.command === undefined) return false;
    if (!commandMatches(rule.command, query.command)) return false;
  }
  if (rule.path !== undefined) {
    if (query.path === undefined) return false;
    if (!globToRegExp(rule.path).test(query.path)) return false;
  }
  return true;
}

/** First matching rule wins; no match → "ask". */
export function evaluate(
  rules: readonly PermissionRule[],
  query: PermissionQuery,
): PermissionDecision {
  for (const rule of rules) {
    if (ruleMatches(rule, query)) return rule.action;
  }
  return "ask";
}

/** Path of a ruleset file. */
export function rulesetPath(name: string): string {
  return join(stateDir("permissions"), `${name}.jsonl`);
}

/** Parse ruleset JSONL into rules; malformed lines are skipped (never throws). */
function parseRuleset(raw: string): PermissionRule[] {
  const rules: PermissionRule[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "action" in parsed &&
        ((parsed as PermissionRule).action === "allow" ||
          (parsed as PermissionRule).action === "deny" ||
          (parsed as PermissionRule).action === "ask")
      ) {
        rules.push(parsed as PermissionRule);
      }
    } catch {
      // skip malformed line
    }
  }
  return rules;
}

/**
 * mtime-keyed cache of parsed rulesets. loadRuleset runs on EVERY tool_call
 * (the permissions gate); this avoids re-reading + re-parsing the JSONL when the
 * file is unchanged. A hand-edit bumps the mtime and is picked up on the next
 * call; a missing/unreadable file still yields [] (deny-by-default preserved).
 */
const rulesetCache = new Map<string, MtimeEntry<PermissionRule[]>>();

/** Drop the ruleset cache (tests). */
export function resetRulesetCache(): void {
  rulesetCache.clear();
}

/** Load a ruleset (JSONL; malformed lines are skipped). Missing file → []. */
export function loadRuleset(name: string): PermissionRule[] {
  return readFileMtimeCached(rulesetCache, rulesetPath(name), parseRuleset, () => []);
}

/** Names of all ruleset files on disk (sorted). */
export function listRulesets(): string[] {
  try {
    return readdirSync(stateDir("permissions"))
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => f.slice(0, -".jsonl".length))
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

/**
 * Check a query against a ruleset. Defaults to the active profile's ruleset;
 * headless downgrades "ask" to "deny".
 */
export function check(query: PermissionQuery, options?: CheckOptions): PermissionDecision {
  const ruleset = options?.ruleset ?? rulesetFor(readProfile(activeProfile(options?.cwd)));
  const decision = evaluate(loadRuleset(ruleset), query);
  if (decision === "ask" && options?.headless === true) return "deny";
  return decision;
}
