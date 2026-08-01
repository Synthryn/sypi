/**
 * The context-management pieces the host does not carry: a model-facing
 * self-compaction tool. Package core owns segment recovery, nudge, and pruning
 * policy in every session, with or without this extension.
 *
 * Deciding *when* to compact is the host's; this extension only seeds and
 * diagnoses the per-model rule file the host reads.
 */
import { type ExtensionAPI, type ExtensionContext } from "@synthryn/sypi-coding-agent";
import { Type } from "typebox";
import { genericToolCard, toolCardRenderers } from "../../core/toolcard.ts";

const COMPACT_TOOL_PARAMS = Type.Object({
  op: Type.Union([Type.Literal("now"), Type.Literal("request_condensation")], {
    description:
      '"now": compact immediately. "request_condensation": signal you judge it a ' +
      "good moment to condense — same effect, your call based on the task.",
  }),
  instructions: Type.Optional(
    Type.String({ description: "Optional custom guidance for what the summary must keep." }),
  ),
});

export function summarizeFromHere(
  ctx: Pick<ExtensionContext, "compact">,
  customInstructions?: string,
): void {
  ctx.compact(customInstructions === undefined ? {} : { customInstructions });
}

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    ...toolCardRenderers("compact", genericToolCard()),
    name: "compact",
    label: "Compact",
    description:
      "Summarize the conversation-so-far and free context. Call at a natural stopping " +
      "point (between tasks, after a step) when the context-fill % runs high — you pick " +
      "the boundary, so nothing in-flight is clipped mid-task.",
    parameters: COMPACT_TOOL_PARAMS,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const instructions = params.instructions?.trim();
      summarizeFromHere(ctx, instructions === "" ? undefined : instructions);
      const text =
        params.op === "request_condensation" ? "condensation requested" : "compaction started";
      return { content: [{ type: "text", text }], details: undefined };
    },
  });
}
