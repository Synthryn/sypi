import {
  Spacer,
  Text,
  ViewportLayout,
  type Component,
  type PointerIntent,
  type RenderContext,
  type VirtualizedLines,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TranscriptComponent } from "../../../src/modes/interactive/components/transcript.ts";
import { initTheme, theme } from "../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../src/utils/ansi.ts";

vi.mock("../../../src/utils/ansi.ts", async (importOriginal) => {
  const actual = (await importOriginal()) as { stripAnsi: (value: string) => string };
  return { ...actual, stripAnsi: vi.fn<(value: string) => string>(actual.stripAnsi) };
});

function text(value: string): Text {
  return new Text(value, 0, 0);
}

/** A message-shaped row: notice rows are Text/Spacer and must not open. */
class MessageRow implements Component {
  readonly lines: string[];
  renders = 0;

  constructor(value: string) {
    this.lines = [value];
  }

  render(): string[] {
    this.renders += 1;
    return this.lines;
  }

  invalidate(): void {}
}

class ExpandableRow implements Component {
  expanded = false;
  private readonly label: string;

  constructor(label: string) {
    this.label = label;
  }

  render(): string[] {
    return this.expanded ? [this.label, `${this.label} detail`] : [`${this.label} preview`];
  }

  toggleTranscriptExpansion(): void {
    this.expanded = !this.expanded;
  }

  invalidate(): void {}
}

class VirtualizedRow implements Component {
  renders = 0;
  readonly reads: number[] = [];

  render(): string[] {
    this.renders += 1;
    return Array.from({ length: 10_000 }, (_, index) => `materialized ${index}`);
  }

  getContentLines(): VirtualizedLines {
    return {
      length: 10_000,
      lineAt: (index) => {
        this.reads.push(index);
        return `visible ${index}`;
      },
    };
  }

  invalidate(): void {}
}

function expectWidthBound(lines: readonly string[], width: number): void {
  for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
}

/** Lets a clipboard write settle, since the tag reports its awaited result. */
async function settleCopy(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("responsive transcript", () => {
  beforeEach(() => {
    initTheme("dark");
  });

  it("keeps a declared stable prefix separate from a repaintable live tail", () => {
    const transcript = new TranscriptComponent();
    const history = text("settled history");
    const streaming = text("streaming result");
    const late = text("late result");
    const failedTool = text("tool failed");

    transcript.appendSettled(history);
    transcript.appendLive(streaming);
    transcript.appendLateResult(late);
    expect(transcript.snapshot().map((row) => row.state)).toEqual([
      "settled",
      "late-result",
      "live",
    ]);
    expect(transcript.stablePrefixLength()).toBe(2);

    transcript.finalize(streaming);
    transcript.appendLive(failedTool);
    transcript.completeLateResult(failedTool, "failed");
    expect(
      transcript.snapshot().map((row) => ({ state: row.state, outcome: row.outcome })),
    ).toEqual([
      { state: "settled", outcome: "complete" },
      { state: "late-result", outcome: "complete" },
      { state: "final", outcome: "complete" },
      { state: "late-result", outcome: "failed" },
    ]);
    expect(transcript.stablePrefixLength()).toBe(4);
  });

  it("reuses settled row layout across repeated repaint passes", () => {
    const transcript = new TranscriptComponent();
    const settled = new MessageRow("settled message");
    const live = new MessageRow("live message");
    transcript.appendSettled(settled);
    transcript.appendLive(live);

    transcript.render(40);
    const settledRenders = settled.renders;
    const liveRenders = live.renders;
    transcript.render(40);

    expect(settled.renders).toBe(settledRenders);
    expect(live.renders).toBeGreaterThan(liveRenders);

    transcript.render(20);
    expect(settled.renders).toBe(settledRenders + 1);

    transcript.invalidate();
    transcript.render(20);
    expect(settled.renders).toBe(settledRenders + 2);
  });

  it("keeps virtualized viewport refreshes at the live suffix", () => {
    const transcript = new TranscriptComponent();
    const history = Array.from({ length: 256 }, (_, index) => new MessageRow(`history ${index}`));
    const live = new MessageRow("live tail");
    for (const row of history) transcript.appendSettled(row);
    transcript.appendLive(live);

    transcript.renderViewport(40, 8);
    const historyRenders = history.map((row) => row.renders);
    const liveRenders = live.renders;
    transcript.renderViewport(40, 8);

    expect(history.map((row) => row.renders)).toEqual(historyRenders);
    expect(live.renders).toBeGreaterThan(liveRenders);
  });

  it("uses random-access row lines without materializing a large row", () => {
    const transcript = new TranscriptComponent();
    const row = new VirtualizedRow();
    transcript.appendSettled(row);

    const lines = transcript.renderViewport(40, 8);

    expect(lines).toHaveLength(8);
    expect(row.renders).toBe(0);
    expect(row.reads.length).toBeLessThan(32);
    expect(lines[0]).toContain("visible 9992");
  });

  it("reuses a viewport measurement only within the current synchronous pass", async () => {
    const transcript = new TranscriptComponent();
    const live = new MessageRow("live tail");
    for (let index = 0; index < 256; index += 1) {
      transcript.appendSettled(new MessageRow(`history ${index}`));
    }
    transcript.appendLive(live);

    transcript.getContentRows(40);
    transcript.getContentRows(39);
    const measuredRenders = live.renders;
    transcript.renderViewport(40, 8);
    expect(live.renders).toBe(measuredRenders);

    await Promise.resolve();
    transcript.renderViewport(40, 8);
    expect(live.renders).toBeGreaterThan(measuredRenders);
  });

  it("reflows ANSI and wide-glyph live content at 20, 40, and 80 columns", () => {
    const transcript = new TranscriptComponent();
    const live = text(
      "\x1b[35m界界 output stays readable while streaming across a narrow terminal viewport\x1b[0m",
    );
    transcript.appendLive(live);

    const linesAt20 = transcript.render(20);
    const linesAt40 = transcript.render(40);
    const linesAt80 = transcript.render(80);
    expectWidthBound(linesAt20, 20);
    expectWidthBound(linesAt40, 40);
    expectWidthBound(linesAt80, 80);
    expect(linesAt20.length).toBeGreaterThan(linesAt80.length);

    transcript.finalize(live, "interrupted");
    expect(transcript.snapshot().at(-1)).toMatchObject({ state: "final", outcome: "interrupted" });
    expectWidthBound(transcript.render(20), 20);
  });

  it("uses scrollbar columns only when a viewport overflows", () => {
    const transcript = new TranscriptComponent();
    for (let index = 0; index < 8; index += 1) {
      transcript.appendSettled(text(`row ${index}`));
    }

    const short = transcript.renderViewport(20, 12);
    expect(short.join("\n")).not.toContain(" |");
    expectWidthBound(short, 20);

    const narrow = transcript.renderViewport(20, 3);
    expect(narrow.join("\n")).toMatch(/[│█]/u);
    expectWidthBound(narrow, 20);
    expect(narrow.length).toBe(3);
  });

  it("keeps the selectable surface out of the scrollbar column", () => {
    const regions: Array<{
      readonly id: string;
      readonly width: number;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) =>
        regions.push({
          id: region.id,
          width: region.width,
          handlePointer: (intent) => region.handlePointer(intent),
        }),
      offset: () => context,
    };
    const transcript = new TranscriptComponent();
    for (let index = 0; index < 8; index += 1) {
      transcript.appendSettled(text(`row ${index}`));
    }

    transcript.renderViewport(20, 3, context);

    expect(regions.find((region) => region.id === "transcript-select-surface")?.width).toBe(19);
    expect(regions.find((region) => region.id === "transcript-scroll-scrollbar")?.width).toBe(1);
    const viewport = regions.find((region) => region.id === "transcript-scroll-viewport");
    if (viewport === undefined) throw new Error("shared transcript viewport must publish");
    viewport.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    expect(transcript.scrollOffset).toBe(1);
  });

  it("accounts for the scrollbar column before deciding whether content overflows", () => {
    const transcript = new TranscriptComponent();
    transcript.appendSettled(text("1234567890123456789"));

    const lines = transcript.renderViewport(10, 2);

    expect(lines).toHaveLength(2);
    expect(lines.join("\n")).toMatch(/[│█]/u);
    expectWidthBound(lines, 10);
  });

  it("anchors the transcript thumb to conversation start and end", () => {
    const transcript = new TranscriptComponent();
    for (let index = 0; index < 20; index += 1) {
      transcript.appendSettled(text(`conversation row ${index}`));
    }

    const atTail = transcript.renderViewport(20, 5);
    const maxOffset = transcript.getContentRows(19) - 5;
    transcript.setScrollOffset(maxOffset);
    const atStart = transcript.renderViewport(20, 5);
    const tailThumb = atTail.findIndex((line) => line.includes("█"));
    const startThumb = atStart.findIndex((line) => line.includes("█"));

    expect(tailThumb).toBe(atTail.length - 1);
    expect(startThumb).toBe(0);
  });

  it("renders useful empty guidance without taking input focus", () => {
    const transcript = new TranscriptComponent();
    const lines = transcript.render(20);
    expect(lines.join("\n")).toContain("no messages yet");
    // The idle surface is where a user goes looking for how to copy, so the
    // legend must carry the selection-mode key alongside the basics.
    expect(transcript.legend()).toEqual(["enter send", "esc cancel", "f2 select text"]);
    expect("inputLayer" in transcript).toBe(false);
    expectWidthBound(lines, 20);
  });

  it("opens the same transcript row through keyboard and rendered pointer activation at 20 columns", () => {
    const opened: number[] = [];
    const regions: Array<{
      readonly id: string;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const transcript = new TranscriptComponent({ onOpen: ({ index }) => opened.push(index) });
    transcript.appendSettled(new MessageRow("first transcript item"));
    transcript.appendSettled(new MessageRow("second transcript item"));

    transcript.render(20, context);
    expect(transcript.openRow(1)).toBe(true);
    // Press and release on the select surface act as a click.
    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    regions[0]?.handlePointer({ kind: "drag", phase: "end", column: 0, row: 0 });
    expect(opened).toEqual([1, 0]);
    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 0, copyMode: true });
    regions[0]?.handlePointer({ kind: "drag", phase: "end", column: 0, row: 0, copyMode: true });
    expect(opened).toEqual([1, 0]);
    expectWidthBound(transcript.render(20), 20);
  });

  it("publishes one click region per expandable row", () => {
    const regions: Array<{
      readonly id: string;
      readonly clickOnly?: boolean;
      readonly supportsDrag?: boolean;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const first = new ExpandableRow("first tool");
    const second = new ExpandableRow("second tool");
    const transcript = new TranscriptComponent();
    transcript.appendSettled(first);
    transcript.appendSettled(text("ordinary message"));
    transcript.appendSettled(second);

    transcript.render(40, context);

    expect(regions.map((region) => region.id)).toEqual([
      "transcript-select-surface",
      "transcript-expand-0",
      "transcript-expand-1",
    ]);
    expect(regions.every((region) => region.clickOnly === true)).toBe(true);
    expect(regions.every((region) => region.supportsDrag === true)).toBe(true);

    const firstRegion = regions[1];
    if (firstRegion === undefined) throw new Error("first expandable region must publish");
    firstRegion.handlePointer({ kind: "activate", column: 0, row: 0 });
    firstRegion.handlePointer({ kind: "drag", phase: "end", column: 0, row: 0 });

    expect(first.expanded).toBe(true);
    expect(second.expanded).toBe(false);
  });

  it("publishes expandable regions from the real virtualized viewport", () => {
    const first = new ExpandableRow("older tool");
    const last = new ExpandableRow("latest tool");
    const transcript = new TranscriptComponent();
    for (let index = 0; index < 12; index += 1) {
      transcript.appendSettled(
        index === 0 ? first : index === 11 ? last : text(`message ${index}`),
      );
    }

    const regions: Array<{
      readonly id: string;
      readonly row: number;
      readonly height: number;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: (rows) => ({
        publish: (region) => regions.push({ ...region, row: region.row + rows }),
        offset: (nestedRows) => context.offset(rows + nestedRows),
      }),
    };
    const viewport = new ViewportLayout(new Spacer(0), transcript, new Spacer(0));

    viewport.renderViewport(40, 5, context);

    const expand = regions.find((region) => region.id === "transcript-expand-11");
    if (expand === undefined) throw new Error("virtualized expandable region must publish");
    expand.handlePointer({ kind: "activate", column: 1, row: 0 });
    expand.handlePointer({ kind: "drag", phase: "end", column: 1, row: 0 });

    expect(last.expanded).toBe(true);
    expect(first.expanded).toBe(false);
  });

  it("keeps status and banner rows from opening as fullscreen surfaces", () => {
    const opened: number[] = [];
    const regions: Array<{
      readonly id: string;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const transcript = new TranscriptComponent({ onOpen: ({ index }) => opened.push(index) });
    // The "now acting as X" notice is a spacer + dim text appended by
    // showStatus; it must never open as a fullscreen surface.
    transcript.appendSettled(new MessageRow("user message"));
    transcript.appendSettled(new Spacer(1));
    transcript.appendSettled(text("agent: now acting as general"));
    transcript.appendSettled(new MessageRow("assistant message"));

    transcript.render(20, context);
    // One drag-to-select surface covers the whole content.
    expect(regions.map((region) => region.id)).toEqual(["transcript-select-surface"]);
    expect(transcript.openRow(1)).toBe(false);
    expect(transcript.openRow(2)).toBe(false);
    expect(transcript.openRow(3)).toBe(true);
    expect(opened).toEqual([3]);
    // A click on a notice line opens nothing.
    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 2 });
    regions[0]?.handlePointer({ kind: "drag", phase: "end", column: 0, row: 2 });
    expect(opened).toEqual([3]);
    // A click on a message line still opens its row.
    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    regions[0]?.handlePointer({ kind: "drag", phase: "end", column: 0, row: 0 });
    expect(opened).toEqual([3, 0]);
  });

  it("selects and auto-copies dragged text; click or escape clears it", async () => {
    const copied: string[] = [];
    const opened: number[] = [];
    const regions: Array<{
      readonly id: string;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const transcript = new TranscriptComponent({
      onOpen: ({ index }) => opened.push(index),
      copy: async (plain) => {
        copied.push(plain);
      },
    });
    transcript.appendSettled(new MessageRow("alpha beta gamma"));
    transcript.appendSettled(new MessageRow("delta epsilon zeta"));

    transcript.render(20, context);
    const surface = regions[0];
    if (surface === undefined) throw new Error("select surface must publish");
    // The first moved cell selects and copies on release.
    surface.handlePointer({ kind: "activate", column: 0, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "move", column: 3, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "move", column: 5, row: 1 });
    surface.handlePointer({ kind: "drag", phase: "end", column: 5, row: 1 });
    expect(copied).toEqual(["alpha beta gamma\ndelta"]);
    expect(opened).toEqual([]);
    // The selection renders as inverse spans with a copied hint.
    await settleCopy();
    const selected = transcript.render(20).join("\n");
    expect(selected).toContain(theme.getBgAnsi("selectedBg"));
    expect(selected).toContain("copied");
    expect(transcript.cancelClaim.isActive()).toBe(true);

    // A click with a live selection dismisses it without opening a row.
    surface.handlePointer({ kind: "activate", column: 0, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "end", column: 0, row: 0 });
    expect(transcript.cancelClaim.isActive()).toBe(false);
    expect(transcript.render(20).join("\n")).not.toContain("\x1b[7m");
    expect(opened).toEqual([]);

    // Escape also clears a fresh selection without opening a row.
    surface.handlePointer({ kind: "activate", column: 0, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "move", column: 6, row: 1 });
    surface.handlePointer({ kind: "drag", phase: "end", column: 6, row: 1 });
    expect(transcript.cancelClaim.isActive()).toBe(true);
    transcript.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });
    expect(transcript.cancelClaim.isActive()).toBe(false);
    expect(opened).toEqual([]);

    // The next clean click opens its row as before.
    surface.handlePointer({ kind: "activate", column: 0, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "end", column: 0, row: 0 });
    expect(opened).toEqual([0]);
  });

  it("keeps highlighting stable across ANSI resets and trims terminal padding on copy", () => {
    const copied: string[] = [];
    const regions: Array<{
      readonly id: string;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const transcript = new TranscriptComponent({
      copy: async (plain) => {
        copied.push(plain);
      },
    });
    transcript.appendSettled(new MessageRow("\x1b[31malpha\x1b[0m  \x1b[32mbeta\x1b[0m   "));

    transcript.render(40, context);
    const surface = regions[0];
    if (surface === undefined) throw new Error("select surface must publish");
    surface.handlePointer({ kind: "activate", column: 0, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "move", column: 30, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "end", column: 30, row: 0 });

    expect(copied).toEqual(["alpha  beta"]);
    const selected = transcript.render(40).join("\n");
    const selectionBg = theme.getBgAnsi("selectedBg");
    const firstSelection = selected.indexOf(selectionBg);
    expect(firstSelection).toBeGreaterThanOrEqual(0);
    expect(selected.indexOf(selectionBg, firstSelection + selectionBg.length)).toBeGreaterThan(
      firstSelection,
    );
  });

  it("uses the same grapheme-cell boundaries for highlight and clipboard text", () => {
    const copied: string[] = [];
    const regions: Array<{
      readonly id: string;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const transcript = new TranscriptComponent({
      copy: async (plain) => {
        copied.push(plain);
      },
    });
    transcript.appendSettled(new MessageRow("界xyz"));

    transcript.render(20, context);
    const surface = regions[0];
    if (surface === undefined) throw new Error("select surface must publish");
    surface.handlePointer({ kind: "activate", column: 1, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "move", column: 4, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "end", column: 4, row: 0 });

    expect(copied).toEqual(["界xy"]);
  });

  it("says the copy failed when the clipboard rejects, and asks for that frame", async () => {
    const regions: Array<{
      readonly id: string;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    let renders = 0;
    const transcript = new TranscriptComponent({
      copy: async () => {
        throw new Error("pbcopy exited 1");
      },
      requestRender: () => {
        renders += 1;
      },
    });
    transcript.appendSettled(new MessageRow("alpha beta gamma"));
    transcript.appendSettled(new MessageRow("delta epsilon zeta"));

    transcript.render(20, context);
    const surface = regions[0];
    if (surface === undefined) throw new Error("select surface must publish");
    surface.handlePointer({ kind: "activate", column: 0, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "move", column: 5, row: 1 });
    surface.handlePointer({ kind: "drag", phase: "end", column: 5, row: 1 });

    // The pointer frame is already drawn, so the verdict needs a frame of its own.
    expect(transcript.render(20).join("\n")).not.toContain("copied");
    await settleCopy();
    expect(renders).toBe(1);
    const painted = transcript.render(20).join("\n");
    expect(painted).toContain("copy failed");
    expect(painted).not.toContain("· copied");
  });

  it("keeps a late clipboard result off a selection that replaced it", async () => {
    const resolvers: Array<() => void> = [];
    const regions: Array<{
      readonly id: string;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const transcript = new TranscriptComponent({
      copy: () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    });
    transcript.appendSettled(new MessageRow("alpha beta gamma"));
    transcript.appendSettled(new MessageRow("delta epsilon zeta"));

    transcript.render(20, context);
    const surface = regions[0];
    if (surface === undefined) throw new Error("select surface must publish");
    const dragTo = (column: number): void => {
      surface.handlePointer({ kind: "activate", column: 0, row: 0 });
      surface.handlePointer({ kind: "drag", phase: "move", column, row: 1 });
      surface.handlePointer({ kind: "drag", phase: "end", column, row: 1 });
    };

    dragTo(5);
    dragTo(6);
    resolvers[0]?.();
    await settleCopy();
    expect(transcript.render(20).join("\n")).not.toContain("copied");

    resolvers[1]?.();
    await settleCopy();
    expect(transcript.render(20).join("\n")).toContain("copied");
  });

  it("derives the plain-text selection index lazily instead of per frame", () => {
    const stripAnsiMock = vi.mocked(stripAnsi);
    const regions: Array<{
      readonly id: string;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const transcript = new TranscriptComponent({
      copy: async () => {},
    });
    for (let index = 0; index < 12; index += 1) {
      transcript.appendSettled(new MessageRow(`selectable content line ${index}`));
    }

    stripAnsiMock.mockClear();
    // Rendering — twice per frame via the viewport's measure and publish
    // passes — must not strip every session line.
    transcript.render(40, context);
    transcript.render(40, context);
    expect(stripAnsiMock).not.toHaveBeenCalled();

    const surface = regions[0];
    if (surface === undefined) throw new Error("select surface must publish");
    surface.handlePointer({ kind: "activate", column: 0, row: 0 });
    surface.handlePointer({ kind: "drag", phase: "move", column: 4, row: 1 });
    surface.handlePointer({ kind: "drag", phase: "end", column: 4, row: 1 });
    // Copying strips only the lines the selection touches.
    expect(stripAnsiMock).toHaveBeenCalledTimes(2);
  });

  it("scrolls the transcript from the select surface without reopening rows", () => {
    const opened: number[] = [];
    const regions: Array<{
      readonly id: string;
      readonly handlePointer: (intent: PointerIntent) => void;
    }> = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const transcript = new TranscriptComponent({ onOpen: ({ index }) => opened.push(index) });
    transcript.appendSettled(new MessageRow("first message"));
    transcript.appendSettled(new MessageRow("second message"));

    transcript.render(20, context);
    expect(transcript.scrollOffset).toBe(0);
    // Raw pointer deltas use screen direction: -1 is wheel-up/older content.
    regions[0]?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    regions[0]?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    expect(transcript.scrollOffset).toBe(2);
    // Scrolling never opens a row, and the live tail is the floor.
    regions[0]?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    expect(transcript.scrollOffset).toBe(1);
    expect(opened).toEqual([]);
    // The viewport reconciles an out-of-window offset back into range.
    transcript.setScrollOffset(100);
    expect(transcript.scrollOffset).toBe(100);
    transcript.setScrollOffset(-4);
    expect(transcript.scrollOffset).toBe(0);
  });
});
