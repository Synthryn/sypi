/**
 * jardopi-toolresult — the tool_result rewrite seam.
 *
 * One `tool_result` hook runs a registry of deterministic condensers over every
 * result's text (ANSI/noise scrub → empty-output sentinel → grep summary →
 * oversized head+tail). Anything lossy is stashed to global jardopi state FIRST,
 * and a stub marker tells the model how to get the full original back — so every
 * condensation is reversible. Reversal is the extension's single tool, `unfold`
 * (L2: one tool per extension, behaviours via `op:`); the condensers add ZERO
 * tools to the model's surface (they are hook-dispatched).
 *
 * Retrieval-based overflow (T-323): a genuinely huge original is ALSO indexed into
 * a SQLite FTS5 table (opt-in by size), so `unfold` grows `search`/`get`/`export`
 * ops — the model queries the overflow with snippet-first, neighbor-capped results
 * instead of only seeing the deterministic head+tail, which always remains as the
 * fallback when the index is unavailable.
 *
 * Cache-safety: the condense pass is pure/deterministic, so the same result
 * always rewrites to the same text — it never invalidates prompt caching. Stashing
 * and indexing are content-addressed side effects that never change the visible
 * text. Fail-closed: if a lossy result cannot be stashed, the original is passed
 * through untouched rather than shortened irreversibly.
 *
 * New condensers plug into `DEFAULT_TRANSFORMS`, never this hook: the file-skeleton
 * + read-cache transforms and the MCP / mysql / swagger / web condensers
 * are all just registry entries dispatched by the one seam below.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { boundToolResult } from "../../core/index.ts";
import { INDEX_MIN_CHARS, indexOriginal, searchIndexed } from "./fts.ts";
import { condense } from "./registry.ts";
import {
  exportOriginal,
  type LineSlice,
  retrieveOriginal,
  sliceLines,
  stashOriginal,
  stubPointer,
  stubPointerIndexed,
} from "./unfold.ts";

/**
 * Hard byte ceilings — a deterministic safety net under the token-based
 * condensers (invariant, so const per §6 tier 3). The text ceiling sits well
 * above any condensed preview, so it only ever fires as a last resort; the
 * details ceiling drops an over-budget structured field the text condensers
 * never touch (the TGYD `MAX_DETAILS_BYTES` role).
 */
const HARD_RESULT_BYTES = 131_072;
const HARD_DETAILS_BYTES = 16_384;

/** Search defaults + caps (snippet-first with neighbor caps). */
const SEARCH_DEFAULT_LIMIT = 10;
const SEARCH_MAX_LIMIT = 50;
const SEARCH_DEFAULT_CONTEXT = 2;
const SEARCH_MAX_CONTEXT = 5;

/** The `unfold` tool params — one tool, op-dispatched (L2). */
const RETRIEVE_PARAMS = Type.Object({
  op: Type.Literal("retrieve", {
    description: "Fetch the full, un-condensed original of a shortened tool result.",
  }),
  id: Type.String({ description: 'The stub id from a "[jardopi: …]" condensation marker.' }),
});
const SEARCH_PARAMS = Type.Object({
  op: Type.Literal("search", {
    description:
      "Full-text search the indexed original; returns snippet-first matches with neighbor context.",
  }),
  id: Type.String({ description: "The stub id." }),
  query: Type.String({ description: "Search terms, matched over the indexed lines." }),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: SEARCH_MAX_LIMIT,
      description: "Max matches (default 10).",
    }),
  ),
  context: Type.Optional(
    Type.Integer({
      minimum: 0,
      maximum: SEARCH_MAX_CONTEXT,
      description: "Neighbor lines shown around each match (default 2).",
    }),
  ),
});
const GET_PARAMS = Type.Object({
  op: Type.Literal("get", {
    description: "Fetch a specific line range of the indexed original.",
  }),
  id: Type.String({ description: "The stub id." }),
  from: Type.Integer({ minimum: 1, description: "First line, 1-based." }),
  to: Type.Integer({ minimum: 1, description: "Last line, inclusive." }),
});
const EXPORT_PARAMS = Type.Object({
  op: Type.Literal("export", {
    description: "Write the full original to a file for offline grep; returns the path.",
  }),
  id: Type.String({ description: "The stub id." }),
});
const UNFOLD_PARAMS = Type.Union([RETRIEVE_PARAMS, SEARCH_PARAMS, GET_PARAMS, EXPORT_PARAMS]);

/** A text tool-result payload. */
function textResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], details: undefined, isError };
}

/** Render a slice with 1-based line numbers, flagging the matched line. */
function renderSlice(slice: LineSlice, highlight?: number): string {
  const lines = slice.text.split("\n");
  return lines
    .map((line, i) => {
      const n = slice.from + i;
      return `${n === highlight ? ">" : " "} ${n}: ${line}`;
    })
    .join("\n");
}

function runSearch(id: string, query: string, limit: number, context: number) {
  const hits = searchIndexed(id, query, limit);
  if (hits === undefined) {
    return textResult(
      `no retrieval index for id "${id}" — use unfold(op:"retrieve") or unfold(op:"export") instead`,
      true,
    );
  }
  if (hits.length === 0) return textResult(`no matches for "${query}" in id "${id}"`);
  const blocks = hits.map((hit) => {
    const window = sliceLines(id, hit.lineno - context, hit.lineno + context);
    return window === undefined ? `> ${hit.lineno}: ${hit.line}` : renderSlice(window, hit.lineno);
  });
  const header = `${hits.length} match${hits.length === 1 ? "" : "es"} for "${query}" (±${context} context):`;
  return textResult(`${header}\n\n${blocks.join("\n\n")}`);
}

export default function (pi: ExtensionAPI): void {
  // Reversal + retrieval surface for every lossy condensation (L2: the one tool).
  pi.registerTool({
    name: "unfold",
    label: "Unfold",
    description:
      "Restore or query a tool result that jardopi condensed. Pass the id from the " +
      '"[jardopi: …]" marker. op:"retrieve" returns the whole original; op:"search" ' +
      'full-text-searches an indexed original; op:"get" fetches a line range; op:"export" ' +
      "writes it to a file for offline grep.",
    parameters: UNFOLD_PARAMS,
    async execute(_id, params, _signal, _onUpdate, _ctx) {
      switch (params.op) {
        case "retrieve": {
          const original = retrieveOriginal(params.id);
          if (original === undefined) {
            return textResult(`no stashed original found for id "${params.id}"`, true);
          }
          return textResult(original);
        }
        case "search": {
          const query = params.query.trim();
          if (query === "") return textResult("search query is empty", true);
          const limit = Math.min(params.limit ?? SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT);
          const context = Math.min(params.context ?? SEARCH_DEFAULT_CONTEXT, SEARCH_MAX_CONTEXT);
          return runSearch(params.id, query, limit, context);
        }
        case "get": {
          const slice = sliceLines(params.id, params.from, params.to);
          if (slice === undefined) {
            return textResult(`no stashed original found for id "${params.id}"`, true);
          }
          return textResult(
            `lines ${slice.from}-${slice.to} of ${slice.total} (id "${params.id}"):\n${renderSlice(slice)}`,
          );
        }
        case "export": {
          const path = exportOriginal(params.id);
          if (path === undefined) {
            return textResult(`no stashed original found for id "${params.id}"`, true);
          }
          return textResult(
            `full original written to ${path} — grep it offline, e.g. rg PATTERN ${path}`,
          );
        }
        default:
          return textResult("unknown unfold op", true);
      }
    },
  });

  // The one seam: condense each tool_result, stashing anything lossy first.
  pi.on("tool_result", (event) => {
    // An `unfold` result IS a restored original by definition — condensing it
    // would immediately re-shorten what the model just asked to get back (an
    // oversized original re-collapses to a fresh stub). Exempt it entirely.
    if (event.toolName === "unfold") return undefined;
    const textParts: string[] = [];
    for (const item of event.content) {
      if (item.type === "text") textParts.push(item.text);
    }
    if (textParts.length === 0) return undefined;

    const originalText = textParts.join("\n");
    const outcome = condense({
      toolName: event.toolName,
      isError: event.isError,
      text: originalText,
      input: event.input,
    });
    if (!outcome.changed) return undefined;

    let finalText = outcome.text;
    if (outcome.lossy) {
      let stubId: string;
      try {
        stubId = stashOriginal(originalText).stubId;
      } catch {
        // Fail-closed: can't preserve the original → don't shorten it irreversibly.
        return undefined;
      }
      const note = outcome.notes.join("; ");
      // Retrieval-based overflow is opt-in by size: only genuinely huge originals
      // are indexed. `indexOriginal` returns the line count (or undefined when the
      // index is unavailable → the deterministic truncation stands alone).
      const indexedLines =
        originalText.length >= INDEX_MIN_CHARS ? indexOriginal(stubId, originalText) : undefined;
      finalText =
        indexedLines === undefined
          ? `${finalText}\n${stubPointer(stubId, note)}`
          : `${finalText}\n${stubPointerIndexed(stubId, note, indexedLines)}`;
    }

    // Byte/line safety net + structured-field dropping + image passthrough (T-327).
    const images = event.content.filter((item) => item.type !== "text");
    const bounded = boundToolResult(
      { content: [{ type: "text" as const, text: finalText }, ...images], details: event.details },
      { maxBytes: HARD_RESULT_BYTES, maxDetailsBytes: HARD_DETAILS_BYTES },
    );
    if (bounded.detailsDropped) return { content: bounded.content, details: bounded.details };
    return { content: bounded.content };
  });
}
