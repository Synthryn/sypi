import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { mountShell } from "../../shell/testing.tsx";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { loadMountain } from "../../../../../apps/sypi/src/features/hero/art/load.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { homeFeature } from "../../../../../apps/sypi/src/features/home/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { heroFeature } from "../../../../../apps/sypi/src/features/hero/index.ts";

/** The dashboard that sits under the composer, over an empty session list. */
const dashboard = (): Feature[] => [
  transcriptFeature,
  homeFeature({
    control: {
      library: { list: () => Promise.resolve([]) },
    } as unknown as RuntimeControl,
    workspace: () =>
      Promise.resolve({
        branch: undefined,
        changed: undefined,
        project: undefined,
      }),
    activityStorage: { read: () => undefined, write: () => undefined },
    ledger: () => undefined,
  }),
];

/** A client frame by hand, as in the stage tests. */
function clock() {
  let at = 0;
  let job: (() => void) | undefined;
  return {
    now: () => at,
    frame: (run: () => void) => {
      job = run;
      return () => {
        if (job === run) job = undefined;
      };
    },
    tick(ms: number) {
      at += ms;
      const run = job;
      job = undefined;
      run?.();
    },
  };
}

/** A composer as wide as the room it is given, its label at the left edge. */
const bar = () => createElement("div", { className: "border w-full" }, "COMPOSER");

type Shell = Awaited<ReturnType<typeof mountShell>>;
const open: Shell[] = [];
afterEach(async () => {
  for (const shell of open.splice(0)) await shell.stop();
});

const FOUR =
  "Explain this codebase | Find and fix a bug | Write tests for a module | Review my recent changes";

async function landing(
  settings: Record<string, Record<string, unknown>> = {},
  size = { columns: 120, rows: 40 },
  alongside: readonly Feature[] = [],
) {
  const time = clock();
  const shell = await mountShell(
    [...alongside, heroFeature({ now: time.now, frame: time.frame })],
    settings,
    size,
  );
  open.push(shell);
  shell.slots.register({
    slot: "composer",
    owner: "test",
    op: { kind: "replace" },
    render: bar,
  });
  shell.client.switchSession("s1");
  // The artwork is read when the landing first draws: let that finish before looking.
  await import("../../../../../apps/sypi/src/features/hero/view.tsx");
  await loadMountain();
  let previous = "";
  for (let steady = 0; steady < 3;) {
    await new Promise((done) => setImmediate(done));
    await shell.settle();
    const frame = shell.view.frame();
    steady = frame === previous ? steady + 1 : 0;
    previous = frame;
  }
  return { shell, time };
}

/** Where the composer's label sits when the composer is docked: after the left sidebar and the border. */
const DOCKED = testConfig().layout.leftSidebarWidth + 1;

const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));
const columnOf = (frame: string, text: string): number =>
  frame
    .split("\n")
    .find((line) => line.includes(text))
    ?.indexOf(text) ?? -1;
/** Braille cells on screen: the artwork. */
const art = (frame: string): number => frame.match(/[\u2801-\u28ff]/gu)?.length ?? 0;
/** The widest stretch of rows the artwork's cells cover. */
const artRows = (frame: string): number =>
  frame.split("\n").filter((line) => /[\u2801-\u28ff]/u.test(line)).length;

describe("the landing in the shell", () => {
  it("draws the artwork above a composer pinned near the bottom", async () => {
    const { shell } = await landing({ hero: { belowShare: 5 } });
    // The artwork arrives through a lazy chunk and an async load: wait for it rather than for a quiet frame.
    await vi.waitFor(async () => {
      await shell.settle();
      expect(art(shell.view.frame())).toBeGreaterThan(100);
    });
    const frame = shell.view.frame();
    const composer = rowOf(frame, "COMPOSER");
    expect(art(frame)).toBeGreaterThan(100);
    expect(composer).toBeGreaterThan(34);
    expect(columnOf(frame, "COMPOSER")).toBeGreaterThan(10);
    const lastArt = frame.split("\n").findLastIndex((line) => /[\u2801-\u28ff]/u.test(line));
    expect(lastArt).toBeLessThan(composer);
  });

  it("lets a press through the artwork to what is under it", async () => {
    const pressed: string[] = [];
    const { shell } = await landing();
    shell.slots.register({
      slot: "transcript",
      owner: "test",
      op: { kind: "replace" },
      render: () =>
        createElement(
          "div",
          {
            className: "flex flex-col flex-1 w-full",
            onPointerDown: () => void pressed.push("under"),
          },
          "UNDER",
        ),
    });
    // The artwork is read on demand: wait for its first draw.
    for (let tries = 0; tries < 50 && art(shell.view.frame()) === 0; tries += 1) {
      await new Promise((done) => setTimeout(done, 20));
      await shell.settle();
    }
    const frame = shell.view.frame().split("\n");
    const row = frame.findIndex((line) => /[\u2801-\u28ff]/u.test(line));
    const column = frame[row]?.search(/[\u2801-\u28ff]/u) ?? -1;
    expect(row).toBeGreaterThanOrEqual(0);
    await shell.view.user.pointer({ row, column, action: "click" });
    expect(pressed).toEqual(["under"]);
  });

  it("keeps the composer at the bottom with the landing off", async () => {
    const { shell } = await landing({ hero: { enabled: false } });
    const frame = shell.view.frame();
    expect(art(frame)).toBe(0);
    expect(rowOf(frame, "COMPOSER")).toBeGreaterThan(34);
    expect(columnOf(frame, "COMPOSER")).toBe(DOCKED);
  });

  it("glides the composer to the bottom as the first message arrives, then rests", async () => {
    const { shell, time } = await landing({
      hero: { durationMs: 400, easing: "even" },
    });
    const start = rowOf(shell.view.frame(), "COMPOSER");
    shell.client.push({
      sessionId: "s1",
      seq: 1,
      type: "message.started",
      messageId: "u",
      role: "user",
    });
    shell.client.flush();
    await shell.settle();
    const rows: number[] = [];
    const widths: number[] = [];
    const arts: number[] = [];
    for (let step = 0; step < 10; step++) {
      time.tick(50);
      await shell.settle();
      const frame = shell.view.frame();
      rows.push(rowOf(frame, "COMPOSER"));
      widths.push(columnOf(frame, "COMPOSER"));
      arts.push(art(frame));
    }
    expect(rows[0]).toBeGreaterThanOrEqual(start);
    expect(rows.every((row, at) => at === 0 || row >= (rows[at - 1] ?? 0))).toBe(true);
    expect(rows.at(-1)).toBeGreaterThan(34);
    expect(widths.every((column, at) => at === 0 || column <= (widths[at - 1] ?? 0))).toBe(true);
    expect(widths.at(-1)).toBe(DOCKED);
    // The artwork is gone before the motion ends.
    expect(arts.at(-1)).toBe(0);
    expect(arts.some((count) => count > 0)).toBe(true);
  });

  it("is instant with the transition off", async () => {
    const { shell } = await landing({ hero: { transition: false } });
    shell.client.push({
      sessionId: "s1",
      seq: 1,
      type: "message.started",
      messageId: "u",
      role: "user",
    });
    shell.client.flush();
    await shell.settle();
    const frame = shell.view.frame();
    expect(art(frame)).toBe(0);
    expect(rowOf(frame, "COMPOSER")).toBeGreaterThan(34);
  });
});

describe("the landing's settings", () => {
  it("has no artwork with the artwork off", async () => {
    const { shell } = await landing({ hero: { art: "none" } });
    expect(art(shell.view.frame())).toBe(0);
  });

  it("draws the artwork you point at", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "hero-"));
    const file = join(dir, "own.txt");
    writeFileSync(file, "MY-OWN-ART\nsecond line\n");
    const { shell } = await landing({ hero: { art: "file", file } });
    const frame = shell.view.frame();
    expect(frame).toContain("MY-OWN-ART");
    expect(art(frame)).toBe(0);
  });

  it("follows the composer width", async () => {
    const size = { columns: 220, rows: 40 };
    const wide = await landing({ hero: { composerWidth: 100 } }, size);
    const narrow = await landing({ hero: { composerWidth: 50 } }, size);
    expect(columnOf(narrow.shell.view.frame(), "COMPOSER")).toBeGreaterThan(
      columnOf(wide.shell.view.frame(), "COMPOSER") + 20,
    );
  });

  it("follows the space under the composer", async () => {
    const low = await landing({ hero: { belowShare: 10 } });
    const high = await landing({ hero: { belowShare: 50 } });
    expect(rowOf(high.shell.view.frame(), "COMPOSER")).toBeLessThan(
      rowOf(low.shell.view.frame(), "COMPOSER") - 8,
    );
  });

  it("limits the artwork to its size settings", async () => {
    const full = await landing();
    const small = await landing({ hero: { maxRows: 8 } });
    expect(artRows(small.shell.view.frame())).toBeLessThanOrEqual(8);
    expect(artRows(full.shell.view.frame())).toBeGreaterThan(artRows(small.shell.view.frame()));
  });

  it("follows the artwork's width and braille threshold", async () => {
    const full = await landing();
    const narrow = await landing({ hero: { maxColumns: 30 } });
    const sparse = await landing({ hero: { detail: 85 } });
    expect(art(narrow.shell.view.frame())).toBeLessThan(art(full.shell.view.frame()) / 2);
    expect(art(sparse.shell.view.frame())).toBeLessThan(art(full.shell.view.frame()));
  });

  it("draws what sits under the composer unless it is turned off", async () => {
    const { shell } = await landing();
    shell.slots.declare("home", () => createElement("span", null, "UNDER-THE-COMPOSER"));
    await shell.settle();
    expect(rowOf(shell.view.frame(), "UNDER-THE-COMPOSER")).toBeGreaterThan(
      rowOf(shell.view.frame(), "COMPOSER"),
    );
    shell.config.set(testConfig({ hero: { below: "none" } }));
    await shell.settle();
    expect(shell.view.frame()).not.toContain("UNDER-THE-COMPOSER");
  });

  it("leaves the artwork out when there is less room than it needs", async () => {
    const { shell } = await landing({ hero: { minRows: 30 } });
    expect(art(shell.view.frame())).toBe(0);
  });

  it("gives its artwork and the space under the composer to a plugin panel that is open", async () => {
    const { shell } = await landing();
    shell.slots.declare("home", () => createElement("span", null, "UNDER-THE-COMPOSER"));
    await shell.settle();
    expect(art(shell.view.frame())).toBeGreaterThan(0);
    expect(shell.view.frame()).toContain("UNDER-THE-COMPOSER");
    shell.app.set((state) => ({ ...state, panelOpen: true }));
    await shell.settle();
    expect(art(shell.view.frame())).toBe(0);
    expect(shell.view.frame()).not.toContain("UNDER-THE-COMPOSER");
    shell.app.set((state) => ({ ...state, panelOpen: false }));
    await shell.settle();
    expect(art(shell.view.frame())).toBeGreaterThan(0);
  });

  it("applies a changed setting to a landing that is already showing", async () => {
    const { shell } = await landing();
    expect(art(shell.view.frame())).toBeGreaterThan(0);
    shell.config.set(testConfig({ hero: { art: "none" } }));
    await shell.settle();
    expect(art(shell.view.frame())).toBe(0);
  });

  it("renders pure ASCII density summit art in ASCII mode", async () => {
    const { shell } = await landing({ appearance: { ascii: true } });
    const frame = shell.view.frame();
    const composerRow = rowOf(frame, "COMPOSER");
    const artRegion = frame.split("\n").slice(0, composerRow).join("\n");
    // No braille characters at all; crisp ASCII density characters (. : * #) draw the peaks.
    expect(art(frame)).toBe(0);
    expect((artRegion.match(/[.:*#]/gu) ?? []).length).toBeGreaterThan(30);
  });
});

describe("a small window", () => {
  it("fits the artwork to 80 x 24", async () => {
    const { shell } = await landing({ hero: { belowShare: 5 } }, { columns: 80, rows: 24 });
    const frame = shell.view.frame();
    expect(art(frame)).toBeGreaterThan(30);
    expect(Math.max(...frame.split("\n").map((line) => line.length))).toBeLessThanOrEqual(80);
    expect(rowOf(frame, "COMPOSER")).toBeGreaterThan(8);
    expect(rowOf(frame, "COMPOSER")).toBeLessThan(23);
  });

  it("hides the artwork where it cannot fit, keeping the composer", async () => {
    const { shell } = await landing({}, { columns: 60, rows: 12 });
    const frame = shell.view.frame();
    expect(art(frame)).toBe(0);
    expect(frame).toContain("COMPOSER");
  });
});

describe("the suggestions under the composer", () => {
  const SIZES = [
    { columns: 80, rows: 24 },
    { columns: 45, rows: 24 },
  ];
  it.each(SIZES)("keep a sign for what does not fit at $columns x $rows", async (size) => {
    const { shell } = await landing(
      {
        hero: { belowShare: 40 },
        ui: { buttonSize: "regular" },
        emptyState: { suggestions: FOUR },
      },
      size,
      dashboard(),
    );
    const frame = shell.view.frame();
    const shown = ["Explain", "Find and fix", "Write tests", "Review my"].filter((word) =>
      frame.includes(word),
    );
    expect(shown.length).toBeLessThan(4);
    expect(frame).toContain("More");
  });

  it("shows them all, with no More chip, when there is room", async () => {
    const { shell } = await landing(
      { hero: { belowShare: 40 }, emptyState: { suggestions: FOUR } },
      { columns: 150, rows: 60 },
      dashboard(),
    );
    const frame = shell.view.frame();
    expect(frame).toContain("Review my recent changes");
    expect(frame).not.toContain("More");
  });

  it("opens the rest on More and folds them back on Less", async () => {
    const { shell } = await landing(
      {
        hero: { belowShare: 40 },
        progress: { reduceMotion: true },
        ui: { buttonSize: "regular" },
        emptyState: { suggestions: FOUR },
      },
      { columns: 80, rows: 24 },
      dashboard(),
    );
    await shell.view.user.press(shell.view.getByRole("button", { name: /More/u }));
    await shell.settle();
    expect(shell.view.frame()).toContain("Less");
    await shell.view.user.press(shell.view.getByRole("button", { name: /Less/u }));
    await shell.settle();
    expect(shell.view.frame()).toContain("More");
  });
});
