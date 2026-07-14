/**
 * jardopi-core/perm-client — pure permission-ruleset client (E4).
 *
 * Rules are JSONL, one rule per line, per ruleset file at
 * `jardopi/permissions/<ruleset>.jsonl`. First matching rule wins; no match →
 * "ask"; headless (no UI to ask) downgrades "ask" to "deny" — safe default.
 * The interactive prompt + parser-aware bash analysis live in
 * jardopi-permissions; this client stays small and dependency-free.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeProfile, readProfile, rulesetFor } from "./profile.ts";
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

/** Load a ruleset (JSONL; malformed lines are skipped). Missing file → []. */
export function loadRuleset(name: string): PermissionRule[] {
  let raw: string;
  try {
    raw = readFileSync(rulesetPath(name), "utf8");
  } catch {
    return [];
  }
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
  writeFileSync(rulesetPath(name), rules.length > 0 ? `${body}\n` : "");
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
