import { expect, it } from "vitest";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

const S = "s1";
const both: Feature = {
  id: "transcript-with-cards",
  install(context) {
    const stops = [transcriptFeature.install(context), toolCards.install(context)];
    return () => stops.forEach((stop) => stop());
  },
};

it("draws a finished write to @reply as the agent's mid-task reply, and the turn goes on after it", async () => {
  const m = await mountFeature(both, ["transcript"], { columns: 60, rows: 40 });
  let seq = 0;
  const call = (id: string, ok: boolean, path: string, content: string): UiEvent[] => [
    {
      sessionId: S,
      seq: ++seq,
      type: "toolcall.started",
      messageId: "work",
      toolCallId: id,
      name: "write",
      input: JSON.stringify({ path, content }),
    },
    { sessionId: S, seq: ++seq, type: "toolcall.finished", toolCallId: id, ok },
  ];
  try {
    m.emit(
      { sessionId: S, seq: ++seq, type: "session.opened", title: "Work" },
      { sessionId: S, seq: ++seq, type: "message.started", messageId: "u", role: "user" },
      {
        sessionId: S,
        seq: ++seq,
        type: "block.delta",
        messageId: "u",
        blockId: "u-b",
        text: "tidy the repo",
      },
      { sessionId: S, seq: ++seq, type: "message.started", messageId: "work", role: "assistant" },
      ...call("ok", true, "@reply", "Halfway there: **tests** pass"),
      ...call("refused", false, "@reply", "never shown"),
      ...call("file", true, "notes.txt", "plain file body"),
      { sessionId: S, seq: ++seq, type: "message.started", messageId: "after", role: "assistant" },
      {
        sessionId: S,
        seq: ++seq,
        type: "block.delta",
        messageId: "after",
        blockId: "a-b",
        text: "All finished.",
      },
    );
    m.client.switchSession(S);
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("Update");
    expect(frame).toContain("Halfway there: tests pass");
    expect(frame).toContain("All finished.");
    // Only the one the runtime accepted is a reply; the refused one stays a tool card, as does an ordinary write.
    expect(frame.match(/write @reply/gu)).toHaveLength(1);
    expect(frame).toContain("write notes.txt");
    expect(frame).not.toContain("plain file body");
    expect(frame.match(/Update/gu)).toHaveLength(1);
  } finally {
    await m.view.unmount();
  }
});
