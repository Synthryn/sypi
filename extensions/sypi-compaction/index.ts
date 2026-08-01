/**
 * The context-management pieces the host does not carry: a model-facing
 * self-compaction tool and segment recovery files that keep the raw transcript
 * re-readable after a summary replaces it (`segments.ts`). Package core owns
 * nudge and pruning policy in every session, with or without this extension.
 *
 * Deciding *when* to compact is the host's; this extension only seeds and
 * diagnoses the per-model rule file the host reads.
 */
import { type ExtensionAPI, type ExtensionContext } from "@synthryn/sypi-coding-agent";
import { Type } from "typebox";
import { resolveProfile } from "../../core/profile.ts";
import { genericToolCard, toolCardRenderers } from "../../core/toolcard.ts";
import {
  formatPointers,
  type SegmentMessage,
  sessionIdFromFile,
  writeSegments,
} from "./segments.ts";

/** The session-entry customType of the post-compaction segment pointer block. */
export const SEGMENTS_TYPE = "sypi.compaction.segments";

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
  /** Segment paths written for the compaction currently in flight. */
  let pendingSegments: string[] = [];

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

  // Segments mode persists the transcript the summary is about to replace, for
  // every compaction the host runs — manual, threshold, and overflow alike.
  pi.on("session_before_compact", (event, ctx) => {
    const segmentsEnabled =
      resolveProfile(ctx.cwd, ctx.isProjectTrusted())?.compaction?.segments ?? false;
    if (!segmentsEnabled) return undefined;
    const messages: SegmentMessage[] = event.preparation.messagesToSummarize.map((message) => ({
      role: typeof message.role === "string" ? message.role : "message",
      content: (message as { content?: unknown }).content,
    }));
    const session = sessionIdFromFile(ctx.sessionManager.getSessionFile() ?? "");
    pendingSegments = writeSegments(session, messages).paths;
    return undefined;
  });

  // The pointer block is sent AFTER the summary lands rather than folded into
  // the summarize instructions: a message on the far side of the compaction
  // boundary survives verbatim, where instructions only ask the summarizer to
  // copy paths it has no reason to keep exact.
  pi.on("session_compact", () => {
    if (pendingSegments.length === 0) return;
    pi.sendMessage({
      customType: SEGMENTS_TYPE,
      content: formatPointers(pendingSegments),
      display: false,
      details: undefined,
    });
    pendingSegments = [];
  });
}
