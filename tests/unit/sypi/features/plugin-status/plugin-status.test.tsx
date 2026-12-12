import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  commandRecord,
  delivery,
  fakeViews,
  startConversation,
  viewRecord,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { statusLines } from "../../../../../apps/sypi/src/features/plugin-views/status.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import { pluginStatusFeature } from "../../../../../apps/sypi/src/features/plugin-status/index.ts";
import { expandTemplate } from "../../../../../apps/sypi/src/features/plugin-status/template.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const line = (text: string, revision = "1") =>
  delivery({
    deliveryId: `status-${revision}`,
    packageId: "tracker",
    viewId: "linked",
    revision,
    root: { kind: "text", nodeId: "linked", text },
  });

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const fake = fakeViews();
  fake.set({
    records: [
      viewRecord("tracker", "linked", "running-work"),
      viewRecord("tracker", "panel", "session-panel"),
    ],
  });
  const together: Feature = {
    id: "status-and-views",
    install: (context) => {
      const undo = [
        statusline,
        pluginViewsFeature({ views: fake.views }),
        pluginStatusFeature({ views: fake.views }),
      ].map((part) => part.install(context));
      return () => undo.forEach((step) => step());
    },
  };
  const m = await mountFeature(together, ["plugin.views", "statusline"], {
    columns: 100,
    settings: { statusline: { left: "", right: "" }, ...settings },
  });
  unmount = () => m.view.unmount();
  startConversation(m);
  await m.settle();
  return { m, fake };
}

describe("status line segments from packages", () => {
  it("draws the newest text a package published for a status view, and hides it when the text is empty", async () => {
    const { m, fake } = await mount();
    fake.set({ deliveries: [line("WEB-1 · In Progress")] });
    await m.settle();
    expect(m.view.frame()).toContain("WEB-1 · In Progress");
    fake.set({ deliveries: [line("WEB-1 · In Progress"), line("WEB-2 · Todo", "2")] });
    await m.settle();
    expect(m.view.frame()).toContain("WEB-2 · Todo");
    expect(m.view.frame()).not.toContain("WEB-1 · In Progress");
    fake.set({ deliveries: [line("WEB-2 · Todo", "2"), line("", "3")] });
    await m.settle();
    expect(m.view.frame()).not.toContain("WEB-2 · Todo");
  });

  it("pluginStatus off hides what packages publish, and on brings it back", async () => {
    const { m, fake } = await mount();
    fake.set({ deliveries: [line("WEB-1 · In Progress")] });
    await m.settle();
    expect(m.view.frame()).toContain("WEB-1 · In Progress");
    m.config.set(configWith({ statusline: { left: "", right: "", pluginStatus: false } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("WEB-1 · In Progress");
    m.config.set(configWith({ statusline: { left: "", right: "" } }));
    await m.settle();
    expect(m.view.frame()).toContain("WEB-1 · In Progress");
  });

  it("is not also drawn as a panel, while a panel view still is", async () => {
    const { m, fake } = await mount();
    fake.set({
      deliveries: [
        line("WEB-1 · In Progress"),
        delivery({
          deliveryId: "p1",
          packageId: "tracker",
          viewId: "panel",
          root: {
            kind: "group",
            nodeId: "root",
            label: "Tracker",
            children: [{ kind: "text", nodeId: "t", text: "my panel" }],
          },
        }),
      ],
    });
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("my panel");
    // Once, in the status line: a panel would draw it a second time.
    expect(frame.split("WEB-1 · In Progress")).toHaveLength(2);
  });

  it("leaves a view that is not on the status surface alone, and follows the unlisted setting", async () => {
    const { m, fake } = await mount();
    fake.set({ deliveries: [line("WEB-1 · In Progress")] });
    await m.settle();
    m.config.set(configWith({ statusline: { left: "", right: "", unlisted: "hidden" } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("WEB-1 · In Progress");
    m.config.set(
      configWith({ statusline: { left: "tracker.linked", right: "", unlisted: "hidden" } }),
    );
    await m.settle();
    expect(m.view.frame()).toContain("WEB-1 · In Progress");
  });

  it("takes the text and the most severe tone of a badges root, and draws it with tones on or off", async () => {
    const { m, fake } = await mount();
    const badges = delivery({
      deliveryId: "status-b",
      packageId: "tracker",
      viewId: "linked",
      root: {
        kind: "badges",
        nodeId: "linked",
        items: [
          { label: "Budget 80%", tone: "warning" },
          { label: "of $10", tone: "info" },
        ],
      },
    });
    fake.set({ deliveries: [badges] });
    await m.settle();
    expect(statusLines(fake.views)).toEqual([
      { id: "tracker.linked", packageId: "tracker", text: "Budget 80% of $10", tone: "warning" },
    ]);
    expect(m.view.frame()).toContain("Budget 80% of $10");
    m.config.set(configWith({ statusline: { left: "", right: "", tones: false, chips: false } }));
    await m.settle();
    expect(m.view.frame()).toContain("Budget 80% of $10");
  });

  it("expands time tokens and wakes once a minute only while a visible segment has one", async () => {
    // Mount on the real clock: the engine's start-up awaits timers of its own, which a loaded
    // machine can leave pending long enough to hit a frozen fake clock.
    const { m, fake } = await mount();
    // Only the minute wake rides the fake clock. The renderer arms short timers through the same
    // globals, and a settle waiting on one of those would wait on a clock nobody advances.
    const realArm = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const arm = globalThis.setTimeout;
    const clear = globalThis.clearTimeout;
    const wakes: number[] = [];
    const real = new Set<unknown>();
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if ((ms ?? 0) < 1_000) {
        const handle = realArm(fn, ms);
        real.add(handle);
        return handle;
      }
      wakes.push(ms ?? 0);
      return arm(fn, ms);
    }) as never);
    vi.spyOn(globalThis, "clearTimeout").mockImplementation(((
      handle: ReturnType<typeof setTimeout> | undefined,
    ) => (real.delete(handle) ? realClear(handle) : clear(handle))) as never);
    try {
      vi.setSystemTime(new Date(2026, 10, 28, 14, 5, 30));
      fake.set({ deliveries: [line("plain")] });
      await m.settle();
      expect(wakes).toEqual([]);
      fake.set({ deliveries: [line("{time:24} up", "2")] });
      await m.settle();
      expect(m.view.frame()).toContain("14:05 up");
      expect(wakes).toEqual([30_000]);
      await vi.advanceTimersByTimeAsync(29_000);
      await m.settle();
      expect(m.view.frame()).toContain("14:05 up");
      await vi.advanceTimersByTimeAsync(1_000);
      await m.settle();
      expect(m.view.frame()).toContain("14:06 up");
      expect(wakes).toEqual([30_000, 60_000]);
      fake.set({ deliveries: [line("plain", "3")] });
      await m.settle();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(wakes).toEqual([30_000, 60_000]);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});

describe("status segment press command", () => {
  const shown = async (press?: string) => {
    const t = await mount();
    t.fake.set({
      records: [
        viewRecord("tracker", "linked", "running-work", press),
        commandRecord("tracker", "board"),
        commandRecord("other", "board"),
      ],
      deliveries: [line("WEB-1")],
    });
    await t.m.settle();
    return t;
  };

  it("a press runs the package's own command as a user command, and only a press", async () => {
    const { m, fake } = await shown("board");
    expect(fake.runs).toEqual([]);
    await m.view.user.press(m.view.getByRole("button", { name: "WEB-1" }));
    expect(fake.runs).toEqual([{ packageId: "tracker", name: "board", text: undefined }]);
  });

  it("Enter on the focused segment runs it", async () => {
    const { m, fake } = await shown("board");
    await m.view.user.keyboard("{Tab}{Enter}");
    expect(fake.runs).toEqual([{ packageId: "tracker", name: "board", text: undefined }]);
  });

  it("a segment without a press command stays text, as does one naming a command it lacks", async () => {
    for (const press of [undefined, "missing"]) {
      const { m, fake } = await shown(press);
      expect(m.view.queryByRole("button", { name: "WEB-1" })).toBeNull();
      expect(fake.runs).toEqual([]);
      await unmount?.();
    }
  });

  it("a dotted name that would reach another package's command is not drawn as a button", async () => {
    const { m, fake } = await shown("other.board");
    expect(m.view.frame()).toContain("WEB-1");
    expect(m.view.queryByRole("button", { name: "WEB-1" })).toBeNull();
    expect(fake.runs).toEqual([]);
  });
});

describe("expandTemplate", () => {
  const at = new Date(2026, 10, 28, 14, 5, 0).getTime();
  it("expands clock and countdown tokens and flags them as minute-bound", () => {
    expect(expandTemplate("{time:12}", at)).toEqual({ text: "2:05 PM", minute: true });
    expect(expandTemplate(`focus {left:${at + 61_000}}`, at)).toEqual({
      text: "focus 2m",
      minute: true,
    });
    expect(expandTemplate(`focus {left:${at}}`, at).text).toBe("focus done");
    expect(expandTemplate("main {x}", at)).toEqual({ text: "main {x}", minute: false });
  });
});
