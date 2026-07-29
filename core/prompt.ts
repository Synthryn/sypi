/**
 * sypi-core/prompt — what this project appends to the host's system prompt: one
 * standing rule block, the model-family rule, the profile's style rules, and
 * the opt-in pointer to the documentation this project bundles.
 * The host compiles under a root that cannot reach this tree, so a hook carries
 * the result across; the content and its order live here.
 */
import { getDocsPath, getExamplesPath, getReadmePath } from "@synthryn/sypi-coding-agent";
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

/** Prompt blocks a profile switches; each defaults on except `docs`. */
export interface PromptSwitches extends StyleRules {
  guidelines: boolean;
  docs: boolean;
}

export const DEFAULT_SWITCHES: PromptSwitches = {
  guidelines: true,
  terseOutput: true,
  minimalSolution: true,
  docs: false,
};

/** Which prompt blocks a profile leaves on; every block is on unless set false. */
export function promptSwitchesFor(profile: Profile | undefined): PromptSwitches {
  return {
    ...styleRulesFor(profile),
    guidelines: profile?.promptGuidelines !== false,
    docs: profile?.promptDocs === true,
  };
}

/** Absolute paths to the documentation this project bundles. */
export interface DocsPaths {
  readme: string;
  docs: string;
  examples: string;
}

/** Where the bundled docs sit for the running install — a checkout and an installed package differ. */
export function bundledDocsPaths(): DocsPaths {
  return { readme: getReadmePath(), docs: getDocsPath(), examples: getExamplesPath() };
}

/**
 * The documentation pointer, off unless a profile asks for it: it earns its
 * place only in a session about extensions, themes, skills or the TUI, and it
 * would otherwise ride along on every request of every other session. The
 * topic-by-topic file index the block used to carry is not restated — the
 * directory listing is authoritative and never goes stale.
 */
export function docsBlock(paths: DocsPaths): string {
  return [
    "sypi documentation (read only when the user asks about sypi itself, its SDK, extensions, themes, skills, or TUI):",
    `- Docs: ${paths.docs} — one file per topic; list the directory rather than guessing a filename`,
    `- Examples: ${paths.examples} (extensions, custom tools, SDK)`,
    `- Overview: ${paths.readme}`,
    "- Resolve docs/... and examples/... under those paths, never the working directory; read a doc whole and follow its cross-references",
  ].join("\n");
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
  docsPaths?: DocsPaths,
): string {
  // Resolved only when the switch is on, so a session that never asks about
  // this project's own docs neither pays for the block nor touches the disk.
  const docs = switches.docs ? docsBlock(docsPaths ?? bundledDocsPaths()) : "";
  return [current, sypiRules(modelId, switches), ...styleBlocks(switches), docs]
    .filter((part) => part !== "")
    .join("\n\n");
}
