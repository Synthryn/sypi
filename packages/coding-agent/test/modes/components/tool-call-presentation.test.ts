import { describe, expect, it } from "vitest";
import {
  claimToolCallOwner,
  createToolCallPresentation,
  matchesToolCallPresentation,
  structuredToolCall,
  transientAssistantText,
  updateToolCallPresentation,
  type ToolCallPresentation,
} from "../../../src/modes/interactive/components/tool-call-presentation.ts";

interface ResultSnapshot {
  readonly text: string;
}

function createCall(): ToolCallPresentation<ResultSnapshot> {
  return createToolCallPresentation<ResultSnapshot>({
    presentationId: "assistant-7:content-1",
    callId: "draft-call-id",
    toolName: "read",
    ownerId: "assistant-stream-card",
    arguments: { path: "/tmp/par" },
  });
}

describe("tool call presentation", () => {
  it("keeps one stable call from partial arguments through completion", () => {
    const partial = createCall();
    const rebound = updateToolCallPresentation(partial, {
      type: "call-id-changed",
      callId: "final-call-id",
    });
    const running = updateToolCallPresentation(rebound, {
      type: "execution-started",
      arguments: { path: "/tmp/partial.txt" },
    });
    const withPartialResult = updateToolCallPresentation(running, {
      type: "partial-result",
      result: { text: "first chunk" },
    });
    const completed = updateToolCallPresentation(withPartialResult, {
      type: "completed",
      result: { text: "whole file" },
    });

    expect(partial.phase).toBe("partial-arguments");
    expect(running).toMatchObject({ phase: "running", arguments: { path: "/tmp/partial.txt" } });
    expect(withPartialResult).toMatchObject({
      phase: "partial-result",
      result: { text: "first chunk" },
    });
    expect(completed).toMatchObject({ phase: "completed", result: { text: "whole file" } });
    expect(completed.identity).toEqual({
      presentationId: "assistant-7:content-1",
      toolName: "read",
      currentCallId: "final-call-id",
      callIds: ["draft-call-id", "final-call-id"],
    });
    expect(matchesToolCallPresentation(completed, { callId: "draft-call-id" })).toBe(true);
    expect(matchesToolCallPresentation(completed, { callId: "final-call-id" })).toBe(true);

    const staleCumulativeUpdate = updateToolCallPresentation(completed, {
      type: "arguments",
      arguments: { path: "/tmp/par" },
    });
    expect(staleCumulativeUpdate).toBe(completed);
  });

  it("settles a running call as an immutable error", () => {
    const running = updateToolCallPresentation(createCall(), { type: "execution-started" });
    const failed = updateToolCallPresentation(running, {
      type: "error",
      result: { text: "permission denied" },
    });

    expect(failed).toMatchObject({
      phase: "error",
      result: { text: "permission denied" },
    });
    expect(
      updateToolCallPresentation(failed, {
        type: "completed",
        result: { text: "late success" },
      }),
    ).toBe(failed);
  });

  it("keeps the first rendering owner and suppresses duplicate component claims", () => {
    const call = createCall();

    expect(claimToolCallOwner(call, "assistant-stream-card")).toEqual({
      disposition: "owned",
      ownerId: "assistant-stream-card",
      shouldRender: true,
    });
    expect(claimToolCallOwner(call, "tool-execution-start-card")).toEqual({
      disposition: "suppressed",
      ownerId: "assistant-stream-card",
      shouldRender: false,
    });
  });

  it("keeps transient assistant text distinct from a structured stable call", () => {
    const text = transientAssistantText("I will read that file.");
    const tool = structuredToolCall(createCall());

    expect(text).toEqual({
      kind: "transient-assistant-text",
      text: "I will read that file.",
    });
    expect(tool).toMatchObject({
      kind: "structured-tool-call",
      call: { identity: { presentationId: "assistant-7:content-1" } },
    });
  });
});
