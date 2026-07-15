/**
 * jardopi-slop/rules — the Typebox `Rule` schema and the layered rule loader.
 *
 * A rule is a seeded, hand-editable JSON object (see `rules/*.json`), not a
 * frozen `const`. Rules are a **discriminated union on `engine`** (L10 clause 5,
 * "adjust without code change"):
 *   - `regex`     — a byte-faithful regex run by the scanner (regex REQUIRED)
 *   - `heuristic` — a regex candidate set narrowed by a coded density predicate
 *   - `agent`     — pure model judgment, surfaced as guidance (regex FORBIDDEN)
 * The union is closed (`additionalProperties: false`) so an `agent` rule that
 * carries a `regex` fails validation, and a `regex` rule missing its `regex`
 * fails too — both rejected at load, never trusted.
 *
 * Load order mirrors `jardopi-subagents/agentdefs.ts:5-13`: three scopes, later
 * winning on `id` collision — bundled `rules/` → user `~/.pi/agent/jardopi/slop/`
 * → project `<cwd>/.pi/jardopi/slop/`. `enabled:false` disables a rule with no
 * code change. A malformed file is skipped and reported as a diagnostic.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import type { Static } from "typebox";
import { Check } from "typebox/value";
import { projectOverrideDir, stateDir } from "../../core/index.ts";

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
 * points at the shipped rules whether jardopi runs from the repo or is
 * installed as a Pi package (T-081). */
export function bundledRulesDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "rules");
}

/** User-global rule dir — `~/.pi/agent/jardopi/slop/` (seeded on first run). */
export function userRulesDir(): string {
  return stateDir("slop");
}

/** Project override rule dir — `<cwd>/.pi/jardopi/slop/`, or undefined when the
 * user has not created the `.pi/jardopi` override (the one honored in-repo path). */
export function projectRulesDir(cwd: string): string | undefined {
  const override = projectOverrideDir(cwd);
  return override === undefined ? undefined : join(override, "slop");
}

/** The three-scope load path in precedence order (later wins on id). */
export function ruleLoadDirs(cwd: string): string[] {
  const dirs = [bundledRulesDir(), userRulesDir()];
  const project = projectRulesDir(cwd);
  if (project !== undefined) dirs.push(project);
  return dirs;
}

/**
 * Load every `*.json` rule file across `dirs` in order; later dirs win on `id`.
 * Each file is a JSON array of rules; each element is Typebox-gated. A parse
 * error, a non-array file, or an invalid element becomes a diagnostic — the
 * load itself never throws and always yields the valid rules.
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

/** Convenience: layered load for a cwd (bundled → user → project). */
export function loadRules(cwd: string): LoadedRules {
  return loadRulesFromDirs(ruleLoadDirs(cwd));
}
