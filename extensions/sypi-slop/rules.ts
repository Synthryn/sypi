/**
 * sypi-slop/rules — the Typebox `Rule` schema and the layered rule loader.
 *
 * A rule is seeded, hand-editable JSON (`rules/*.json`), not a frozen `const`,
 * discriminated on `engine`: `regex` (byte-faithful, regex required),
 * `heuristic` (regex candidates narrowed by a density predicate), or `agent`
 * (pure model judgment, regex forbidden) — the union is closed so a mismatched
 * shape is rejected at load. Load order: bundled `rules/` → user → project,
 * later wins on `id` collision; a malformed file becomes a diagnostic.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import type { Static } from "typebox";
import { Check } from "typebox/value";
import { projectOverrideDir, stateDir } from "../../core/paths.ts";

const ScopeSchema = Type.Union([Type.Literal("any"), Type.Literal("frontend")]);

/** Fields shared by every rule engine. `detect` is the human description; the
 * corpus's engine selector maps to `engine`. */
const BASE_PROPERTIES = {
  id: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1 }),
  category: Type.String({ minLength: 1 }),
  scope: ScopeSchema,
  detect: Type.String(),
  example: Type.String(),
  fix: Type.String(),
  source: Type.String(),
  enabled: Type.Optional(Type.Boolean()),
};

const CLOSED = { additionalProperties: false } as const;

const RegexRuleSchema = Type.Object(
  { ...BASE_PROPERTIES, engine: Type.Literal("regex"), regex: Type.String({ minLength: 1 }) },
  CLOSED,
);
const HeuristicRuleSchema = Type.Object(
  {
    ...BASE_PROPERTIES,
    engine: Type.Literal("heuristic"),
    regex: Type.Optional(Type.String({ minLength: 1 })),
  },
  CLOSED,
);
const AgentRuleSchema = Type.Object({ ...BASE_PROPERTIES, engine: Type.Literal("agent") }, CLOSED);

/** The discriminated union — the single validation gate for anything rule-shaped. */
export const RuleSchema = Type.Union([RegexRuleSchema, HeuristicRuleSchema, AgentRuleSchema]);

export type Rule = Static<typeof RuleSchema>;

/** Typebox gate: returns the rule when valid, else undefined (never throws). */
export function validateRule(value: unknown): Rule | undefined {
  return Check(RuleSchema, value) ? value : undefined;
}

/** A rule file that could not be loaded — surfaced as a startup diagnostic. */
export interface RuleDiagnostic {
  file: string;
  reason: string;
}

export interface LoadedRules {
  rules: Rule[];
  diagnostics: RuleDiagnostic[];
}

/** Bundled seed dir — `<ext>/rules/`, resolved relative to this file so it
 * points at the shipped rules whether sypi runs from the repo or is
 * installed as a Pi package. */
export function bundledRulesDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "rules");
}

/** User-global rule dir — `~/.pi/agent/sypi/slop/` (seeded on first run). */
export function userRulesDir(): string {
  return stateDir("slop");
}

/** Trusted project override rule dir, or undefined without an override. */
export function projectRulesDir(cwd: string): string | undefined {
  const override = projectOverrideDir(cwd);
  return override === undefined ? undefined : join(override, "slop");
}

/** The layered load path in precedence order (later wins on id). */
export function ruleLoadDirs(cwd: string, projectTrusted = false): string[] {
  const dirs = [bundledRulesDir(), userRulesDir()];
  if (projectTrusted) {
    const project = projectRulesDir(cwd);
    if (project !== undefined) dirs.push(project);
  }
  return dirs;
}

/**
 * Load every `*.json` rule file across `dirs` in order; later dirs win on `id`.
 * Each element is Typebox-gated; a parse error, non-array file, or invalid
 * element becomes a diagnostic — the load itself never throws.
 */
export function loadRulesFromDirs(dirs: readonly string[]): LoadedRules {
  const byId = new Map<string, Rule>();
  const diagnostics: RuleDiagnostic[] = [];
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries.toSorted()) {
      if (!entry.endsWith(".json")) continue;
      const file = join(dir, entry);
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(file, "utf8"));
      } catch (error) {
        diagnostics.push({ file, reason: error instanceof Error ? error.message : String(error) });
        continue;
      }
      if (!Array.isArray(parsed)) {
        diagnostics.push({ file, reason: "expected a JSON array of rules" });
        continue;
      }
      for (let index = 0; index < parsed.length; index++) {
        const rule = validateRule(parsed[index]);
        if (rule === undefined) {
          diagnostics.push({ file, reason: `rule #${index + 1} failed schema validation` });
          continue;
        }
        byId.set(rule.id, rule);
      }
    }
  }
  return { rules: [...byId.values()], diagnostics };
}

/** Convenience: layered load for a cwd, with project rules only when trusted. */
export function loadRules(cwd: string, projectTrusted = false): LoadedRules {
  return loadRulesFromDirs(ruleLoadDirs(cwd, projectTrusted));
}
