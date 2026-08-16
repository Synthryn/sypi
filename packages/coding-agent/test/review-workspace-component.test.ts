import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
  ReviewWorkspaceComponent,
  type ReviewWorkspaceTheme,
} from "../src/core/tui/review-workspace.ts";

const theme: ReviewWorkspaceTheme = {
  accent: (text) => `a:${text}`,
  muted: (text) => `m:${text}`,
  selected: (text) => `s:${text}`,
  added: (text) => `+:${text}`,
  removed: (text) => `-:${text}`,
  warning: (text) => `w:${text}`,
};

const branches = [
  { ref: "feature/review", current: true },
  { ref: "main", default: true },
  { ref: "release/next" },
] as const;

function pointerContext(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region) =>
      regions.push({ ...region, row: region.row + row, column: region.column + column }),
    offset: (rows, columns = 0) => pointerContext(regions, row + rows, column + columns),
  };
}

describe("review workspace component", () => {
  it("cycles selectors, shortstat, and review action with tab", () => {
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [{ path: "src/a.ts", additions: 4, deletions: 2 }], capped: false },
      theme,
      onDone: () => {},
    });
    expect(component.render(80).join("\n")).toContain("[destination]");
    component.handleInput("\t");
    expect(component.render(80).join("\n")).toContain("[source]");
    component.handleInput("\t");
    const review = component.render(80).join("\n");
    expect(review).toContain("> start review");
    component.handleInput("\t");
    expect(component.render(80).join("\n")).toContain("[destination]");
  });

  it("keeps independent fuzzy selectors visible in a two-column workspace", () => {
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [{ path: "src/a.ts", additions: 4, deletions: 2 }], capped: false },
      theme,
      onDone: () => {},
    });
    component.handleInput("f");
    component.handleInput("\t");
    component.handleInput("r");
    const view = component.render(120).join("\n");
    expect(view).toContain("destination   filter: f");
    expect(view).toContain("source]  filter: r");
    expect(view).toContain("main...feature/review");
  });

  it("supports keyboard confirmation, trusted ticket input, and compact layout", () => {
    let result: unknown;
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [], capped: true },
      ticketCapability: { trustedProject: true, integrationAvailable: true },
      theme,
      onDone: (value) => {
        result = value;
      },
    });
    component.handleInput("\t");
    component.handleInput("\t");
    for (const character of "PROJ-12") component.handleInput(character);
    component.handleInput("\r");
    component.handleInput("\r");
    expect(result).toEqual({ destination: "main", source: "feature/review", ticket: "PROJ-12" });
    const compact = component.renderViewport(20, 40).join("\n");
    expect(compact).toContain("tab → source");
    expect(compact).toContain("git stat");
    expect(compact).toContain("capped");
    expect(component.render(80).join("\n")).toContain(" │ ");
    expect(component.render(160).join("\n")).toContain("git shortstat");
  });

  it("cancels on escape without a review request", () => {
    let result: unknown = "not called";
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [], capped: false },
      theme,
      onDone: (value) => {
        result = value;
      },
    });
    component.handleInput("\u001b");
    expect(result).toBeUndefined();
  });

  it("shows an actionable empty state with a visible cancel path", () => {
    const component = new ReviewWorkspaceComponent({
      branches: [],
      overview: { files: [], capped: false },
      theme,
      onDone: () => {},
    });
    const view = component.render(20).join("\n");
    expect(view).toContain("choose a");
    expect(view).toContain("destination");
    expect(view).toContain("no matching");
    expect(view).toContain("branches");
    expect(view).toContain("esc close");
  });

  it("tells the user how to clear a query that filtered every branch out", () => {
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [], capped: false },
      theme,
      onDone: () => {},
    });
    for (const character of "zzz") component.handleInput(character);
    const view = component.render(80).join("\n");
    expect(view).toContain("no matching branches");
    expect(view).toContain("backspace");
    expect(view).toContain('to clear "zzz"');
  });

  it("advertises no key the selector handler does not bind (legend-vs-handler agreement)", () => {
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [], capped: false },
      theme,
      onDone: () => {},
    });
    component.handleInput("?");
    const help = component.render(80).join("\n");
    // "j"/"k" used to sit beside "wheel" in the help text, but
    // handleSelectorInput never bound them as movement — only the keybound
    // arrows and the pointer's wheel do.
    expect(help).not.toContain("j, k");
    expect(help).toContain("↑↓/wheel move");
    component.handleInput("?"); // back to the selector

    // `?` opens the help pane, so the footer has to name it: a key reachable
    // only by already knowing it is not advertised at all.
    for (const columns of [80, 160]) {
      expect(component.render(columns).join("\n")).toContain("? help");
    }

    // "j" is treated as filter text, not a move-down key: none of the three
    // branch names contain "j", so the destination list goes empty instead of
    // the cursor stepping to the next branch.
    component.handleInput("j");
    expect(component.render(80).join("\n")).toContain("no matching branches");
  });

  it.each([20, 80, 160])(
    "keeps picker mouse regions aligned with keyboard choices at %i columns",
    (width) => {
      const keyboard = new ReviewWorkspaceComponent({
        branches,
        overview: { files: [], capped: false },
        theme,
        onDone: () => {},
      });
      keyboard.handleInput("\t");
      keyboard.handleInput("\u001b[B");
      keyboard.handleInput("\u001b[B");
      keyboard.handleInput("\r");
      const keyboardView = keyboard.render(width).join("\n");

      const pointer = new ReviewWorkspaceComponent({
        branches,
        overview: { files: [], capped: false },
        theme,
        onDone: () => {},
      });
      const regions: RenderedRegion[] = [];
      const pointerLines = pointer.render(width, pointerContext(regions));
      const destination = regions.find((region) => region.id === "review-destination-main");
      expect(destination).toEqual(expect.objectContaining({ activateOnRelease: true }));
      expect(pointerLines[destination?.row ?? -1]).toContain("main");
      destination?.handlePointer({ kind: "activate", column: 0, row: 0 });
      const sourceRegions: RenderedRegion[] = [];
      const sourceLines = pointer.render(width, pointerContext(sourceRegions));
      const source = sourceRegions.find((region) => region.id === "review-source-release/next");
      expect(source).toEqual(expect.objectContaining({ activateOnRelease: true }));
      expect(sourceLines[source?.row ?? -1]).toContain("release/next");
      source?.handlePointer({ kind: "activate", column: 0, row: 0 });
      expect(pointer.render(width).join("\n")).toBe(keyboardView);
    },
  );

  it("stops trackpad momentum at the first branch", () => {
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [], capped: false },
      theme,
      onDone: () => {},
    });
    const before = component.render(80).join("\n");
    const regions: RenderedRegion[] = [];
    component.render(80, pointerContext(regions));
    const first = regions.find((region) => region.id === "review-destination-main");
    expect(first).toBeDefined();
    first?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    expect(component.render(80).join("\n")).toBe(before);
  });

  it("refreshes the overview for each chosen comparison and preserves it across responsive renders", async () => {
    const requested: string[] = [];
    let renders = 0;
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [], capped: false },
      loadOverview: async (destination, source) => {
        requested.push(`${destination}...${source}`);
        return { files: [{ path: `${source}.ts`, additions: 7, deletions: 3 }], capped: false };
      },
      requestRender: () => {
        renders += 1;
      },
      theme,
      onDone: () => {},
    });
    component.handleInput("\t");
    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    expect(component.render(20).join("\n")).toContain("loading diff");
    await Promise.resolve();
    await Promise.resolve();
    expect(requested).toEqual(["main...release/next"]);
    expect(renders).toBeGreaterThanOrEqual(2);
    const narrow = component.render(20).join("\n");
    expect(narrow).toContain("a:main...");
    expect(narrow).toContain("a:release/next");
    expect(narrow).toContain("+7");
    expect(narrow).toContain("-3");
    for (const width of [80, 160]) {
      const wide = component.render(width).join("\n");
      expect(wide).toContain("main...release/next");
      const expectedTotals = width < 120 ? ["+7", "-3"] : ["7 insertions"];
      for (const total of expectedTotals) expect(wide).toContain(total);
    }
  });

  it("clears the stuck loading state when re-selecting an already-committed comparison while a different load is in flight", () => {
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [], capped: false },
      // Never resolves — the fix must clear loading synchronously on the
      // re-select path, not by waiting out this (or any) load.
      loadOverview: () => new Promise(() => {}),
      theme,
      onDone: () => {},
    });

    // Initial comparison main...feature/review is already "committed" (synced
    // from the constructor's overview prop, no load needed).
    component.handleInput("\t"); // focus: destination -> source
    component.handleInput("\u001b[B"); // cursor -> feature/review
    component.handleInput("\u001b[B"); // cursor -> release/next
    component.handleInput("\r"); // select release/next: main...release/next (in flight, never settles)
    expect(component.render(20).join("\n")).toContain("loading diff");

    // Re-select the original, already-committed comparison while that load
    // is still pending.
    component.handleInput("\u001b[Z"); // focus back: overview -> source
    component.handleInput("\u001b[A"); // cursor -> feature/review
    component.handleInput("\r"); // select feature/review again: main...feature/review

    // Before the fix this stayed stuck on the loading state.
    // forever — the stale in-flight load's `finally` never matches once the
    // comparison changes back, so nothing else ever clears it.
    expect(component.render(20).join("\n")).not.toContain("loading diff");
  });

  it("renders a responsive diff shortstat without clipping narrow controls", () => {
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: {
        files: [
          { path: "src/very-long-component-name.ts", additions: 12, deletions: 3 },
          { path: "src/second.ts", additions: 1, deletions: 0 },
          { path: "src/third.ts", additions: 2, deletions: 5 },
        ],
        capped: false,
      },
      theme,
      onDone: () => {},
    });
    const narrow = component.render(20).join("\n");
    expect(narrow).toContain("a:main...\na:feature/review");
    expect(narrow).toContain("3 files");
    expect(narrow).toContain("+15");
    expect(narrow).toContain("-8");
    const wide = component.render(160).join("\n");
    expect(wide).toContain("15 insertions(+)");
    expect(wide).toContain("8 deletions(-)");
    expect(wide).not.toContain("very-long-component-name.ts");
  });

  it("uses viewport height for diff content and pins a complete legend", () => {
    const component = new ReviewWorkspaceComponent({
      branches,
      overview: {
        files: [
          { path: "src/one.ts", additions: 1, deletions: 0 },
          { path: "src/two.ts", additions: 2, deletions: 1 },
          { path: "src/three.ts", additions: 3, deletions: 2 },
          { path: "src/four.ts", additions: 4, deletions: 3 },
          { path: "src/five.ts", additions: 5, deletions: 4 },
        ],
        capped: false,
      },
      theme,
      onDone: () => {},
    });

    const short = component.renderViewport(80, 14);
    const tall = component.renderViewport(80, 28);
    expect(short).toHaveLength(14);
    expect(tall).toHaveLength(28);
    expect(short.join("\n")).toContain("esc close");
    expect(tall.join("\n")).toContain("? help");
    expect(tall.at(-1)).toContain("esc close");
    expect(tall.join("\n")).toContain("5 files changed");
    expect(tall.join("\n")).toContain("+15");
    expect(tall.join("\n")).toContain("-10");
    expect(tall.length).toBeGreaterThan(short.length);
  });

  it("keeps the board within narrow rows and gives mouse cancel the same safe result", () => {
    let keyboardResult: unknown = "pending";
    const keyboard = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [], capped: false },
      theme,
      onDone: (value) => {
        keyboardResult = value;
      },
    });
    keyboard.handleInput("\u001b");
    expect(keyboardResult).toBeUndefined();

    let pointerResult: unknown = "pending";
    const pointer = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [], capped: false },
      theme,
      onDone: (value) => {
        pointerResult = value;
      },
    });
    const regions: RenderedRegion[] = [];
    const lines = pointer.renderViewport(20, 8, pointerContext(regions));
    expect(lines).toHaveLength(8);
    for (const line of lines) expect(visibleWidth(line), line).toBeLessThanOrEqual(20);
    const cancel = regions.find((region) => region.id === "review-cancel-surface");
    expect(cancel).toEqual(expect.objectContaining({ clickOnly: true }));
    cancel?.handlePointer({ kind: "dismiss", column: 19, row: 7 });
    expect(pointerResult).toBeUndefined();
  });

  it("applies the shared review panel surface without changing semantic content", () => {
    const surfaced = new ReviewWorkspaceComponent({
      branches,
      overview: { files: [{ path: "src/a.ts", additions: 4, deletions: 2 }], capped: false },
      theme: { ...theme, surface: (text, width) => `p${width}:${text}` },
      onDone: () => {},
    });
    const view = surfaced.renderViewport(80, 20).join("\n");
    expect(view).toContain("p80:");
    expect(view).toContain("1 file changed");
    expect(view).toContain("git shortstat");
  });
});
