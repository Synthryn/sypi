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
import { mcpTrim, mysqlCondense, swaggerCondense, webCondense } from "./condensers.ts";
import { emptySentinel, oversizedDump, searchCondense } from "./hygiene.ts";
import { readCache } from "./readcache.ts";
import { fileSkeleton } from "./skeleton.ts";
import { estimateTokens } from "./tokenizer.ts";
import { hasUnfoldMarker } from "./unfold.ts";

/** What a transform sees: the result's tool, error flag, current text + size. */
export interface TransformState {
  readonly toolName: string;
  readonly isError: boolean;
  readonly text: string;
  /** Heuristic token size of `text` (preflight), recomputed per transform. */
  readonly tokens: number;
  /**
   * The originating tool call's input (e.g. `read`'s `{ path }`). Carried so a
   * transform can key on it — file-skeleton and read-cache (T-214) need the path.
   * Frozen at pass start; a transform must not mutate it.
   */
  readonly input: Readonly<Record<string, unknown>>;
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
  /** The originating tool call's input; defaults to `{}` when a caller omits it. */
  readonly input?: Readonly<Record<string, unknown>>;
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
 * line-counting sees clean text; the empty-output sentinel next.
 *
 * The read-specific pair runs before the generic fallbacks: `readCache` collapses
 * an unchanged re-read to a tiny stub (so a repeat `read` never re-skeletonizes),
 * then `fileSkeleton` outlines a large first read. The tool-specific condensers
 * (grep, then MCP / mysql / swagger / web) each fire on their own tool and shape,
 * so `oversizedDump` — the blunt head+tail catch-all — only sees what nothing
 * more precise claimed.
 */
export const DEFAULT_TRANSFORMS: readonly Transform[] = [
  ansiStrip,
  emptySentinel,
  readCache,
  fileSkeleton,
  searchCondense,
  mcpTrim,
  mysqlCondense,
  swaggerCondense,
  webCondense,
  oversizedDump,
];

/**
 * Run `transforms` over `input`, threading the text. No disk, no clock; the only
 * state is read-cache's in-memory per-session path→hash ledger (arrival-ordered,
 * each result condensed exactly once), so the rewrite stays prompt-cache-safe.
 */
export function condense(
  input: CondenseInput,
  transforms: readonly Transform[] = DEFAULT_TRANSFORMS,
): CondenseOutcome {
  // A result already bearing an unfold marker was condensed on a prior pass;
  // re-condensing would stash a duplicate original and overwrite the marker's id
  // (T-216). Leave a marked block exactly as-is — the pass is idempotent.
  if (hasUnfoldMarker(input.text)) {
    return { text: input.text, changed: false, lossy: false, notes: [] };
  }
  let text = input.text;
  let lossy = false;
  const notes: string[] = [];
  const toolInput = input.input ?? {};
  for (const transform of transforms) {
    const state: TransformState = {
      toolName: input.toolName,
      isError: input.isError,
      text,
      tokens: estimateTokens(text),
      input: toolInput,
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
