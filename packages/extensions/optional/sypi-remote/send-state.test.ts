import { describe, expect, it } from "vitest";
import {
  consumeFailedSendDraft,
  failureForMessage,
  matchesPersistedStreamMessage,
  overlayEventMessages,
  reconcileSendStates,
  terminalFailureEventKey,
} from "./web/send-state.js";

function send(
  key: string,
  content: string,
  sequence: number,
  baselineIds = new Set<string>(),
  attachments: readonly { name: string; mediaType: string; data: string }[] = [],
) {
  return {
    localMessageKey: key,
    content,
    attachments,
    baselineIds,
    sequence,
    status: "sent",
    errorMessage: undefined as string | undefined,
  };
}

function message(
  messageKey: string,
  role: "user" | "assistant",
  text: string,
  errorMessage?: string,
) {
  return { messageKey, role, text, errorMessage, stopReason: errorMessage ? "error" : undefined };
}

describe("remote send state", () => {
  it("gives a 401 terminal turn an actionable provider recovery", () => {
    expect(failureForMessage({ errorMessage: "provider.response_failed (401)" })).toMatchObject({
      action: "Check the configured provider in SyPi, then retry this turn.",
    });
  });

  it("does not let an assistant reply that predates a send settle it", () => {
    const state = new Map([["send-1", send("send-1", "hii", 1, new Set(["assistant-old"]))]]);
    reconcileSendStates(state, [message("assistant-old", "assistant", "Earlier reply")]);
    expect(state.get("send-1")?.status).toBe("sent");
  });

  it("assigns concurrent matching sends to distinct user and assistant messages", () => {
    const state = new Map([
      ["send-1", send("send-1", "hii", 1)],
      ["send-2", send("send-2", "hii", 2)],
    ]);
    reconcileSendStates(state, [
      message("user-1", "user", "hii"),
      message("user-2", "user", "hii"),
      message("assistant-1", "assistant", "first reply"),
      message("assistant-2", "assistant", "second reply"),
    ]);
    expect(state.get("send-1")).toMatchObject({
      remoteMessageKey: "user-1",
      assistantMessageKey: "assistant-1",
      status: "completed",
    });
    expect(state.get("send-2")).toMatchObject({
      remoteMessageKey: "user-2",
      assistantMessageKey: "assistant-2",
      status: "completed",
    });
  });

  it("keeps an empty 401 terminal assistant message visible as a failed turn", () => {
    const state = new Map([["send-1", send("send-1", "hii", 1)]]);
    reconcileSendStates(state, [
      message("user-1", "user", "hii"),
      message("assistant-401", "assistant", "", "provider.response_failed (401)"),
    ]);
    expect(state.get("send-1")).toMatchObject({
      assistantMessageKey: "assistant-401",
      status: "failed",
      errorMessage: "provider.response_failed (401)",
    });
  });

  it("does not settle a send from a transient assistant update", () => {
    const state = new Map([["send-1", send("send-1", "hii", 1)]]);
    reconcileSendStates(state, [
      message("user-1", "user", "hii"),
      { ...message("stream-1", "assistant", "Thinking"), transient: true },
    ]);
    expect(state.get("send-1")).toMatchObject({
      remoteMessageKey: "user-1",
      status: "running",
    });
    reconcileSendStates(state, [
      message("user-1", "user", "hii"),
      message("assistant-1", "assistant", "Done"),
    ]);
    expect(state.get("send-1")).toMatchObject({
      assistantMessageKey: "assistant-1",
      status: "completed",
    });
  });

  it("marks only the earliest unmatched concurrent send as running from a transient update", () => {
    const state = new Map([
      ["send-1", send("send-1", "first", 1)],
      ["send-2", send("send-2", "second", 2)],
    ]);
    reconcileSendStates(state, [
      { ...message("stream-1", "assistant", "Thinking"), transient: true },
    ]);
    expect(state.get("send-1")?.status).toBe("running");
    expect(state.get("send-2")?.status).toBe("sent");
  });

  it("retains an SSE-only terminal failure after a snapshot omits it", () => {
    const snapshot = [message("user-1", "user", "hii")];
    const events = new Map([
      [
        "message.ended-42",
        message("message.ended-42", "assistant", "", "provider.response_failed (401)"),
      ],
    ]);
    const merged = overlayEventMessages(snapshot, events, (messageKey, event) => ({
      ...event,
      messageKey,
    }));
    expect(merged).toHaveLength(2);
    expect(merged[1]).toMatchObject({
      messageKey: "message.ended-42",
      errorMessage: "provider.response_failed (401)",
      text: "",
    });
  });

  it("does not duplicate a persisted failure once the snapshot catches up", () => {
    const snapshot = [
      message("user-1", "user", "hii"),
      message("assistant-401", "assistant", "", "provider.response_failed (401)"),
    ];
    const events = new Map([
      ["stream-7", message("stream-7", "assistant", "", "provider.response_failed (401)")],
    ]);
    const merged = overlayEventMessages(snapshot, events, (messageKey, event) => ({
      ...event,
      messageKey,
    }));
    expect(merged).toHaveLength(2);
    expect(merged.filter((entry) => entry.errorMessage)).toHaveLength(1);
  });

  it("keeps one failure row when a 202 send ends with a normalized 401 snapshot", () => {
    const state = new Map([
      [
        "send-1",
        send("send-1", "hii", 1, new Set(), [
          { name: "photo.png", mediaType: "image/png", data: "cGhvdG8=" },
        ]),
      ],
    ]);
    const event = message("event-401", "assistant", "", "provider.response_failed (401)");
    reconcileSendStates(state, [message("user-1", "user", "hii"), event]);
    expect(state.get("send-1")).toMatchObject({
      status: "failed",
      assistantMessageKey: "event-401",
    });
    const failedSend = state.get("send-1");
    if (failedSend === undefined) throw new Error("failed send state was lost");
    expect(consumeFailedSendDraft(failedSend)).toEqual({
      content: "hii",
      attachments: [{ name: "photo.png", mediaType: "image/png", data: "cGhvdG8=" }],
    });

    const snapshot = [
      message("user-1", "user", "hii"),
      message(
        "assistant-401",
        "assistant",
        "",
        "authentication required; re-authenticate the configured provider",
      ),
    ];
    const merged = overlayEventMessages(
      snapshot,
      new Map([["event-401", event]]),
      (key, value) => ({
        ...value,
        messageKey: key,
      }),
    );
    expect(merged.filter((entry) => entry.role === "assistant")).toHaveLength(1);
    expect(consumeFailedSendDraft(failedSend)).toBeUndefined();
  });

  it("collapses a duplicate terminal event without collapsing concurrent failures", () => {
    const state = new Map([
      ["send-1", send("send-1", "first", 1)],
      ["send-2", send("send-2", "second", 2)],
    ]);
    const first = message("event-1", "assistant", "", "provider.response_failed (401)");
    const second = message(
      "event-2",
      "assistant",
      "",
      "authentication required; re-authenticate the configured provider",
    );
    reconcileSendStates(state, [first]);
    expect(state.get("send-1")).toMatchObject({ status: "failed", assistantMessageKey: "event-1" });
    expect(state.get("send-2")?.status).toBe("sent");
    reconcileSendStates(state, [first, second]);
    expect(state.get("send-2")).toMatchObject({ status: "failed", assistantMessageKey: "event-2" });

    const events = new Map([
      ["event-1", first],
      ["event-2", second],
    ]);
    expect(terminalFailureEventKey(events, state, first, "event-3")).toBe("event-2");
    const rows = overlayEventMessages(
      [
        { ...first, messageKey: "persisted-1" },
        { ...second, messageKey: "persisted-2" },
      ],
      events,
      (key, value) => ({ ...value, messageKey: key }),
    );
    expect(rows).toHaveLength(2);
  });

  it("reconciles an id-less terminal stream only with a post-send snapshot entry", () => {
    const streamMessage = {
      role: "assistant",
      content: [{ type: "text", text: "done" }],
      stopReason: "stop",
    };
    const baseline = new Set(["assistant-old"]);
    const oldEntry = { type: "message", id: "assistant-old", message: streamMessage };
    const newEntry = { type: "message", id: "assistant-new", message: streamMessage };

    expect(matchesPersistedStreamMessage(streamMessage, oldEntry, baseline)).toBe(false);
    expect(matchesPersistedStreamMessage(streamMessage, newEntry, baseline)).toBe(true);
  });
});
