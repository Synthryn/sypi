/**
 * jardopi-toolresult/registry — the condenser registry (T-213).
 *
 * One `tool_result` hook, N transforms. Each transform declares a `match`
 * predicate (usually a tool name and/or a size gate) and a pure `run` that
 * rewrites the result text. `condense` threads the text through the registered
 * transforms in order — each sees the output of the previous — and reports
 * whether anything changed and whether any step was lossy. It performs NO I/O:
 * the hook owns stashing the original + appending the unfold marker, so every
 * transform stays a deterministic, unit-testable string function (L7).
 *
 * This is the seam T-214 (file-skeleton / smart-pruning) and T-215 (MCP /
 * per-tool condensers) plug into: they add transforms to the default list, they
 * do not touch the hook.
 */
import { ansiStrip } from "./ansi.ts";
import { emptySentinel, oversizedDump, searchCondense } from "./hygiene.ts";
import { estimateTokens } from "./tokenizer.ts";

/** What a transform sees: the result's tool, error flag, current text + size. */
export interface TransformState {
  readonly toolName: string;
  readonly isError: boolean;
  readonly text: string;
  /** Heuristic token size of `text` (preflight), recomputed per transform. */
  readonly tokens: number;
}

/** What a transform returns: replacement text, plus whether it dropped detail. */
export interface TransformResult {
  readonly text: string;
  /** True when detail was discarded — the hook then stashes the original. */
  readonly lossy?: boolean;
  /** Short human note surfaced in the unfold marker (e.g. "820 lines elided"). */
  readonly note?: string;
}

/** A registered condenser: gate + pure rewrite. */
export interface Transform {
  readonly name: string;
  readonly match: (state: TransformState) => boolean;
  readonly run: (state: TransformState) => TransformResult | undefined;
}

/** Input to a condense pass — the raw text of a single tool_result. */
export interface CondenseInput {
  readonly toolName: string;
  readonly isError: boolean;
  readonly text: string;
}

/** Outcome of a condense pass. */
export interface CondenseOutcome {
  readonly text: string;
  readonly changed: boolean;
  /** True if any applied transform was lossy — the hook must stash to reverse it. */
  readonly lossy: boolean;
  /** Notes from the lossy transforms, in application order. */
  readonly notes: readonly string[];
}

/**
 * The default transform order. ANSI/noise scrub runs first so downstream
 * line-counting sees clean text; the empty-output sentinel next; the grep/search
 * summarizer before the generic oversized-dump fallback so a search result is
 * condensed by counts rather than blind head+tail.
 */
export const DEFAULT_TRANSFORMS: readonly Transform[] = [
  ansiStrip,
  emptySentinel,
  searchCondense,
  oversizedDump,
];

/**
 * Run `transforms` over `input`, threading the text. Pure: no disk, no clock —
 * the same input always yields the same outcome, which keeps the tool_result
 * rewrite prompt-cache-safe.
 */
export function condense(
  input: CondenseInput,
  transforms: readonly Transform[] = DEFAULT_TRANSFORMS,
): CondenseOutcome {
  let text = input.text;
  let lossy = false;
  const notes: string[] = [];
  for (const transform of transforms) {
    const state: TransformState = {
      toolName: input.toolName,
      isError: input.isError,
      text,
      tokens: estimateTokens(text),
    };
    if (!transform.match(state)) continue;
    const result = transform.run(state);
    if (result === undefined || result.text === text) continue;
    text = result.text;
    if (result.lossy === true) lossy = true;
    if (result.note !== undefined) notes.push(result.note);
  }
  return { text, changed: text !== input.text, lossy, notes };
}
