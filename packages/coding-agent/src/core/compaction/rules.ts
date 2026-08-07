/**
 * Per-model compaction cut points.
 *
 * The host's own rule reserves a fixed number of tokens at the top of the
 * window, which lands at a very different fill depending on the model: 16k held
 * back is 8% of a 200k window and 1.6% of a 1M one. A rule states the cut as a
 * fraction of the window, an absolute token count, or both, and selects the
 * model it applies to by exact id, regex, or version bounds.
 *
 * Rules live in `<agentDir>/compaction.json`; the default fraction and the
 * on/off switch come from the active profile. Every failure path falls back to
 * the host's reserve rule, so a malformed file never relaxes the cut.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProfileBlock } from "../profile.ts";

const RULES_FILE = "compaction.json";

/** Fraction of the window at which context is compacted when no rule applies. */
export const DEFAULT_CUT_FRACTION = 0.8;

/**
 * One per-model rule. Match keys (`model` exact, `regex`, `versionMin`/
 * `versionMax` bounds) select the rule; `maxTokens`/`fraction` set the cut
 * point, combined per `combine` ("or" = whichever hits first, the conservative
 * default; "and" = both must hold).
 */
export interface CompactionRule {
  model?: string;
  regex?: string;
  versionMin?: string;
  versionMax?: string;
  maxTokens?: number;
  fraction?: number;
  combine?: "and" | "or";
}

/** The `compaction.json` shape: a flat first-match rule list. */
export interface CompactionRulesFile {
  rules: CompactionRule[];
}

/** The safe default: no rules, so every model falls back to the profile fraction. */
export const EMPTY_RULES: CompactionRulesFile = { rules: [] };

/** Seed the editable rule file once without replacing a user-authored file. */
export function seedCompactionRules(agentDir: string): boolean {
  try {
    writeFileSync(join(agentDir, RULES_FILE), `${JSON.stringify(EMPTY_RULES, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST") {
      return false;
    }
    throw error;
  }
}

/** Whether a string compiles as a regex, so neither validation nor matching throws. */
function isValidRegex(pattern: string): boolean {
  try {
    RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

function optionalString(value: unknown): { ok: boolean; value?: string } {
  if (value === undefined) return { ok: true };
  return typeof value === "string" ? { ok: true, value } : { ok: false };
}

function optionalNumber(value: unknown): { ok: boolean; value?: number } {
  if (value === undefined) return { ok: true };
  return typeof value === "number" && Number.isFinite(value) ? { ok: true, value } : { ok: false };
}

/**
 * Validate one parsed rule. Undefined rejects the whole file rather than
 * dropping the rule: a rule the user meant to widen a cut, silently discarded,
 * is worse than falling back to a documented default.
 */
function validateRule(raw: unknown): CompactionRule | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const entry = raw as Record<string, unknown>;
  const model = optionalString(entry["model"]);
  const regex = optionalString(entry["regex"]);
  const versionMin = optionalString(entry["versionMin"]);
  const versionMax = optionalString(entry["versionMax"]);
  const maxTokens = optionalNumber(entry["maxTokens"]);
  const fraction = optionalNumber(entry["fraction"]);
  if (!model.ok || !regex.ok || !versionMin.ok || !versionMax.ok || !maxTokens.ok || !fraction.ok)
    return undefined;
  const combine = entry["combine"];
  if (combine !== undefined && combine !== "and" && combine !== "or") return undefined;
  if (regex.value !== undefined && !isValidRegex(regex.value)) return undefined;
  return {
    ...(model.value !== undefined ? { model: model.value } : {}),
    ...(regex.value !== undefined ? { regex: regex.value } : {}),
    ...(versionMin.value !== undefined ? { versionMin: versionMin.value } : {}),
    ...(versionMax.value !== undefined ? { versionMax: versionMax.value } : {}),
    ...(maxTokens.value !== undefined ? { maxTokens: maxTokens.value } : {}),
    ...(fraction.value !== undefined ? { fraction: fraction.value } : {}),
    ...(combine !== undefined ? { combine } : {}),
  };
}

/** Validate a parsed `compaction.json`; undefined when any part fails the shape. */
export function validateRulesFile(raw: unknown): CompactionRulesFile | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const rules = (raw as Record<string, unknown>)["rules"];
  if (!Array.isArray(rules)) return undefined;
  const validated: CompactionRule[] = [];
  for (const entry of rules) {
    const rule = validateRule(entry);
    if (rule === undefined) return undefined;
    validated.push(rule);
  }
  return { rules: validated };
}

/** Numeric version tuple from the first `\d+(.\d+)*` run in a model id. */
export function parseModelVersion(modelId: string): number[] | undefined {
  const match = /\d+(?:\.\d+)*/.exec(modelId);
  if (match === null) return undefined;
  return match[0].split(".").map((part) => Number(part));
}

/** Compare two numeric version tuples; a missing component counts as 0. */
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
 * `regex` beats version bounds, and within a type the first listed rule wins.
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
 * The token count at or above which `rule` compacts. Undefined when the window
 * is unknown and the rule states no absolute count, which leaves the decision
 * with the host's reserve rule.
 */
export function ruleCutTokens(
  contextWindow: number,
  rule: CompactionRule | undefined,
  fallbackFraction: number,
): number | undefined {
  const fromFraction = (fraction: number): number | undefined =>
    contextWindow > 0 ? contextWindow * fraction : undefined;
  if (rule === undefined) return fromFraction(fallbackFraction);
  const byTokens = rule.maxTokens;
  const byFraction = rule.fraction === undefined ? undefined : fromFraction(rule.fraction);
  if (byTokens === undefined && rule.fraction === undefined) return fromFraction(fallbackFraction);
  if (byTokens === undefined) return byFraction;
  if (byFraction === undefined) return byTokens;
  // "or" fires at whichever cut comes first, so it is the lower of the two.
  return rule.combine === "and" ? Math.max(byTokens, byFraction) : Math.min(byTokens, byFraction);
}

/** Read and validate `compaction.json`; `invalid` flags a present-but-broken file. */
export function readCompactionRules(agentDir: string): {
  file: CompactionRulesFile;
  invalid: boolean;
} {
  let raw: string;
  try {
    raw = readFileSync(join(agentDir, RULES_FILE), "utf-8");
  } catch {
    return { file: EMPTY_RULES, invalid: false };
  }
  try {
    const validated = validateRulesFile(JSON.parse(raw));
    if (validated !== undefined) return { file: validated, invalid: false };
  } catch {
    // present but unparseable - fall through to the safe default
  }
  return { file: EMPTY_RULES, invalid: true };
}

/** The active profile's answer for whether and where to compact. */
export interface CompactionCut {
  /** False when the active profile turns automatic compaction off. */
  readonly enabled: boolean;
  /** Whether automatic compaction may first switch to a larger authenticated model. */
  readonly promote: boolean;
  /** Fresh tool and plan context retained during automatic compaction. */
  readonly protectedRecentTokens?: number;
  /** Cut for a model and window, or undefined to leave it to the host reserve rule. */
  cutTokens(contextWindow: number, modelId: string): number | undefined;
}

/**
 * Resolve the cut point for the active profile. Reads two files at most and is
 * called once per compaction check, so it stays cheap enough not to cache.
 */
export function readCompactionCut(
  cwd: string,
  agentDir: string,
  projectTrusted: boolean,
): CompactionCut {
  const profile = readProfileBlock({ cwd, agentDir, projectTrusted }, "compaction");
  const autoCompact = profile?.["autoCompact"];
  const promote = profile?.["promote"];
  const protectedRecentTokens = profile?.["protectedRecentTokens"];
  const threshold = profile?.["threshold"];
  const fallback =
    typeof threshold === "number" && Number.isFinite(threshold) && threshold > 0 && threshold <= 1
      ? threshold
      : DEFAULT_CUT_FRACTION;
  const { rules } = readCompactionRules(agentDir).file;
  return {
    enabled: autoCompact !== false,
    promote: promote !== false,
    ...(typeof protectedRecentTokens === "number" &&
    Number.isFinite(protectedRecentTokens) &&
    protectedRecentTokens > 0
      ? { protectedRecentTokens: Math.floor(protectedRecentTokens) }
      : {}),
    cutTokens(contextWindow: number, modelId: string): number | undefined {
      return ruleCutTokens(contextWindow, resolveCompactionRule(rules, modelId), fallback);
    },
  };
}
