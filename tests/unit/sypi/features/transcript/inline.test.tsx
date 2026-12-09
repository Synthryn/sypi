import { afterEach, describe, expect, it } from "vitest";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { mountFeature } from "../testing.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

/** The Minimal transcript as the app runs it: an inline footer under the terminal's scrollback. */
async function open() {
  const m = await mountFeature(transcriptFeature, ["transcript"], {
    settings: { ui: { mode: "minimal" } },
    inline: true,
    columns: 60,
    rows: 30,
  });
  mounted = m;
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
});
