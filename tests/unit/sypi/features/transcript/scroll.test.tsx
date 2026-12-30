import { afterEach, describe, expect, it } from "vitest";
import { SCROLL_ACTIONS } from "../../../../../apps/sypi/src/actions/preset-meta.ts";
import { mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

let seq = 0;
const say = (i: number) =>
  [
    { sessionId: "s1", seq: ++seq, type: "message.started", messageId: `m${i}`, role: "user" },
    {
      sessionId: "s1",
      seq: ++seq,
      type: "block.delta",
      messageId: `m${i}`,
      blockId: `b${i}`,
      text: `note ${i}`,
    },
  ] as const;

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const t = await mountFeature(transcriptFeature, ["transcript"], { settings });
  t.client.switchSession("s1");
  for (let i = 0; i < 60; i++) t.emit(...say(i));
  await t.settle();
  mounted = t;
  return t;
}

/** How many rows the conversation moved down the screen (the top rows are compared: the live pill sits low). */
function shift(before: string[], after: string[]): number {
  const kept = Math.floor(before.length / 4);
  for (let n = 0; n < before.length - kept; n++) {
    if (before.slice(0, kept).join("\n") === after.slice(n, n + kept).join("\n")) return n;
  }
  return Number.NaN;
}

async function scrolled(t: Awaited<ReturnType<typeof mount>>, id: string): Promise<number> {
  const before = t.view.frame().split("\n");
  await t.actions.run(id);
  await t.settle();
  await t.settle();
  return shift(before, t.view.frame().split("\n"));
}

describe("transcript scroll actions", () => {
  it("scroll up by the configured rows, and a setting change moves the step", async () => {
    const t = await mount();
    expect(await scrolled(t, SCROLL_ACTIONS.lineUp)).toBe(1);
    expect(t.view.frame()).toContain("Jump to live");
    await t.actions.run(SCROLL_ACTIONS.lineDown);
    const other = await mount({ keys: { scrollLines: 4 } });
    expect(await scrolled(other, SCROLL_ACTIONS.lineUp)).toBe(4);
  });

  it("a half page moves about half the viewport and a page more, both by percent settings", async () => {
    const t = await mount({ keys: { halfPagePercent: 25, pagePercent: 50 } });
    // The harness is 24 rows and the feed fills them.
    const rows = 24;
    const half = await scrolled(t, SCROLL_ACTIONS.halfPageUp);
    const page = await scrolled(t, SCROLL_ACTIONS.pageUp);
    expect(half).toBe(Math.round(rows * 0.25));
    // Once scrolled, the jump button's row is off the feed.
    expect(page).toBe(Math.floor((rows - 1) * 0.5));
  });

  it("scrolling down returns, and top reaches the first message", async () => {
    const t = await mount();
    await t.actions.run(SCROLL_ACTIONS.pageUp);
    await t.actions.run(SCROLL_ACTIONS.pageDown);
    await t.settle();
    expect(t.view.frame()).toContain("note 59");
    await t.actions.run(SCROLL_ACTIONS.top);
    await t.settle();
    expect(t.view.frame()).toContain("note 0");
    expect(t.view.frame()).not.toContain("note 59");
  });
});
