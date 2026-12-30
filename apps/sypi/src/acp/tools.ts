import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import type { HeadlessEvent } from "../headless/watch.ts";
import type { ClientStore } from "../state/client-store.ts";
import { inputOf, kindOf, placeOf } from "./mapping.ts";

type Started = Extract<HeadlessEvent, { type: "tool_started" }>;
type Finished = Extract<HeadlessEvent, { type: "tool_finished" }>;

export function toolReporter(
  client: ClientStore,
  workspace: string,
  update: (sessionId: string, body: Record<string, unknown>) => void,
) {
  const diffed = new Set<string>(); // calls whose content is a diff
  const described = new Set<string>(); // calls whose arguments were sent

  /** A call's arguments arrive after it starts; the diff is taken before it runs. */
  function describe(id: string, callId: string, withDiff: boolean): void {
    const call = client.get().entities.toolCalls[callId];
    if (call === undefined || call.input === "") return;
    const raw = inputOf(call.input);
    if (isRecord(raw) && Object.keys(raw).length === 0) return;
    const place = placeOf(workspace, call.name, raw);
    const diff = withDiff && !diffed.has(callId) ? place.diff : undefined;
    if (described.has(callId) && diff === undefined) return;
    described.add(callId);
    if (diff !== undefined) diffed.add(callId);
    update(id, {
      sessionUpdate: "tool_call_update",
      toolCallId: callId,
      rawInput: raw,
      locations: place.locations,
      ...(diff === undefined ? {} : { content: [diff] }),
    });
  }

  return {
    diffed,
    describe,
    started(id: string, event: Started): void {
      update(id, {
        sessionUpdate: "tool_call",
        toolCallId: event.id,
        title: event.name,
        kind: kindOf(event.name),
        status: "in_progress",
      });
      describe(id, event.id, true);
    },
    /** Output so far of a running call; the editor replaces the content each time. */
    running(id: string, callId: string): void {
      const call = client.get().entities.toolCalls[callId];
      // The runtime's own line for a call with no output says nothing an editor's status does not.
      if (call === undefined || call.noResult === true || diffed.has(callId)) return;
      const output = call.output;
      update(id, {
        sessionUpdate: "tool_call_update",
        toolCallId: callId,
        content: [{ type: "content", content: { type: "text", text: output } }],
      });
    },
    finished(id: string, event: Finished): void {
      describe(id, event.id, false);
      // "unknown" is only reported once the run has been read back: the call has no result.
      const output =
        client.get().entities.toolCalls[event.id]?.noResult === true ? "" : event.output;
      update(id, {
        sessionUpdate: "tool_call_update",
        toolCallId: event.id,
        status: event.status === "done" ? "completed" : "failed",
        rawOutput: output,
        ...(output === "" || diffed.has(event.id)
          ? {}
          : {
              content: [{ type: "content", content: { type: "text", text: output } }],
            }),
      });
    },
  };
}
