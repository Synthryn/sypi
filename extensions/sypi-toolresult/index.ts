/**
 * The tool_result rewrite seam. One hook runs a registry of deterministic
 * condensers over every result's text, and registers ZERO tools: recovery is
 * a file path, not a tool call. Anything lossy is hard truncation plus an
 * actionable note. Pure/deterministic, so a result always rewrites to the
 * same text and never invalidates prompt caching. New condensers plug into
 * `DEFAULT_TRANSFORMS`, not this hook.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { boundToolResult } from "../../core/bounder.ts";
import { readToolresultConfig } from "./config.ts";
import { condense } from "./registry.ts";
import { truncationNote } from "./spill.ts";

export default function (pi: ExtensionAPI): void {
  pi.on("tool_result", (event, ctx) => {
    const textParts: string[] = [];
    for (const item of event.content) {
      if (item.type === "text") textParts.push(item.text);
    }
    if (textParts.length === 0) return undefined;

    const limits = readToolresultConfig(ctx.cwd, ctx.isProjectTrusted());
    const originalText = textParts.join("\n");
    const outcome = condense({
      toolName: event.toolName,
      isError: event.isError,
      text: originalText,
      input: event.input,
      limits,
    });
    if (!outcome.changed) return undefined;

    const finalText = outcome.lossy
      ? `${outcome.text}\n${truncationNote(originalText, outcome.text, outcome.notes)}`
      : outcome.text;

    const images = event.content.filter((item) => item.type !== "text");
    // The byte ceilings are a deterministic safety net under the token-based
    // condensers: the text ceiling sits well above any condensed preview, so
    // it only fires as a last resort; the details ceiling drops an over-budget
    // structured field the text condensers never touch.
    const bounded = boundToolResult(
      { content: [{ type: "text" as const, text: finalText }, ...images], details: event.details },
      { maxBytes: limits.hardResultBytes, maxDetailsBytes: limits.hardDetailsBytes },
    );
    if (bounded.detailsDropped) return { content: bounded.content, details: bounded.details };
    return { content: bounded.content };
  });
}
