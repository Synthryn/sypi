import { afterEach, describe, expect, it } from "vitest";
import type { HistoryControl, HistoryPage } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { mountFeature } from "../testing.tsx";
import { JUMP_ACTION } from "../../../../../apps/sypi/src/features/transcript/transcript.tsx";
import {
  OLDER_ACTION,
  REVEAL_ACTION,
  createTranscriptFeature,
} from "../../../../../apps/sypi/src/features/transcript/index.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const PAGE = 8;

/** A saved conversation of `total` messages, served newest page first like the runtime does. */
class StoredHistory implements HistoryControl {
  readonly calls: (string | undefined)[] = [];
  owned: string | undefined = "owner-1";
  failing = false;
  hold: Promise<void> | undefined;
  readonly total: number;
  constructor(total: number) {
    this.total = total;
  }
  owner = (): string | undefined => this.owned;
  async page(cursor: string | undefined, limit: number): Promise<HistoryPage> {
    this.calls.push(cursor);
    await this.hold;
    if (this.failing) throw new Error("not retained");
    const index = cursor === undefined ? 0 : Number(cursor.slice(1));
    const newest = this.total - index * limit;
    const oldest = Math.max(0, newest - limit);
    const entries = Array.from({ length: newest - oldest }, (_, at) => ({
      id: `saved-${oldest + at}`,
      role: "assistant" as const,
      text: `saved message ${oldest + at}`,
    }));
    return {
      cursor: cursor ?? "p0",
      next: oldest === 0 ? null : `p${index + 1}`,
      entries,
    };
  }
}

let seq = 0;
const live = (id: string, text: string): UiEvent[] => [
  { sessionId: "s1", seq: ++seq, type: "message.started", messageId: id, role: "assistant" },
  { sessionId: "s1", seq: ++seq, type: "block.delta", messageId: id, blockId: `${id}-b`, text },
];

async function mount(
  history: StoredHistory,
  liveCount: number,
  settings: Record<string, Record<string, unknown>> = {},
) {
  // These paging tests read lists of same-role messages one item each; grouping has its own tests.
  const own = {
    ...settings,
    // Spacing 2 keeps the old two-row gap (the action bar row now counts toward the setting), so each page spans as many rows as these paging cases were written for.
    transcript: { groupReplies: false, spacing: 2 },
    progress: { smoothJump: false },
  };
  const t = await mountFeature(
    createTranscriptFeature({ runtime: () => ({ history }) }),
    ["transcript"],
    {
      settings: own,
    },
  );
  mounted = t;
  t.client.switchSession("s1");
  const events: UiEvent[] = [];
  for (let i = 0; i < liveCount; i++) events.push(...live(`live-${i}`, `live message ${i}`));
  t.client.push(...events);
  t.client.flush();
  await t.settle();
  const ids = (): readonly string[] => t.client.get().entities.sessions["s1"]?.messageIds ?? [];
  const saved = (): string[] => ids().filter((id) => id.startsWith("saved-"));
  const toTop = async (): Promise<void> => {
    await t.actions.run(REVEAL_ACTION, ids()[0]);
    await t.settle();
    await t.settle();
  };
  return { ...t, ids, saved, toTop };
}

describe("older history", () => {
  it("loads older pages on scroll-to-top in a 10,000-entry stored session without losing the anchor", async () => {
    const history = new StoredHistory(10_000);
    const t = await mount(history, 60);
    expect(history.calls).toEqual([]);
    await t.toTop();
    expect(history.calls).toEqual([undefined]);
    expect(t.saved()).toHaveLength(PAGE);
    expect(t.saved()[0]).toBe("saved-9992");
    // The reader still sees the message they were reading, not the new page above it.
    expect(t.view.frame()).toContain("live message 0");
    expect(t.view.frame()).not.toContain("saved message 9999");
    // Reading upward reaches the page, and the next one loads at its top.
    await t.actions.run(REVEAL_ACTION, "saved-9992");
    await t.settle();
    await t.settle();
    expect(history.calls).toEqual([undefined, "p1"]);
    expect(t.view.frame()).toContain("saved message 9992");
  });

  it("asks only when the reader leaves the live end", async () => {
    const history = new StoredHistory(100);
    const t = await mount(history, 60);
    await t.settle();
    expect(history.calls).toEqual([]);
    await t.actions.run(OLDER_ACTION);
    await t.settle();
    expect(history.calls).toEqual([undefined]);
    expect(t.saved()).toHaveLength(PAGE);
  });

  it("keeps at most the configured pages of text and fetches the dropped ones again by cursor", async () => {
    const history = new StoredHistory(100);
    const t = await mount(history, 30, { history: { maxPages: 2 } });
    for (let page = 0; page < 3; page++) {
      await t.actions.run(OLDER_ACTION);
      await t.settle();
    }
    expect(history.calls).toEqual([undefined, "p1", "p2"]);
    expect(t.saved()).toHaveLength(2 * PAGE);
    expect(t.saved()[0]).toBe("saved-76");
    expect(t.ids()).toContain("history:gap");
    expect(Object.values(t.client.get().entities.blocks).map((block) => block.text)).toContain(
      "Earlier messages are not loaded; scroll down to load them",
    );
    // The gap sits between the loaded pages and the live messages; reading down to it loads the newest page again by its cursor.
    await t.actions.run(REVEAL_ACTION, "history:gap");
    await t.settle();
    await t.settle();
    expect(history.calls.slice(3)).toEqual(["p0"]);
    expect(t.saved()[0]).toBe("saved-84");
    expect(t.saved().at(-1)).toBe("saved-99");
  });

  it("says where saved history begins and does not ask again", async () => {
    const history = new StoredHistory(10);
    const t = await mount(history, 3);
    await t.actions.run(OLDER_ACTION);
    await t.actions.run(OLDER_ACTION);
    await t.settle();
    expect(t.saved()).toHaveLength(10);
    expect(history.calls).toEqual([undefined, "p1"]);
    await t.actions.run(OLDER_ACTION);
    await t.settle();
    expect(history.calls).toHaveLength(2);
    expect(t.ids()[0]).toBe("history:note");
    const text = Object.values(t.client.get().entities.blocks).map((block) => block.text);
    expect(text).toContain("Beginning of saved history");
  });

  it("keeps the live messages usable when history is unavailable, saying so in the configured words", async () => {
    const history = new StoredHistory(100);
    history.failing = true;
    const t = await mount(history, 3, { history: { unavailable: "NO HISTORY" } });
    await t.actions.run(OLDER_ACTION);
    await t.settle();
    expect(t.saved()).toHaveLength(0);
    expect(t.view.frame()).toContain("NO HISTORY");
    expect(t.view.frame()).toContain("live message 2");
  });

  it("drops a page that arrives after the profile changed", async () => {
    const history = new StoredHistory(100);
    const t = await mount(history, 3);
    let release!: () => void;
    history.hold = new Promise((resolve) => {
      release = resolve;
    });
    const pending = t.actions.run(OLDER_ACTION);
    history.owned = "owner-2";
    release();
    await pending;
    await t.settle();
    expect(t.saved()).toHaveLength(0);
  });

  it("drops a page that arrives after the reader went back to the live end", async () => {
    const history = new StoredHistory(100);
    const t = await mount(history, 60);
    let release!: () => void;
    history.hold = new Promise((resolve) => {
      release = resolve;
    });
    await t.toTop();
    expect(history.calls).toEqual([undefined]);
    await t.actions.run(JUMP_ACTION);
    await t.settle();
    release();
    await t.settle();
    expect(t.saved()).toHaveLength(0);
  });

  it("drops a page that arrives after another session was opened", async () => {
    const history = new StoredHistory(100);
    const t = await mount(history, 3);
    let release!: () => void;
    history.hold = new Promise((resolve) => {
      release = resolve;
    });
    const pending = t.actions.run(OLDER_ACTION);
    t.client.switchSession("other");
    release();
    await pending;
    await t.settle();
    expect(t.saved()).toHaveLength(0);
  });

  it("asks for the page size the setting names", async () => {
    const sizes: number[] = [];
    const history = new StoredHistory(100);
    const page = history.page.bind(history);
    history.page = (cursor, limit) => {
      sizes.push(limit);
      return page(cursor, limit);
    };
    const t = await mount(history, 3, { history: { pageSize: 3 } });
    await t.actions.run(OLDER_ACTION);
    await t.settle();
    expect(sizes).toEqual([3]);
    expect(t.saved()).toHaveLength(3);
  });
});
