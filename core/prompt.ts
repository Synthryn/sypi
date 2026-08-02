/**
 * sypi-core/prompt — what this project appends to the host's system prompt: one
 * standing rule block, the model-family rule, the profile's style rules, and
 * the opt-in pointer to the documentation this project bundles.
 * The host compiles under a root that cannot reach this tree, so a hook carries
 * the result across; the content and its order live here.
 */
import {
  bundledSessionDocsPaths,
  composeSessionPrompt,
  DEFAULT_SESSION_PROMPT_SWITCHES,
  SESSION_PROMPT_PREFIX_TOKEN_BUDGET,
  sessionDocsBlock,
  sessionPromptPreset,
  type SessionDocsPaths,
  type SessionPromptSwitches,
} from "@synthryn/sypi-coding-agent";
import { minimalSolutionEnabled, type Profile, terseOutputEnabled } from "./profile.ts";

/** The extra rule for a model family, or undefined when none matches. */
export function presetFor(modelId: string): string | undefined {
  return sessionPromptPreset(modelId);
}

/** Prompt blocks a profile switches; each defaults on except `docs`. */
export type PromptSwitches = SessionPromptSwitches;

export const DEFAULT_SWITCHES: PromptSwitches = DEFAULT_SESSION_PROMPT_SWITCHES;

/**
 * Worst-case sealed-prefix allocation for every block this module owns, with
 * the opt-in documentation block enabled. Host prompt, tools, and project
 * instructions are measured separately by the prefix budget.
 */
export const PROMPT_PREFIX_TOKEN_BUDGET = SESSION_PROMPT_PREFIX_TOKEN_BUDGET;

/** Which prompt blocks a profile leaves on; every block is on unless set false. */
export function promptSwitchesFor(profile: Profile | undefined): PromptSwitches {
  return {
    terseOutput: terseOutputEnabled(profile),
    minimalSolution: minimalSolutionEnabled(profile),
    guidelines: profile?.promptGuidelines !== false,
    docs: profile?.promptDocs === true,
  };
}

/** Absolute paths to the documentation this project bundles. */
export type DocsPaths = SessionDocsPaths;

/** Where the bundled docs sit for the running install — a checkout and an installed package differ. */
export function bundledDocsPaths(): DocsPaths {
  return bundledSessionDocsPaths();
}

/**
 * The documentation pointer, off unless a profile asks for it: it earns its
 * place only in a session about extensions, themes, skills or the TUI, and it
 * would otherwise ride along on every request of every other session. The
 * topic-by-topic file index the block used to carry is not restated — the
 * directory listing is authoritative and never goes stale.
 */
export function docsBlock(paths: DocsPaths): string {
  return sessionDocsBlock(paths);
}

/** The host's prompt with this project's blocks appended, in prompt order. */
export function composeSystemPrompt(
  current: string,
  modelId: string,
  switches: PromptSwitches = DEFAULT_SWITCHES,
  docsPaths?: DocsPaths,
): string {
  return composeSessionPrompt(current, modelId, switches, docsPaths);
}
