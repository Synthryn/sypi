import { afterEach, describe, expect, it } from "vitest";
import type { HistoryControl, HistoryPage } from "../../runtime/control.ts";
import type { UiEvent } from "../../state/events.ts";
import type { Feature } from "../feature.ts";
import { mountFeature } from "../testing.tsx";
import { createTranscriptFeature } from "../transcript/index.ts";
import { findBarFeature, FIND_OPEN } from "./index.tsx";

const S = "s1";
let seq = 0;
const live = (id: string, text: string): UiEvent[] => [
  { sessionId: S, seq: ++seq, type: "message.started", messageId: id, role: "assistant" },
  { sessionId: S, seq: ++seq, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
];

/** A saved conversation served newest page first, like the runtime does. */
class StoredHistory implements HistoryControl {
  calls = 0;
  readonly total: number;
  constructor(total: number) {
    this.total = total;
  }
  owner = (): string | undefined => "owner-1";
  page(cursor: string | undefined, limit: number): Promise<HistoryPage> {
    this.calls++;
    const index = cursor === undefined ? 0 : Number(cursor.slice(1));
    const newest = this.total - index * limit;
    const oldest = Math.max(0, newest - limit);
    return Promise.resolve({
      cursor: cursor ?? "p0",
      next: oldest === 0 ? null : `p${index + 1}`,
      entries: Array.from({ length: newest - oldest }, (_, at) => ({
        id: `saved-${oldest + at}`,
        role: "assistant" as const,
        text: `saved message ${oldest + at}`,
      })),
    });
  }
}

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

async function mount(history: StoredHistory, liveCount: number, settings = {}) {
  const feature: Feature = {
    id: "transcript-and-find",
    install(context) {
      const undo = [
        createTranscriptFeature({ runtime: () => ({ history }) }).install(context),
        findBarFeature.install(context),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
      };
    },
  };
  const t = await mountFeature(feature, ["transcript"], {
    settings: { transcript: { groupReplies: false }, ...settings },
  });
  mounted = t;
  t.client.switchSession(S);
  t.client.push(
    ...Array.from({ length: liveCount }, (_, i) => live(`live-${i}`, `live ${i}`)).flat(),
  );
  t.client.flush();
  await t.settle();
  return t;
}

describe("find bar and saved history", () => {
  it("Enter loads older pages until it finds a match that is not loaded yet", async () => {
    const history = new StoredHistory(40);
    const t = await mount(history, 12);
    await t.actions.run(FIND_OPEN);
    await t.settle();
    await t.view.user.keyboard("saved message 11");
    await t.settle();
    expect(t.view.frame()).toContain("No results");
    expect(history.calls).toBe(0);
    await t.view.user.keyboard("{Enter}");
    for (let i = 0; i < 5; i++) await t.settle();
    expect(t.view.frame()).toContain("1 of 1");
    expect(t.view.frame()).toContain("saved message 11");
    // Each page holds 8 messages: the match sits in the second page back.
    expect(history.calls).toBeGreaterThanOrEqual(3);
  });

  it("the pages one jump may load are a setting", async () => {
    const history = new StoredHistory(40);
    const t = await mount(history, 12, { find: { olderPages: 1 } });
    await t.actions.run(FIND_OPEN);
    await t.settle();
    await t.view.user.keyboard("saved message 11");
    await t.view.user.keyboard("{Enter}");
    for (let i = 0; i < 5; i++) await t.settle();
    expect(history.calls).toBe(1);
    expect(t.view.frame()).toContain("No results");
  });
});

describe("find bar on a 10,000-message session", () => {
  it("opens, searches while typing, steps and closes within a loose budget", async () => {
    const history = new StoredHistory(0);
    const t = await mount(history, 0);
    t.client.push(
      ...Array.from({ length: 10_000 }, (_, i) =>
        live(`p${i}`, i % 2_500 === 7 ? `special banana ${i}` : `message number ${i}`),
      ).flat(),
    );
    t.client.flush();
    await t.settle();
    await t.actions.run(FIND_OPEN);
    await t.settle();
    const typed: number[] = [];
    for (const letter of "banana") {
      const at = performance.now();
      await t.view.user.keyboard(letter);
      await t.settle();
      typed.push(performance.now() - at);
    }
    expect(t.view.frame()).toContain("4 of 4");
    const step = performance.now();
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    const stepped = performance.now() - step;
    expect(t.view.frame()).toContain("1 of 4");
    expect(t.view.frame()).toContain("special banana 7");
    // Loose bounds: only a search that re-reads every message on every keystroke would exceed them.
    expect(typed.reduce((a, b) => a + b, 0) / typed.length).toBeLessThan(1000);
    expect(stepped).toBeLessThan(2000);
  });
});
