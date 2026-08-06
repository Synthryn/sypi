import { genericToolCard, toolCardRenderers } from "@synthryn/sypi-coding-agent/extension-api";
import { Type } from "typebox";

const COMPACT_TOOL_PARAMS = Type.Object({
  op: Type.Union([Type.Literal("now"), Type.Literal("request_condensation")], {
    description: "whether to compact immediately or request condensation at this boundary",
  }),
  instructions: Type.Optional(
    Type.String({ description: "optional guidance for the compaction summary" }),
  ),
});

export function summarizeFromHere(ctx, customInstructions) {
  ctx.compact(customInstructions === undefined ? {} : { customInstructions });
}

export default function compactionExtension(api) {
  api.registerTool({
    ...toolCardRenderers("compact", genericToolCard()),
    name: "compact",
    label: "Compact",
    description:
      "Summarize the conversation so far at a natural task boundary to free context. " +
      "The host keeps automatic compaction and recovery policy.",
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
