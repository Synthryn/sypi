/**
 * jardopi-toolresult: the tool_result rewrite seam. One hook runs a registry of
 * deterministic condensers over every result's text, and registers ZERO tools —
 * a tool schema costs tokens on every request, so recovery is a file path, not a
 * tool call. Anything lossy is hard truncation plus an actionable note: what was
 * dropped, how much survived, and where the rest is (a genuinely oversized
 * original spills to a file under jardopi state, never the user repo — L3).
 *
 * The condense pass is pure/deterministic, so a result always rewrites to the
 * same text and never invalidates prompt caching. New condensers plug into
 * `DEFAULT_TRANSFORMS`, not this hook.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { boundToolResult } from "../../core/bounder.ts";
import { condense } from "./registry.ts";
import { truncationNote } from "./spill.ts";

/**
 * Hard byte ceilings: a deterministic safety net under the token-based
 * condensers. The text ceiling sits well above any condensed preview, so it
 * only ever fires as a last resort; the details ceiling drops an over-budget
 * structured field the text condensers never touch.
 */
const HARD_RESULT_BYTES = 131_072;
const HARD_DETAILS_BYTES = 16_384;

export default function (pi: ExtensionAPI): void {
  pi.on("tool_result", (event) => {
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

    const finalText = outcome.lossy
      ? `${outcome.text}\n${truncationNote(originalText, outcome.text, outcome.notes)}`
      : outcome.text;

    const images = event.content.filter((item) => item.type !== "text");
    const bounded = boundToolResult(
      { content: [{ type: "text" as const, text: finalText }, ...images], details: event.details },
      { maxBytes: HARD_RESULT_BYTES, maxDetailsBytes: HARD_DETAILS_BYTES },
    );
    if (bounded.detailsDropped) return { content: bounded.content, details: bounded.details };
    return { content: bounded.content };
  });
}
