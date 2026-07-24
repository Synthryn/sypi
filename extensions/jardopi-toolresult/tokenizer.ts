/**
 * A zero-dep heuristic token estimator, sizing every tool_result so the
 * condensers know when to fire. A real BPE tokenizer is exact but a runtime
 * dependency extensions must avoid; this deterministic ~chars/4 approximation
 * only needs to be a stable, monotonic proxy for context cost.
 */

/** Tokens above which a single tool_result is treated as oversized. */
export const OVERSIZED_TOKENS = 1500;

/** Char budget for the char-based middle-out fallback (~OVERSIZED_TOKENS × 4). */
export const OVERSIZED_CHARS = OVERSIZED_TOKENS * 4;

export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / 4);
}

export interface SizeInfo {
  readonly chars: number;
  readonly tokens: number;
  readonly overBudget: boolean;
}

export function sizeText(text: string, budget: number = OVERSIZED_TOKENS): SizeInfo {
  const tokens = estimateTokens(text);
  return { chars: text.length, tokens, overBudget: tokens > budget };
}
