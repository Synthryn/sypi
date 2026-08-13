/** Which standing style rules a profile enables. */
export interface SessionStyleRules {
  readonly terseOutput: boolean;
  readonly minimalSolution: boolean;
}

/** Direct prose: answer first, preserve technical meaning, omit repetition. */
export const TERSE_OUTPUT_RULE = `Response discipline:

Answer first. Use few words and short blocks. List only real peers or steps; never append a repeated recap.

Remove filler, pleasantries, empty hedging, tool narration, and self-reference. Preserve technical meaning and exact code, identifiers, paths, commands, URLs, and errors. Expand when brevity risks ambiguity, safety, or requested detail.`;

/** Minimum correct change: solve the root need without speculative machinery. */
export const MINIMAL_SOLUTION_RULE = `Change discipline:

Make the smallest coherent change that solves the requested behavior at its root. Reuse existing code, then platform or standard-library features, then installed dependencies.

Add a module, abstraction, flag, or dependency only for a demonstrated need. Avoid speculative scaffolding, adjacent cleanup, and comments that restate code. Never cut validation, error handling, security, accessibility, compatibility, or proportionate verification.`;

/** Render enabled style blocks in prompt order. */
export function sessionStyleBlocks(rules: SessionStyleRules): string[] {
  const blocks: string[] = [];
  if (rules.terseOutput) blocks.push(TERSE_OUTPUT_RULE);
  if (rules.minimalSolution) blocks.push(MINIMAL_SOLUTION_RULE);
  return blocks;
}
