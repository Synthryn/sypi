/**
 * sypi-core/perm-client — pure permission-ruleset client. Rules are JSONL
 * per `sypi/permissions/<ruleset>.jsonl`; first match wins, no match →
 * "ask", headless downgrades "ask" to "deny" (safe default).
 */
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Static, Type } from "typebox";
import { Check, Errors } from "typebox/value";
import { readFileMtimeCached, resolveProfile, rulesetFor, type MtimeEntry } from "./profile.ts";
import { stateDir } from "./paths.ts";

export type PermissionDecision = "allow" | "deny" | "ask";

// A ruleset name becomes part of a state-file path. Keep it a single segment so
// a trusted profile cannot redirect permission reads or writes outside state.
const RULESET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

function requireRulesetName(name: string): string {
  if (!RULESET_NAME_PATTERN.test(name)) {
    throw new Error(`invalid permission ruleset name ${JSON.stringify(name)}`);
  }
  return name;
}

const PERMISSION_RULE_SCHEMA = Type.Object(
  {
    action: Type.Union([Type.Literal("allow"), Type.Literal("deny"), Type.Literal("ask")]),
    /** Tool name to match ("*" or absent = any tool). */
    tool: Type.Optional(Type.String()),
    /** Glob matched against a bash command string. */
    command: Type.Optional(Type.String()),
    /** Glob matched against a file path. */
    path: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export type PermissionRule = Static<typeof PERMISSION_RULE_SCHEMA>;

export class PermissionRulesetError extends Error {
  override readonly name = "PermissionRulesetError";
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
  /** Honor a project profile only after the host has trusted this project. */
  projectTrusted?: boolean;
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
 * Used by sypi-permissions' semantic guard for custom per-profile patterns.
 */
export function commandGlobMatches(glob: string, command: string): boolean {
  return commandMatches(glob, command);
}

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
    (): RulesetParseResult => ({ ok: true, rules: [] }),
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
