/**
 * sypi-core/prompt — what this project appends to the host's system prompt: one
 * standing rule block, the model-family rule, and the profile's style rules.
 * The host compiles under a root that cannot reach this tree, so a hook carries
 * the result across; the content and its order live here.
 */
import type { Profile } from "./profile.ts";
import { styleBlocks, styleRulesFor, type StyleRules } from "./style.ts";

// No identity line — the host's opening sentence already says what the agent
// is. This text governs ALL agent behavior, so wording stays terse. Solution
// scope is deliberately absent: the style block's ladder states it in full.
const STANDING_RULES = [
  "Intent: state assumptions when uncertain; surface tradeoffs instead of silently picking.",
  "Explore: locate before editing; prefer project search/edit tools over ad-hoc shell; read the slice the task needs, not whole files.",
  "Batch: independent reads and searches go in one call; dependent calls wait on input.",
  "Verify: define done as a check you can run; loop until it passes; report failures verbatim.",
  "Policy: never write agent state into the user's repo; confirm irreversible or outward-facing actions.",
];

// Standing guidance against observed flail patterns, profile-gated by
// `promptGuidelines`, rendered as further bullets of the one block.
const GUIDELINE_RULES = [
  "surveying multiple dirs/repos: one batched command per sweep, never serial per-dir ls/cat",
  "after an edit, trust the edit receipt: re-read only what the receipt says changed",
  "cosmetic-only issues (blank lines, spacing): fix once or leave, never loop",
];

// Model families answer differently, so each gets one extra rule rendered as a
// plain bullet beside the rest, derived from the model id alone.
const PRESETS: Array<{ match: RegExp; rule: string }> = [
  {
    match: /opus|sonnet|claude/i,
    rule: "Take more autonomy: plan briefly, then execute end-to-end before checking in.",
  },
  { match: /deepseek/i, rule: "Be terser still; prefer code over prose; minimal narration." },
  { match: /kimi|moonshot/i, rule: "Work in structured steps; verify each before moving on." },
  { match: /gpt|codex|o[0-9]/i, rule: "Use apply_patch-style edits; keep diffs tight." },
];

/** The extra rule for a model family, or undefined when none matches. */
export function presetFor(modelId: string): string | undefined {
  return PRESETS.find((entry) => entry.match.test(modelId))?.rule;
}

/** Prompt blocks a profile can switch off; each defaults on. */
export interface PromptSwitches extends StyleRules {
  guidelines: boolean;
}

export const DEFAULT_SWITCHES: PromptSwitches = {
  guidelines: true,
  terseOutput: true,
  minimalSolution: true,
};

/** Which prompt blocks a profile leaves on; every block is on unless set false. */
export function promptSwitchesFor(profile: Profile | undefined): PromptSwitches {
  return { ...styleRulesFor(profile), guidelines: profile?.promptGuidelines !== false };
}

function sypiRules(modelId: string, switches: PromptSwitches): string {
  const rules = [...STANDING_RULES];
  if (switches.guidelines) rules.push(...GUIDELINE_RULES);
  const familyRule = presetFor(modelId);
  if (familyRule !== undefined) rules.push(familyRule);
  return `sypi:\n${rules.map((rule) => `- ${rule}`).join("\n")}`;
}

/** The host's prompt with this project's blocks appended, in prompt order. */
export function composeSystemPrompt(
  current: string,
  modelId: string,
  switches: PromptSwitches = DEFAULT_SWITCHES,
): string {
  return [current, sypiRules(modelId, switches), ...styleBlocks(switches)]
    .filter((part) => part !== "")
    .join("\n\n");
}
