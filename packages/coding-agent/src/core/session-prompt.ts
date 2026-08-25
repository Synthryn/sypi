import { DOCUMENTATION_URL, EXAMPLES_URL } from "../config.ts";
import { type EffectiveProfileOptions, resolveEffectiveProfile } from "./profile.ts";
import { sessionStyleBlocks, type SessionStyleRules } from "./session-style.ts";
import { type PromptGuidelineEntry } from "./system-prompt.ts";

const STANDING_RULES = [
  "State uncertainty and tradeoffs.",
  "Locate before editing; use project tools and read only the needed slice.",
  "Batch independent work; sequence dependencies.",
  "Verify with a relevant check; report failures verbatim.",
  "Keep agent state out of user repos; confirm irreversible or external actions.",
];

const GUIDELINE_RULES = [
  "Survey multiple directories or repos in one batched sweep.",
  "Trust edit receipts; do not loop on cosmetic-only changes.",
];

const PRESETS: ReadonlyArray<{ readonly match: RegExp; readonly rule: string }> = [
  {
    match: /opus|sonnet|claude/i,
    rule: "Plan briefly, then execute end-to-end.",
  },
  {
    match: /deepseek/i,
    rule: "Prefer code over prose; keep narration minimal. End with a minimal summary; do not recap what was done.",
  },
  { match: /kimi|moonshot/i, rule: "Use structured steps and verify each." },
  { match: /gpt|codex|o[0-9]/i, rule: "Use coordinated patch edits; keep diffs tight." },
];

export interface SessionPromptSwitches extends SessionStyleRules {
  readonly guidelines: boolean;
  readonly docs: boolean;
}

export const DEFAULT_SESSION_PROMPT_SWITCHES: SessionPromptSwitches = {
  guidelines: true,
  terseOutput: true,
  minimalSolution: true,
  docs: false,
};

/** Worst-case sealed-prefix allocation for package-owned prompt policy. */
export const SESSION_PROMPT_PREFIX_TOKEN_BUDGET = 900;

export interface SessionDocsPaths {
  readonly readme: string;
  readonly docs: string;
  readonly examples: string;
}

export interface ProfilePromptOverrides {
  readonly custom?: string;
  readonly append?: string;
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function enabledUnlessFalse(value: unknown): boolean {
  return value !== false;
}

function nonBlankText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/** Resolve prompt settings through the same trust-gated profile used by the session. */
export function readSessionPromptSwitches(options: EffectiveProfileOptions): SessionPromptSwitches {
  const profile = resolveEffectiveProfile(options).body;
  const style = objectValue(profile["style"]);
  return {
    guidelines: enabledUnlessFalse(profile["promptGuidelines"]),
    docs: profile["promptDocs"] === true,
    terseOutput: enabledUnlessFalse(style?.["terseOutput"]),
    minimalSolution: enabledUnlessFalse(style?.["minimalSolution"]),
  };
}

/**
 * Profile-owned prompt guideline entries for the base prompt's Guidelines
 * section. Undefined when the field is absent (the built-in defaults apply);
 * present even when empty (an empty list disables every guideline).
 */
export function readProfilePromptGuidelines(
  options: EffectiveProfileOptions,
): readonly PromptGuidelineEntry[] | undefined {
  const raw = resolveEffectiveProfile(options).body["promptGuidelines"];
  if (!Array.isArray(raw)) return undefined;
  const entries: PromptGuidelineEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Readonly<Record<string, unknown>>;
    const text = typeof record["text"] === "string" ? record["text"] : "";
    if (text.trim().length === 0) continue;
    entries.push({
      text,
      ...(typeof record["enabled"] === "boolean" ? { enabled: record["enabled"] } : {}),
    });
  }
  return entries;
}

/** Read optional profile-owned base and append prompt instructions. */
export function readProfilePromptOverrides(
  options: EffectiveProfileOptions,
): ProfilePromptOverrides {
  const prompt = objectValue(resolveEffectiveProfile(options).body["prompt"]);
  const custom = nonBlankText(prompt?.["custom"]);
  const append = nonBlankText(prompt?.["append"]);
  return {
    ...(custom === undefined ? {} : { custom }),
    ...(append === undefined ? {} : { append }),
  };
}

export function sessionPromptPreset(modelId: string): string | undefined {
  return PRESETS.find((entry) => entry.match.test(modelId))?.rule;
}

export function bundledSessionDocsPaths(): SessionDocsPaths {
  return { readme: DOCUMENTATION_URL, docs: DOCUMENTATION_URL, examples: EXAMPLES_URL };
}

export function sessionDocsBlock(paths: SessionDocsPaths): string {
  return [
    "sypi documentation (read only when the user asks about sypi itself, its SDK, extensions, themes, skills, or TUI):",
    `- Docs: ${paths.docs}`,
    `- Examples: ${paths.examples} (extensions, custom tools, SDK)`,
    `- Overview: ${paths.readme}`,
    "- Use an available web or repository tool for an exact page; never resolve these paths under the working directory",
  ].join("\n");
}

function rulesBlock(modelId: string, switches: SessionPromptSwitches): string {
  const rules = [...STANDING_RULES];
  if (switches.guidelines) rules.push(...GUIDELINE_RULES);
  const preset = sessionPromptPreset(modelId);
  if (preset !== undefined) rules.push(preset);
  return `sypi:\n${rules.map((rule) => `- ${rule}`).join("\n")}`;
}

function containsRulesBlock(prompt: string): boolean {
  return prompt.includes(`sypi:\n- ${STANDING_RULES[0]}`);
}

function missingStyleBlocks(current: string, switches: SessionPromptSwitches): string[] {
  return sessionStyleBlocks(switches).filter((block) => !current.includes(block));
}

/** Add the package-owned session policy once, before optional prompt hooks run. */
export function composeSessionPrompt(
  current: string,
  modelId: string,
  switches: SessionPromptSwitches = DEFAULT_SESSION_PROMPT_SWITCHES,
  docsPaths?: SessionDocsPaths,
): string {
  if (containsRulesBlock(current)) {
    return [current, ...missingStyleBlocks(current, switches)]
      .filter((part) => part !== "")
      .join("\n\n");
  }
  const docs = switches.docs ? sessionDocsBlock(docsPaths ?? bundledSessionDocsPaths()) : "";
  return [current, rulesBlock(modelId, switches), docs, ...sessionStyleBlocks(switches)]
    .filter((part) => part !== "")
    .join("\n\n");
}
