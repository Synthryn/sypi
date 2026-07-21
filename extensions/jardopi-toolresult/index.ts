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
 * Cache-safety: the condense pass is pure/deterministic, so the same result
 * always rewrites to the same text — it never invalidates prompt caching.
 * Fail-closed: if a lossy result cannot be stashed, the original is passed
 * through untouched rather than shortened irreversibly.
 *
 * New condensers plug into `DEFAULT_TRANSFORMS`, never this hook: the file-skeleton
 * + read-cache transforms and the MCP / mysql / swagger / web condensers
 * are all just registry entries dispatched by the one seam below.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { condense } from "./registry.ts";
import { retrieveOriginal, stashOriginal, stubPointer } from "./unfold.ts";

/** The `unfold` tool params — one op today, extensible. */
const UNFOLD_PARAMS = Type.Object({
  op: Type.Literal("retrieve", {
    description: "Fetch the full, un-condensed original of a shortened tool result.",
  }),
  id: Type.String({
    description: 'The stub id from a "[jardopi: …]" condensation marker.',
  }),
});

export default function (pi: ExtensionAPI): void {
  // Reversal surface for every lossy condensation (L2: the one tool).
  pi.registerTool({
    name: "unfold",
    label: "Unfold",
    description:
      "Restore the full original of a tool result that jardopi condensed. Pass the id " +
      'shown in the "[jardopi: …]" marker to get the complete, un-shortened output back.',
    parameters: UNFOLD_PARAMS,
    async execute(_id, params, _signal, _onUpdate, _ctx) {
      const original = retrieveOriginal(params.id);
      if (original === undefined) {
        return {
          content: [{ type: "text", text: `no stashed original found for id "${params.id}"` }],
          details: undefined,
          isError: true,
        };
      }
      return { content: [{ type: "text", text: original }], details: undefined };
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
      finalText = `${finalText}\n${stubPointer(stubId, outcome.notes.join("; "))}`;
    }

    const images = event.content.filter((item) => item.type !== "text");
    return { content: [{ type: "text" as const, text: finalText }, ...images] };
  });
}
