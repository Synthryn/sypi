/**
 * Narrow-terminal regression: every surface stays legible and non-throwing at
 * 20 columns.
 *
 * Twenty columns is the declared floor, and the failure it guards against is
 * fatal rather than ugly — the renderer aborts the session on an over-wide
 * line, so a surface that miscounts one column takes the whole terminal with
 * it. The table below is the roster: one row per mountable surface, each
 * exercised at the floor, below it, and comfortably above.
 *
 * Collapse is asserted separately from safety. A surface that merely truncates
 * everything would pass the width check and still be useless, so the second
 * half of this file pins the specific degradation each surface is supposed to
 * choose.
 */
import { describe, expect, it } from "vitest";
import { type Fg, linesComponent } from "../../core/card.ts";
import { genericToolCard, renderCallLine, renderToolCard } from "../../core/toolcard.ts";
import { activityLine } from "../../core/tui/activity.ts";
import { boardWithSeparator } from "../../core/tui/board.ts";
import { card } from "../../core/tui/card.ts";
import { tuiComponent } from "../../core/tui/component.ts";
import { Collapsible, FocusRing, focusRingComponent } from "../../core/tui/collapsible.ts";
import { effectiveDensity, FRAME_MIN_COLUMNS } from "../../core/tui/density.ts";
import { diffBody } from "../../core/tui/diff.ts";
import { STANDARD_BINDINGS } from "../../core/tui/event.ts";
import { FRAME_GLYPHS, plainFrame, rule } from "../../core/tui/frame.ts";
import { Intro } from "../../core/tui/intro.ts";
import { keyValue } from "../../core/tui/keyvalue.ts";
import { box, hstack, vstack } from "../../core/tui/layout.ts";
import { legendLine, legendText } from "../../core/tui/legend.ts";
import { fillMeter } from "../../core/tui/meter.ts";
import { progressList } from "../../core/tui/progress.ts";
import { scrollRegion } from "../../core/tui/scroll.ts";
import { createSegmentBar } from "../../core/tui/segment.ts";
import { ListSurface } from "../../core/tui/shell/surface.ts";
import { Transcript } from "../../core/tui/shell/transcript.ts";
import { span } from "../../core/tui/span.ts";
import { dottedLeaders, table } from "../../core/tui/table.ts";
import { Tabs } from "../../core/tui/tabs.ts";
import { visibleWidth } from "../../core/width.ts";

/** The declared floor. Everything here has to survive it. */
const FLOOR = 20;

/** Widths a surface's own builder is held to exactly. */
const WIDTHS = [FLOOR, 40, 80] as const;

/**
 * Widths below the contract, which a resize still passes through. A builder
 * only has to survive them — a title rule cannot spend six columns of chrome
 * inside two — and the mount clamp is what keeps the renderer safe there.
 */
const HOSTILE_WIDTHS = [1, 2, 8, FLOOR - 1] as const;

/** Identity colouring — exact-width assertions need unpainted lines. */
const fg: Fg = (_role, text) => text;

/** Long enough that nothing fits without a deliberate decision. */
const LONG = "core/tui/shell/transcript.ts and then some more text";

type Surface = readonly [name: string, build: (width: number) => readonly string[]];

function collapsibleRing(): FocusRing {
  const items = [
    new Collapsible({ header: span("accent", LONG), detail: () => [LONG], fg }, true),
    new Collapsible({ header: "second", summary: [LONG], detail: () => [LONG], fg }),
  ];
  return new FocusRing(items, { fg });
}

function listSurface(empty: boolean): ListSurface {
  const surface = new ListSurface({
    id: "roster",
    pointer: "full",
    fg,
    emptyState: span("dim", "no entries yet - enter adds one"),
    bindings: [...STANDARD_BINDINGS],
    onActivate: () => {},
  });
  if (!empty) {
    surface.setItems([
      { header: LONG, summary: [LONG], detail: () => [LONG, LONG], hint: "ctrl+o for full output" },
      { header: "second entry", summary: ["a"] },
    ]);
  }
  return surface;
}

function transcript(): Transcript {
  const log = new Transcript({ fg, now: () => 0 });
  log.append({ id: "1", role: "user", title: LONG, summary: [LONG] });
  log.append({ id: "2", role: "tool", title: "bash", detail: () => [LONG] });
  return log;
}

function segmentBar(): (width: number) => string[] {
  const bar = createSegmentBar();
  bar.register(() => ({ text: "sypi", priority: 0, sticky: true }));
  bar.register(() => ({ text: LONG, priority: 5 }));
  bar.register(() => ({ text: "ctx 42%", priority: 3 }));
  return (width) => [bar.render(width, fg)];
}

function tabs(): Tabs {
  return new Tabs(
    [
      { label: "model", valid: true, body: (w) => [LONG.slice(0, Math.max(1, w))] },
      { label: "identity", valid: false, body: () => [LONG] },
    ],
    { fg },
  );
}

const DIFF = ["--- a/x.ts", "+++ b/x.ts", "@@ -1,2 +1,2 @@", "-const a = 1;", "+const a = 2;"].join(
  "\n",
);

/** Every mountable surface, one row each. */
const SURFACES: readonly Surface[] = [
  ["card", card({ title: LONG, status: "live", body: [LONG], hint: "ctrl+o for full output", fg })],
  ["plainFrame", plainFrame({ body: [LONG], fg })],
  ["rule", rule()],
  [
    "table",
    table(
      {
        columns: [{ header: "name" }, { header: "value", size: "grow" }],
        rows: [[LONG, LONG]],
        collapseBelow: 32,
        empty: "no rows yet",
      },
      fg,
    ),
  ],
  [
    "table (empty)",
    table({ columns: [{ header: "name" }], rows: [], empty: "no rows yet - add one" }, fg),
  ],
  ["dottedLeaders", dottedLeaders([{ label: LONG, value: "42" }], fg)],
  ["keyValue", keyValue([{ label: "profile", value: LONG }], fg, { collapseBelow: 32 })],
  ["keyValue (empty)", keyValue([], fg, { empty: "no fields yet" })],
  [
    "progressList",
    progressList([{ label: LONG, status: "running", elapsed: "12s", detail: LONG }], fg, {
      collapseBelow: 32,
    }),
  ],
  ["progressList (empty)", progressList([], fg, { empty: "nothing running - start a turn" })],
  ["legendLine", legendLine([...STANDARD_BINDINGS], fg)],
  [
    "hstack",
    hstack(
      [
        { child: () => [LONG], size: "grow" },
        { child: () => ["42"], size: 4 },
      ],
      { collapseBelow: 32 },
    ),
  ],
  // vstack composes; each child renders at the full width and owns its own fit.
  ["vstack", vstack([card({ title: LONG, fg }), rule()])],
  ["box", box(() => [LONG], { padding: { left: 2, right: 2 }, align: "center" })],
  ["focusRing", (width) => focusRingComponent(collapsibleRing()).render(width)],
  ["collapsible", (width) => collapsibleRing().render(width)],
  ["diffBody", (width) => diffBody(DIFF, "x.ts", width, fg)],
  [
    "scrollRegion",
    scrollRegion(() => Array.from({ length: 30 }, () => LONG), { budget: 5, scrollbar: true }),
  ],
  ["segmentBar", segmentBar()],
  ["tabs", (width) => tabs().render(width)],
  ["listSurface", (width) => listSurface(false).render(width)],
  ["listSurface (empty)", (width) => listSurface(true).render(width)],
  ["transcript inline", (width) => transcript().inline().render(width)],
  ["transcript overlay", (width) => transcript().overlay({ budget: 8 }).render(width)],
  [
    "board",
    (width) =>
      boardWithSeparator(
        { render: (w) => card({ title: LONG, body: [LONG], fg })(w), invalidate: () => {} },
        { title: LONG, legend: legendLine([...STANDARD_BINDINGS], fg) },
      ).render(width),
  ],
  [
    "toolCard",
    (width) =>
      renderToolCard(
        "bash",
        genericToolCard(),
        {
          text: LONG,
          diff: undefined,
          target: LONG,
          isError: false,
          expanded: true,
          durationMs: 1234,
        },
        width,
        fg,
      ),
  ],
  [
    "toolCard (error)",
    (width) =>
      renderToolCard(
        "bash",
        genericToolCard(),
        {
          text: LONG,
          diff: undefined,
          target: LONG,
          isError: true,
          expanded: false,
          durationMs: 12,
        },
        width,
        fg,
      ),
  ],
  // The in-flight line has no width of its own; its mount is the clamp.
  [
    "callLine",
    (width) =>
      linesComponent(() => [renderCallLine("bash", genericToolCard(), LONG, fg)]).render(width),
  ],
  [
    "activityLine",
    activityLine({
      activity: { id: "1", tool: "read", verb: "reading", subject: "transcript.ts", startedAt: 0 },
      fg,
      level: "full",
      now: 12_000,
    }),
  ],
  ["activityLine (plain)", activityLine({ activity: undefined, fg, level: "none", now: 0 })],
  [
    "intro",
    (width) =>
      new Intro(
        { wordmark: "sypi", tagline: "a coding agent", fg, level: "none" },
        () => 0,
      ).builder()(width),
  ],
  ["fillMeter", (width) => [fillMeter(0.5, Math.max(0, width))]],
];

/** A builder that deliberately over-runs, so the check can be checked. */
function overWideBuilder(width: number): string[] {
  return ["x".repeat(width + 5)];
}

/** The one check every row is held to: nothing wider than the viewport. */
function overWide(lines: readonly string[], width: number): string[] {
  return lines.filter((line) => visibleWidth(line) > width);
}

describe("every surface at 20 columns", () => {
  for (const [name, build] of SURFACES) {
    it(name, () => {
      for (const width of WIDTHS) {
        let lines: readonly string[] = [];
        expect(() => {
          lines = build(width);
        }, `${name} threw at ${width}`).not.toThrow();
        expect(overWide(lines, width), `${name} over-ran ${width} columns`).toEqual([]);
      }
      // Below the contract the builder only has to survive; its mount is what
      // guarantees the renderer never sees an over-wide line.
      const mounted = tuiComponent({ build: (width) => [...build(width)] });
      // A zero-column viewport is not a size anything renders into; the mount
      // floors it at one column, so only survival is checked.
      expect(() => build(0), `${name} threw at 0`).not.toThrow();
      for (const width of HOSTILE_WIDTHS) {
        expect(() => build(width), `${name} threw at ${width}`).not.toThrow();
        mounted.invalidate();
        expect(overWide(mounted.render(width), width), `${name} mounted at ${width}`).toEqual([]);
      }
      // Legible, not merely safe: something readable survives at the floor.
      const atFloor = build(FLOOR).join("").trim();
      expect(atFloor.length, `${name} rendered nothing at ${FLOOR} columns`).toBeGreaterThan(0);
    });
  }

  it("catches a surface that over-runs its width", () => {
    // Guards the guard. Without this, a checker that silently measured nothing
    // would report every surface above as passing.
    expect(overWide(overWideBuilder(FLOOR), FLOOR)).toHaveLength(1);
  });
});

describe("narrow degradation is chosen, not incidental", () => {
  it("carded density collapses to compact rather than drawing a squeezed frame", () => {
    expect(effectiveDensity("carded", FRAME_MIN_COLUMNS)).toBe("carded");
    expect(effectiveDensity("carded", FLOOR)).toBe("compact");
    const framed = listSurface(false).render(FRAME_MIN_COLUMNS).join("");
    const flat = listSurface(false).render(FLOOR).join("");
    expect(framed).toContain(FRAME_GLYPHS.rounded.tl);
    expect(flat).not.toContain(FRAME_GLYPHS.rounded.tl);
  });

  it("keeps a way out in the legend after every other cell has gone", () => {
    const wide = legendText([...STANDARD_BINDINGS], 120);
    const narrow = legendText([...STANDARD_BINDINGS], FLOOR);
    expect(wide).toContain("close");
    expect(narrow).not.toBe("");
    expect(narrow.length).toBeLessThan(wide.length);
    expect(visibleWidth(narrow)).toBeLessThanOrEqual(FLOOR);
  });

  it("stacks a row of columns instead of squeezing them", () => {
    const row = hstack(
      [
        { child: () => ["label"], size: "grow" },
        { child: () => ["42"], size: 4 },
      ],
      {
        collapseBelow: 32,
      },
    );
    expect(row(40)).toHaveLength(1);
    expect(row(FLOOR)).toHaveLength(2);
  });

  it("stacks a label/value pane rather than crushing the value column", () => {
    const pane = keyValue([{ label: "profile", value: LONG }], fg);
    expect(pane(FLOOR).length).toBeGreaterThan(1);
  });

  it("drops a card's hint before it drops the frame", () => {
    const spec = { title: "t", hint: "ctrl+o for full output", fg };
    expect(card(spec)(60).at(-1)).toContain("ctrl+o");
    const narrow = card(spec)(FLOOR);
    expect(narrow.at(-1)).not.toContain("ctrl+o");
    expect(narrow.at(-1)).toContain(FRAME_GLYPHS.rounded.bl);
  });

  it("gives an empty surface something to say at the floor", () => {
    for (const name of ["listSurface (empty)", "table (empty)", "keyValue (empty)"]) {
      const surface = SURFACES.find(([id]) => id === name);
      expect(surface, name).toBeDefined();
      const lines = surface?.[1](FLOOR) ?? [];
      expect(lines.join("").trim(), name).not.toBe("");
    }
  });
});
