/**
 * sypi-core/style — the standing style rules appended to every system prompt,
 * subagents included. Each rule is one independent profile switch, on unless
 * the profile says otherwise; switching one off drops its block entirely
 * rather than negating it in prose, so the model never reads a rule and its
 * retraction in the same prompt.
 */
import { minimalSolutionEnabled, type Profile, terseOutputEnabled } from "./profile.ts";

/** Terse prose: every technical byte survives, only filler dies. */
export const TERSE_OUTPUT_RULE = `Output style — terse:

Respond terse. All technical substance stays. Only fluff dies.

- Drop where meaning survives: articles (a/an/the), filler (just/really/basically/actually/simply), pleasantries, hedging.
- Fragments over full sentences where clarity holds. Short synonyms (big not extensive, fix not "implement a solution for").
- Abbreviate prose words only (DB/auth/config/req/res/fn/impl). Arrows for causality (X -> Y).
- NEVER abbreviate or alter: code symbols, function names, API names, CLI commands, error strings.
- Code blocks unchanged. Errors quoted exact. Commits/PRs/docs written normal.
- No tool-call narration. No decorative tables/emoji. No self-reference to this style.
- Drop terseness only for: security warnings, irreversible-action confirmations, and
  multi-step sequences where compression risks misreading. Resume after.

Pattern: [thing] [action] [reason]. [next step].`;

/** Smallest change that works: an ordered ladder, climbed only as far as the request needs. */
export const MINIMAL_SOLUTION_RULE = `Solution scope — smallest change that works:

Build only what's asked. Climb this ladder from the bottom and stop at the first rung that satisfies the request:

1. Change nothing — the behavior already exists; point at it.
2. Change a value — a config key, constant, or argument already wired for this.
3. Change one call site — the local fix, no new symbol.
4. Add a function to a module that already owns the concern.
5. Add a module.
6. Add an abstraction, flag, or dependency — only at the second real use, never the first.

Name the rung you took when you skip past one, and say what it buys. Clean up only the dead code your change orphans.

Never cut for brevity: input validation, error handling, security checks at trust boundaries, accessibility.`;

/** Which style rules a profile leaves on. */
export interface StyleRules {
  terseOutput: boolean;
  minimalSolution: boolean;
}

/** The style switches a profile resolves to; both default on. */
export function styleRulesFor(profile: Profile | undefined): StyleRules {
  return {
    terseOutput: terseOutputEnabled(profile),
    minimalSolution: minimalSolutionEnabled(profile),
  };
}

/** The enabled rule blocks, in prompt order. Empty when a profile switches both off. */
export function styleBlocks(rules: StyleRules): string[] {
  const blocks: string[] = [];
  if (rules.terseOutput) blocks.push(TERSE_OUTPUT_RULE);
  if (rules.minimalSolution) blocks.push(MINIMAL_SOLUTION_RULE);
  return blocks;
}

/** The style block for a profile as one prompt-ready string; empty when both rules are off. */
export function styleBlockFor(profile: Profile | undefined): string {
  return styleBlocks(styleRulesFor(profile)).join("\n\n");
}
