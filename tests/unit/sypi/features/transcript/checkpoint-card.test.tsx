import { afterEach, describe, expect, it } from "vitest";
import { createTranscriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { mountFeature } from "../testing.tsx";

const S = "s1";
let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

async function run(calls: readonly { id: string; name: string; input: string; ok: boolean }[]) {
  mounted = await mountFeature(createTranscriptFeature(), ["transcript"], {
    columns: 100,
    rows: 30,
  });
  mounted.client.switchSession(S);
  let seq = 0;
  mounted.emit(
    { sessionId: S, seq: ++seq, type: "session.opened", title: "t" },
    { sessionId: S, seq: ++seq, type: "message.started", messageId: "u1", role: "user" },
    { sessionId: S, seq: ++seq, type: "block.delta", messageId: "u1", blockId: "ub1", text: "go" },
    { sessionId: S, seq: ++seq, type: "message.started", messageId: "a1", role: "assistant" },
    ...calls.flatMap((c) => [
      {
        sessionId: S,
        seq: ++seq,
        type: "toolcall.started" as const,
        messageId: "a1",
        toolCallId: c.id,
        name: c.name,
        input: c.input,
      },
      { sessionId: S, seq: ++seq, type: "toolcall.finished" as const, toolCallId: c.id, ok: c.ok },
    ]),
  );
  await mounted.settle();
  return mounted.view.frame();
}

describe("the checkpoint card", () => {
  it("names the turn and the distinct files its finished edits changed", async () => {
    const frame = await run([
      { id: "e1", name: "edit", input: '{"path":"a.ts"}', ok: true },
      { id: "e2", name: "edit", input: '{"path":"a.ts"}', ok: true },
      { id: "w1", name: "write", input: '{"path":"b.ts"}', ok: true },
      { id: "r1", name: "read", input: '{"path":"c.ts"}', ok: true },
    ]);
    expect(frame).toContain("Checkpoint");
    expect(frame).toContain("turn 1 \u00b7 2 files");
    expect(frame).toContain("saved");
  });

  it("is not drawn for a reply whose edit failed or that only read", async () => {
    const frame = await run([
      { id: "e1", name: "edit", input: '{"path":"a.ts"}', ok: false },
      { id: "r1", name: "read", input: '{"path":"c.ts"}', ok: true },
    ]);
    expect(frame).not.toContain("Checkpoint");
  });

  it("draws one card per turn, after the last reply with an edit, counting the whole turn", async () => {
    await run([{ id: "e1", name: "edit", input: '{"path":"a.ts"}', ok: true }]);
    const m = mounted;
    if (m === undefined) throw new Error("not mounted");
    m.emit(
      { sessionId: S, seq: 100, type: "message.started", messageId: "a2", role: "assistant" },
      {
        sessionId: S,
        seq: 101,
        type: "toolcall.started",
        messageId: "a2",
        toolCallId: "e2",
        name: "edit",
        input: '{"path":"b.ts"}',
      },
      { sessionId: S, seq: 102, type: "toolcall.finished", toolCallId: "e2", ok: true },
    );
    await m.settle();
    const frame = m.view.frame();
    expect(frame.match(/Checkpoint/g)).toHaveLength(1);
    expect(frame).toContain("turn 1 \u00b7 2 files");
  });
});
