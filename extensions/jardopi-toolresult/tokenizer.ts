/**
 * jardopi-toolresult/tokenizer — a zero-dep heuristic token estimator (T-213).
 *
 * The token-budget preflight sizes every tool_result so the condensers know
 * when to fire (and so a later /tokens report can attribute savings). A real
 * BPE tokenizer would be exact but is a runtime dependency, which L7 forbids for
 * extensions — so this is a deterministic ~chars/4 approximation. It intentionally
 * over- rather than under-counts nothing in particular; it only needs to be a
 * stable, monotonic proxy for "how much context this result will cost".
 */

/** Tokens above which a single tool_result is treated as oversized. */
export const OVERSIZED_TOKENS = 1500;

/** Char budget for the char-based middle-out fallback (~OVERSIZED_TOKENS × 4). */
export const OVERSIZED_CHARS = OVERSIZED_TOKENS * 4;

/**
 * Estimate the token cost of `text`. Deterministic and dependency-free: English
 * prose and code both average close to four characters per token, so `len / 4`
 * is an honest proxy without pulling in a BPE table. Empty text is zero tokens.
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / 4);
}

/** Size + over-budget verdict for a tool_result. */
export interface SizeInfo {
  readonly chars: number;
  readonly tokens: number;
  readonly overBudget: boolean;
}

/** Preflight: size `text` and flag it when it exceeds `budget` tokens. */
export function sizeText(text: string, budget: number = OVERSIZED_TOKENS): SizeInfo {
  const tokens = estimateTokens(text);
  return { chars: text.length, tokens, overBudget: tokens > budget };
}
