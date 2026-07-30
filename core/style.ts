/**
 * sypi-core/style — the standing style rules appended to every system prompt,
 * subagents included. Each rule is one independent profile switch, on unless
 * the profile says otherwise; switching one off drops its block entirely
 * rather than negating it in prose, so the model never reads a rule and its
 * retraction in the same prompt.
 */
import {
  MINIMAL_SOLUTION_RULE,
  sessionStyleBlocks,
  TERSE_OUTPUT_RULE,
  type SessionStyleRules,
} from "../packages/coding-agent/src/core/session-style.ts";
import { minimalSolutionEnabled, type Profile, terseOutputEnabled } from "./profile.ts";

export { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE };

/** Which style rules a profile leaves on. */
export type StyleRules = SessionStyleRules;

/** The style switches a profile resolves to; both default on. */
export function styleRulesFor(profile: Profile | undefined): StyleRules {
  return {
    terseOutput: terseOutputEnabled(profile),
    minimalSolution: minimalSolutionEnabled(profile),
  };
}

/** The enabled rule blocks, in prompt order. Empty when a profile switches both off. */
export function styleBlocks(rules: StyleRules): string[] {
  return sessionStyleBlocks(rules);
}

/** The style block for a profile as one prompt-ready string; empty when both rules are off. */
export function styleBlockFor(profile: Profile | undefined): string {
  return styleBlocks(styleRulesFor(profile)).join("\n\n");
}
