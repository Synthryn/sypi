import { afterEach, describe, expect, it } from "vitest";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { mountFeature } from "../testing.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

/** The Minimal transcript (with its tool lines) as the app runs it: an inline footer under the terminal's scrollback. */
async function open() {
  const m = await mountFeature(transcriptFeature, ["transcript"], {
    settings: { ui: { mode: "minimal" } },
    inline: true,
    columns: 60,
    rows: 30,
  });
  mounted = m;
  const { slots, client, app, config, actions } = m;
  toolCards.install({ slots, client, app, config, actions });
  m.client.switchSession("s1");
  await m.settle();
  return m;
}

let seq = 0;
const message = (id: string, role: "user" | "assistant", text: string) =>
  [
    { sessionId: "s1", seq: ++seq, type: "message.started", messageId: id, role },
    { sessionId: "s1", seq: ++seq, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
  ] as const;
const run = (runId: string, status?: "done") =>
  status === undefined
    ? ({ sessionId: "s1", seq: ++seq, type: "run.started", runId } as const)
    : ({ sessionId: "s1", seq: ++seq, type: "run.finished", runId, status } as const);

const written = (m: Awaited<ReturnType<typeof open>>) => m.view.scrollback().join("\n");

/** A full-screen page (sessions, settings) takes the transcript's place, then closes. */
async function coverWithPage(m: Awaited<ReturnType<typeof open>>) {
  const page = m.slots.register({
    slot: "transcript",
    owner: "page",
    op: { kind: "replace" },
    priority: 1000,
    render: () => <span>PAGE</span>,
  });
  await m.settle();
  expect(m.view.frame()).toContain("PAGE");
  if (page.ok) page.registration.dispose();
  await m.settle();
  await m.settle();
}

describe("inline minimal transcript", () => {
  it("writes finished turns above the footer once and keeps the running reply live", async () => {
    const m = await open();
    m.emit(run("r1"), ...message("u1", "user", "first question"));
    m.emit(...message("a1", "assistant", "streaming answer"));
    await m.settle();
    await m.settle();
    // The request is final, the reply is still in motion.
    expect(written(m)).toContain("first question");
    expect(written(m)).not.toContain("streaming answer");
    expect(m.view.frame()).toContain("streaming answer");

    m.emit(run("r1", "done"));
    await m.settle();
    await m.settle();
    expect(written(m)).toContain("streaming answer");
    expect(m.view.frame()).not.toContain("streaming answer");
    // Written once: a later turn does not repaint the earlier ones.
    m.emit(...message("u2", "user", "second question"));
    await m.settle();
    await m.settle();
    expect(written(m).split("first question")).toHaveLength(2);
    expect(written(m)).toContain("second question");
  });

  it("does not write the turns again after a page covered the transcript", async () => {
    const m = await open();
    m.emit(run("r1"), ...message("u1", "user", "first question"));
    m.emit(...message("a1", "assistant", "the answer"), run("r1", "done"));
    await m.settle();
    await m.settle();
    expect(written(m).split("the answer")).toHaveLength(2);
    await coverWithPage(m);
    expect(written(m).split("first question")).toHaveLength(2);
    expect(written(m).split("the answer")).toHaveLength(2);
  });

  it("writes a session again when the user comes back to it from another", async () => {
    const m = await open();
    m.emit(run("r1"), ...message("u1", "user", "first question"), run("r1", "done"));
    await m.settle();
    await m.settle();
    await coverWithPage(m);
    m.client.switchSession("s2");
    await m.settle();
    await m.settle();
    m.client.switchSession("s1");
    await m.settle();
    await m.settle();
    expect(m.view.frame()).not.toContain("first question");
    expect(written(m)).toContain("first question");
  });

  it("writes a refused call that is read back after its turn was written, once", async () => {
    const m = await open();
    m.emit(run("r1"), ...message("u1", "user", "please run echo"));
    m.emit(...message("a1", "assistant", "Echo finished."), run("r1", "done"));
    await m.settle();
    await m.settle();
    expect(written(m)).toContain("Echo finished.");
    // The refusal's row reaches the client after the reply, ahead of it in the turn.
    m.emit(
      {
        sessionId: "s1",
        seq: ++seq,
        type: "message.started",
        messageId: "t1",
        role: "assistant",
        before: "a1",
      },
      {
        sessionId: "s1",
        seq: ++seq,
        type: "toolcall.started",
        messageId: "t1",
        toolCallId: "t1",
        name: "command",
        input: "",
        refused: true,
      },
      {
        sessionId: "s1",
        seq: ++seq,
        type: "toolcall.output",
        toolCallId: "t1",
        text: "You denied this request, so it did not run.",
      },
      { sessionId: "s1", seq: ++seq, type: "toolcall.finished", toolCallId: "t1", ok: false },
    );
    await m.settle();
    await m.settle();
    expect(written(m)).toContain("You denied this request");
    // A round's saved text read back late was already streamed in the reply; writing again must
    // not repeat the refusal.
    const [started, delta] = message("seg1", "assistant", "Echo finished.");
    m.emit({ ...started, before: "a1" }, delta);
    await m.settle();
    await m.settle();
    expect(written(m).split("You denied this request")).toHaveLength(2);
    expect(written(m).split("Echo finished.")).toHaveLength(2);
    expect(written(m).split("please run echo")).toHaveLength(2);
    expect(m.view.frame()).not.toContain("You denied this request");
  });

  it("shrinks the footer to its live content once the turn is written out", async () => {
    const m = await open();
    m.emit(run("r1"), ...message("u1", "user", "question"));
    m.emit(
      ...message("a1", "assistant", Array.from({ length: 8 }, (_, i) => `line ${i}`).join("\n\n")),
    );
    await m.settle();
    await m.settle();
    const live = m.view.footerRows();
    m.emit(run("r1", "done"));
    await m.settle();
    await m.settle();
    expect(live).toBeGreaterThanOrEqual(15);
    expect(m.view.footerRows()).toBeLessThan(live);
    expect(m.view.footerRows()).toBeLessThan(30);
  });

  it("keeps the newest turn live while it shows a picture, then writes it as text", async () => {
    const m = await open();
    m.emit(run("r1"), ...message("u1", "user", "show the picture"));
    m.emit(
      ...message("a1", "assistant", "Here it is."),
      {
        sessionId: "s1",
        seq: ++seq,
        type: "toolcall.started",
        messageId: "a1",
        toolCallId: "c1",
        name: "read",
        input: JSON.stringify({ path: "shot.png" }),
      },
      { sessionId: "s1", seq: ++seq, type: "toolcall.finished", toolCallId: "c1", ok: true },
      run("r1", "done"),
    );
    await m.settle();
    await m.settle();
    // Scrollback rows are text; a picture only draws in the footer.
    expect(written(m)).not.toContain("Here it is.");
    expect(m.view.frame()).toContain("Here it is.");
    m.emit(...message("u2", "user", "thanks"));
    await m.settle();
    await m.settle();
    expect(written(m)).toContain("Here it is.");
  });

  it("keeps a picture turn live with the reply that follows its tool call", async () => {
    const m = await open();
    m.emit(run("r1"), ...message("u1", "user", "show the picture"));
    m.emit(
      ...message("a1", "assistant", "Calling read."),
      {
        sessionId: "s1",
        seq: ++seq,
        type: "toolcall.started",
        messageId: "a1",
        toolCallId: "c1",
        name: "read",
        input: JSON.stringify({ path: "shot.png" }),
      },
      { sessionId: "s1", seq: ++seq, type: "toolcall.finished", toolCallId: "c1", ok: true },
      ...message("a2", "assistant", "The picture is a window."),
      run("r1", "done"),
    );
    await m.settle();
    await m.settle();
    expect(written(m)).not.toContain("Calling read.");
    expect(m.view.frame()).toContain("Calling read.");
    expect(m.view.frame()).toContain("The picture is a window.");
    m.emit(...message("u2", "user", "thanks"));
    await m.settle();
    await m.settle();
    expect(written(m)).toContain("The picture is a window.");
  });
});
