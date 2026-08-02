import { DOCUMENTATION_URL, EXAMPLES_URL } from "../config.ts";
import { type EffectiveProfileOptions, resolveEffectiveProfile } from "./profile.ts";
import { sessionStyleBlocks, type SessionStyleRules } from "./session-style.ts";

const STANDING_RULES = [
	"Intent: state assumptions when uncertain; surface tradeoffs instead of silently picking.",
	"Explore: locate before editing; prefer project search/edit tools over ad-hoc shell; read the slice the task needs, not whole files.",
	"Batch: independent reads and searches go in one call; dependent calls wait on input.",
	"Verify: define done as a check you can run; loop until it passes; report failures verbatim.",
	"Policy: never write agent state into the user's repo; confirm irreversible or outward-facing actions.",
];

const GUIDELINE_RULES = [
	"surveying multiple dirs/repos: one batched command per sweep, never serial per-dir ls/cat",
	"after an edit, trust the edit receipt: re-read only what the receipt says changed",
	"cosmetic-only issues (blank lines, spacing): fix once or leave, never loop",
];

const PRESETS: ReadonlyArray<{ readonly match: RegExp; readonly rule: string }> = [
	{
		match: /opus|sonnet|claude/i,
		rule: "Take more autonomy: plan briefly, then execute end-to-end before checking in.",
	},
	{ match: /deepseek/i, rule: "Be terser still; prefer code over prose; minimal narration." },
	{ match: /kimi|moonshot/i, rule: "Work in structured steps; verify each before moving on." },
	{ match: /gpt|codex|o[0-9]/i, rule: "Use edit patch mode for coordinated changes; keep diffs tight." },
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

export interface SessionDocsPaths {
	readonly readme: string;
	readonly docs: string;
	readonly examples: string;
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Readonly<Record<string, unknown>>)
		: undefined;
}

function enabledUnlessFalse(value: unknown): boolean {
	return value !== false;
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
		return [current, ...missingStyleBlocks(current, switches)].filter((part) => part !== "").join("\n\n");
	}
	const docs = switches.docs ? sessionDocsBlock(docsPaths ?? bundledSessionDocsPaths()) : "";
	return [current, rulesBlock(modelId, switches), ...sessionStyleBlocks(switches), docs]
		.filter((part) => part !== "")
		.join("\n\n");
}
