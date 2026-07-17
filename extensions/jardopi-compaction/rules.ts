/**
 * jardopi-compaction — per-model threshold rule engine (T-190).
 *
 * A first-match-by-type list (exact modelId → regex → version-bounds); each
 * matched rule sets an absolute-token AND/OR fractional-window cut point. The
 * whole file is validated once and falls back to a safe empty ruleset on any
 * parse/shape error (validate-whole-file-then-safe-default) — a bad config never
 * disables the code-default threshold. Pure + host-call-free for tests.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";

/**
 * One per-model rule. Match keys (`model` exact, `regex`, `versionMin`/
 * `versionMax` bounds) select the rule; `maxTokens`/`fraction` set the cut point
 * combined per `combine` ("or" = whichever hits first, the conservative default;
 * "and" = both must hold).
 */
export interface CompactionRule {
  /** Exact model-id match (highest precedence). */
  model?: string;
  /** Regex matched against the model id (second precedence). */
  regex?: string;
  /** Inclusive lower version bound, e.g. "3.5" (third precedence). */
  versionMin?: string;
  /** Inclusive upper version bound. */
  versionMax?: string;
  /** Absolute-token cut point. */
  maxTokens?: number;
  /** Fractional-window cut point (0–1). */
  fraction?: number;
  /** How to combine maxTokens + fraction. Default "or". */
  combine?: "and" | "or";
}

/** The `compaction.json` shape: a flat first-match rule list. */
export interface CompactionRulesFile {
  rules: CompactionRule[];
}

const RULE_SCHEMA = Type.Object({
  model: Type.Optional(Type.String()),
  regex: Type.Optional(Type.String()),
  versionMin: Type.Optional(Type.String()),
  versionMax: Type.Optional(Type.String()),
  maxTokens: Type.Optional(Type.Number()),
  fraction: Type.Optional(Type.Number()),
  combine: Type.Optional(Type.Union([Type.Literal("and"), Type.Literal("or")])),
});

const RULES_FILE_SCHEMA = Type.Object({
  rules: Type.Array(RULE_SCHEMA),
});

/** The safe default: no rules, so every model falls back to the profile/code threshold. */
export const EMPTY_RULES: CompactionRulesFile = { rules: [] };

/** Whether a string compiles as a regex (guards `validate` + `resolve` against a throw). */
function isValidRegex(pattern: string): boolean {
  try {
    return new RegExp(pattern) instanceof RegExp;
  } catch {
    return false;
  }
}

/**
 * Validate a parsed `compaction.json` as a whole; undefined when it fails the
 * schema (caller substitutes {@link EMPTY_RULES} and reports a diagnostic). Also
 * rejects a rule with a syntactically-invalid regex so `resolve` never throws.
 */
export function validateRulesFile(raw: unknown): CompactionRulesFile | undefined {
  if (!Check(RULES_FILE_SCHEMA, raw)) return undefined;
  const file = raw as CompactionRulesFile;
  for (const rule of file.rules) {
    if (rule.regex !== undefined && !isValidRegex(rule.regex)) return undefined;
  }
  return file;
}

/** Numeric version tuple from the first `\d+(.\d+)*` run in a model id, or undefined. */
export function parseModelVersion(modelId: string): number[] | undefined {
  const match = /\d+(?:\.\d+)*/.exec(modelId);
  if (match === null) return undefined;
  return match[0].split(".").map((part) => Number(part));
}

/** Compare two numeric version tuples (missing components count as 0). */
export function compareVersions(a: readonly number[], b: readonly number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/** Is the model id's version within [min, max] (either bound optional)? */
export function versionInBounds(modelId: string, min?: string, max?: string): boolean {
  const version = parseModelVersion(modelId);
  if (version === undefined) return false;
  if (min !== undefined) {
    const bound = parseModelVersion(min);
    if (bound === undefined || compareVersions(version, bound) < 0) return false;
  }
  if (max !== undefined) {
    const bound = parseModelVersion(max);
    if (bound === undefined || compareVersions(version, bound) > 0) return false;
  }
  return true;
}

/**
 * First matching rule for a model id, by type precedence: exact `model` beats
 * `regex` beats version-bounds; within a type the first listed rule wins.
 * Undefined when nothing matches (caller uses the fallback threshold).
 */
export function resolveCompactionRule(
  rules: readonly CompactionRule[],
  modelId: string,
): CompactionRule | undefined {
  const exact = rules.find((rule) => rule.model !== undefined && rule.model === modelId);
  if (exact !== undefined) return exact;
  const byRegex = rules.find(
    (rule) =>
      rule.regex !== undefined && isValidRegex(rule.regex) && new RegExp(rule.regex).test(modelId),
  );
  if (byRegex !== undefined) return byRegex;
  return rules.find(
    (rule) =>
      (rule.versionMin !== undefined || rule.versionMax !== undefined) &&
      versionInBounds(modelId, rule.versionMin, rule.versionMax),
  );
}

/**
 * Does usage reach the compaction cut point for a resolved rule? With no rule,
 * or a rule that sets neither cut point, falls back to `fallbackFraction`
 * (profile/code threshold). A rule combines its token + fraction cut points per
 * `combine` — "and" needs both defined-and-hit, "or" (default) needs either.
 */
export function ruleTriggers(
  tokens: number,
  contextWindow: number,
  rule: CompactionRule | undefined,
  fallbackFraction: number,
): boolean {
  const fractionHit = (fraction: number): boolean =>
    contextWindow > 0 && tokens / contextWindow >= fraction;
  if (rule === undefined) return fractionHit(fallbackFraction);
  const hasTokens = rule.maxTokens !== undefined;
  const hasFraction = rule.fraction !== undefined;
  if (!hasTokens && !hasFraction) return fractionHit(fallbackFraction);
  const tokenHit = hasTokens && tokens >= (rule.maxTokens ?? 0);
  const fracHit = hasFraction && fractionHit(rule.fraction ?? 1);
  if (rule.combine === "and") {
    // Both cut points must be present AND hit; a single-cut rule degrades to it.
    if (hasTokens && hasFraction) return tokenHit && fracHit;
    return hasTokens ? tokenHit : fracHit;
  }
  return tokenHit || fracHit;
}
