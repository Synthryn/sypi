/**
 * The condenser registry: one `tool_result` hook, N transforms. Each declares
 * a `match` predicate and a pure `run` that rewrites the result text.
 * `condense` threads the text through them in order and reports whether
 * anything changed and whether any step was lossy. No I/O here: the hook owns
 * spilling the original and appending the truncation note.
 */
import { ansiStrip } from "./ansi.ts";
import { DEFAULT_TOOLRESULT_CONFIG, type ToolresultConfig } from "./config.ts";
import { mcpTrim, mysqlCondense, swaggerCondense, webCondense } from "./condensers.ts";
import { emptySentinel, oversizedDump, searchCondense } from "./hygiene.ts";
import { readCache } from "./readcache.ts";
import { hasTruncationNote } from "./spill.ts";
import { estimateTokens } from "./tokenizer.ts";

export interface TransformState {
  readonly toolName: string;
  readonly isError: boolean;
  readonly text: string;
  /** Heuristic token size of `text` (preflight), recomputed per transform. */
  readonly tokens: number;
  /**
   * The originating tool call's input (e.g. `read`'s `{ path }`). Carried so a
   * transform can key on it: read-cache needs the path. Frozen at pass start;
   * a transform must not mutate it.
   */
  readonly input: Readonly<Record<string, unknown>>;
  /** The profile-resolved thresholds; transforms read these, never constants. */
  readonly limits: ToolresultConfig;
}

export interface TransformResult {
  readonly text: string;
  /** True when detail was discarded; the hook then appends a truncation note. */
  readonly lossy?: boolean;
  /** Short human note surfaced in the truncation note (e.g. "820 lines elided"). */
  readonly note?: string;
}

export interface Transform {
  readonly name: string;
  readonly match: (state: TransformState) => boolean;
  readonly run: (state: TransformState) => TransformResult | undefined;
}

export interface CondenseInput {
  readonly toolName: string;
  readonly isError: boolean;
  readonly text: string;
  /** The originating tool call's input; defaults to `{}` when a caller omits it. */
  readonly input?: Readonly<Record<string, unknown>>;
  /** Profile-resolved thresholds; defaults to the code defaults when omitted. */
  readonly limits?: ToolresultConfig;
}

export interface CondenseOutcome {
  readonly text: string;
  readonly changed: boolean;
  /** True if any applied transform was lossy; the hook then notes the truncation. */
  readonly lossy: boolean;
  /** Notes from the lossy transforms, in application order. */
  readonly notes: readonly string[];
}

/**
 * The default transform order. ANSI/noise scrub runs first so downstream
 * line-counting sees clean text, then the empty-output sentinel, then
 * `readCache` (collapses an unchanged re-read to a stub). The tool-specific
 * condensers each fire on their own tool and shape, so `oversizedDump` (the
 * blunt head+tail catch-all) only sees what nothing more precise claimed.
 */
export const DEFAULT_TRANSFORMS: readonly Transform[] = [
  ansiStrip,
  emptySentinel,
  readCache,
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
  // A result already bearing a truncation note was condensed on a prior pass;
  // re-condensing would truncate a truncation and restate stats against the
  // wrong original. Leave a noted block exactly as-is: the pass is idempotent.
  if (hasTruncationNote(input.text)) {
    return { text: input.text, changed: false, lossy: false, notes: [] };
  }
  let text = input.text;
  let lossy = false;
  const notes: string[] = [];
  const toolInput = input.input ?? {};
  const limits = input.limits ?? DEFAULT_TOOLRESULT_CONFIG;
  for (const transform of transforms) {
    const state: TransformState = {
      toolName: input.toolName,
      isError: input.isError,
      text,
      tokens: estimateTokens(text),
      input: toolInput,
      limits,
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
