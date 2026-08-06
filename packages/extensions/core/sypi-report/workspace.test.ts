import type { RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { visibleWidth } from "@synthryn/sypi-tui";
import {
  ReportWorkspaceComponent,
  type ReportWorkspaceTheme,
} from "@synthryn/sypi-coding-agent/extension-api";
import { describe, expect, it } from "vitest";

const theme: ReportWorkspaceTheme = {
  accent: (text) => text,
  muted: (text) => text,
  selected: (text) => text,
  warning: (text) => text,
};

function pointerContext(
  regions: RenderedRegion[],
  rowOffset: number = 0,
  columnOffset: number = 0,
): RenderContext {
  const context: RenderContext = {
    publish: (region) =>
      regions.push({
        ...region,
        column: region.column + columnOffset,
        row: region.row + rowOffset,
      }),
    offset: (rows, columns = 0) =>
      pointerContext(regions, rowOffset + rows, columnOffset + columns),
  };
  return context;
}

function ready(component: ReportWorkspaceComponent): void {
  component.handleInput("\t");
  for (const character of "focused editor") component.handleInput(character);
  component.handleInput("\t");
  for (const character of "it ignored Enter") component.handleInput(character);
  component.handleInput("\t");
  for (const character of "it sends message") component.handleInput(character);
  component.handleInput("\t");
  for (const character of "open board then press Enter") component.handleInput(character);
}

describe("report workspace", () => {
  it("uses responsive 20, 80, and 160-column projections", () => {
    const component = new ReportWorkspaceComponent({
      context: { platform: "darwin", model: "local/test", repository: "fixture@dev" },
      theme,
      onDone: () => {},
    });
    ready(component);
    const narrow = component.render(20).join("\n");
    const compact = component.render(80).join("\n");
    const wide = component.render(160).join("\n");
    expect(narrow).toContain("report / steps");
    expect(narrow).toContain("how can");
    expect(compact).toContain("editor");
    expect(compact).toContain("preview");
    expect(wide).toContain("fields");
    expect(wide).toContain("markdown preview");
    for (const width of [20, 80, 160]) {
      expect(component.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
    }
  });

  it("fits the modal body on a short viewport and keeps its pointer rows aligned", () => {
    const rows = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    Object.defineProperty(process.stdout, "rows", { value: 12, configurable: true });
    try {
      const component = new ReportWorkspaceComponent({
        context: { platform: "darwin" },
        theme,
        onDone: () => {},
      });
      ready(component);
      const regions: RenderedRegion[] = [];
      // 160 columns would take the wide layout on a tall terminal; 12 rows
      // leaves a 7-row modal body, so the drill-down has to win on height.
      const lines = component.render(160, pointerContext(regions));
      expect(lines[0]).toContain("report / steps");
      expect(lines.length).toBeLessThanOrEqual(7);
      const field = regions.find((region) => region.id === "report-field:steps");
      expect(field).toBeDefined();
      expect(lines[field?.row ?? -1]).toContain("steps:");
      const cancel = regions.find((region) => region.id === "report-action:cancel");
      expect(lines[cancel?.row ?? -1]).toContain("cancel (esc)");
    } finally {
      if (rows === undefined) delete (process.stdout as { rows?: number }).rows;
      else Object.defineProperty(process.stdout, "rows", rows);
    }
  });

  it("routes pointer and keyboard context choices through one draft state", () => {
    const keyboardResults: unknown[] = [];
    const keyboard = new ReportWorkspaceComponent({
      context: { platform: "darwin" },
      theme,
      onDone: (draft) => keyboardResults.push(draft),
    });
    ready(keyboard);
    keyboard.handleInput("\t");
    keyboard.handleInput("\t");
    keyboard.handleInput(" ");
    keyboard.handleInput("\u0013"); // ctrl-s saves (enter moves to the next field)

    const pointerResults: unknown[] = [];
    const pointer = new ReportWorkspaceComponent({
      context: { platform: "darwin" },
      theme,
      onDone: (draft) => pointerResults.push(draft),
    });
    ready(pointer);
    const regions: RenderedRegion[] = [];
    pointer.render(160, pointerContext(regions));
    regions
      .find((region) => region.id === "report-field:context")
      ?.handlePointer({
        kind: "activate",
        column: 1,
        row: 1,
      });
    pointer.handleInput("\u0013");

    expect(keyboardResults).toEqual(pointerResults);
    expect(keyboardResults).toEqual([
      expect.objectContaining({ title: "focused editor", context: { platform: "darwin" } }),
    ]);
  });

  it("toggles the context row the cursor is on, skipping keys the host omitted", () => {
    const results: unknown[] = [];
    const component = new ReportWorkspaceComponent({
      context: { platform: "darwin", model: "local/test" },
      theme,
      onDone: (draft) => results.push(draft),
    });
    ready(component);
    component.handleInput("\t");
    component.handleInput("\t");
    component.handleInput(" ");
    component.handleInput("j");
    component.handleInput(" ");
    component.handleInput("\u0013");
    expect(results).toEqual([
      expect.objectContaining({ context: { platform: "darwin", model: "local/test" } }),
    ]);
  });

  it("enter advances to the next field instead of saving", () => {
    const results: unknown[] = [];
    const component = new ReportWorkspaceComponent({
      context: {},
      theme,
      onDone: (draft) => results.push(draft),
    });
    component.handleInput("\t"); // title
    for (const character of "typing a title") component.handleInput(character);
    component.handleInput("\r"); // enter: next field, never a save
    expect(results).toEqual([]);
    expect(component.render(80).join("\n")).toContain("observed:");
  });

  it("offers matching keyboard and pointer preview, submit, and cancel paths", () => {
    for (const width of [20, 80, 160]) {
      const keyboardResults: unknown[] = [];
      const keyboard = new ReportWorkspaceComponent({
        context: { platform: "darwin" },
        theme,
        onDone: (draft) => keyboardResults.push(draft),
      });
      ready(keyboard);
      keyboard.handleInput("\u0010");
      expect(keyboard.render(width).join("\n")).toContain("preview is ready");
      keyboard.handleInput("\u0013"); // ctrl-s saves; enter moves to the next field

      const pointerResults: unknown[] = [];
      const pointer = new ReportWorkspaceComponent({
        context: { platform: "darwin" },
        theme,
        onDone: (draft) => pointerResults.push(draft),
      });
      ready(pointer);
      const regions: RenderedRegion[] = [];
      pointer.render(width, pointerContext(regions));
      regions
        .find((region) => region.id === "report-action:preview")
        ?.handlePointer({
          kind: "activate",
          column: 1,
          row: 1,
        });
      expect(pointer.render(width).join("\n")).toContain("preview is ready");
      regions
        .find((region) => region.id === "report-action:submit")
        ?.handlePointer({
          kind: "activate",
          column: 1,
          row: 1,
        });

      expect(pointerResults).toEqual(keyboardResults);

      const keyboardCancel: unknown[] = [];
      const cancelByKeyboard = new ReportWorkspaceComponent({
        context: {},
        theme,
        onDone: (draft) => keyboardCancel.push(draft),
      });
      cancelByKeyboard.handleInput("\u001b");

      const pointerCancel: unknown[] = [];
      const cancelByPointer = new ReportWorkspaceComponent({
        context: {},
        theme,
        onDone: (draft) => pointerCancel.push(draft),
      });
      const cancelRegions: RenderedRegion[] = [];
      cancelByPointer.render(width, pointerContext(cancelRegions));
      cancelRegions
        .find((region) => region.id === "report-action:cancel")
        ?.handlePointer({
          kind: "activate",
          column: 1,
          row: 1,
        });
      expect(pointerCancel).toEqual(keyboardCancel);
    }
  });

  it("keeps keyboard and pointer selection aligned for issue choices", () => {
    const keyboard = new ReportWorkspaceComponent({ context: {}, theme, onDone: () => {} });
    keyboard.handleInput("\u001b[B");
    keyboard.handleInput("\t");
    keyboard.handleInput("\t");
    keyboard.handleInput("\t");
    keyboard.handleInput("\t");
    keyboard.handleInput("\t");
    keyboard.handleInput("\u001b[B");

    const pointer = new ReportWorkspaceComponent({ context: {}, theme, onDone: () => {} });
    const regions: RenderedRegion[] = [];
    pointer.render(160, pointerContext(regions));
    regions
      .find((region) => region.id === "report-field:kind")
      ?.handlePointer({
        kind: "activate",
        column: 1,
        row: 1,
      });
    regions
      .find((region) => region.id === "report-field:impact")
      ?.handlePointer({
        kind: "activate",
        column: 1,
        row: 1,
      });

    expect(pointer.render(160)).toEqual(keyboard.render(160));
  });

  it("publishes pointer regions at the shared column-layout offsets", () => {
    const component = new ReportWorkspaceComponent({
      context: { platform: "darwin" },
      theme,
      onDone: () => {},
    });
    const regions: RenderedRegion[] = [];
    component.render(160, pointerContext(regions));
    const contextRegions = regions.filter((region) => region.id === "report-field:context");
    expect(contextRegions.map((region) => [region.column, region.row])).toEqual([
      [0, 8],
      [26, 8],
    ]);
  });

  it("rejects blank drafts and likely credentials without exporting them", () => {
    const results: unknown[] = [];
    const component = new ReportWorkspaceComponent({
      context: {},
      theme,
      onDone: (draft) => results.push(draft),
    });
    component.handleInput("\u0013"); // ctrl-s on a blank draft: validation message
    expect(component.render(80).join("\n")).toContain("title: write specific detail");
    ready(component);
    component.handleInput("\t");
    component.handleInput("\t");
    component.handleInput("\t");
    component.handleInput("\t");
    for (const character of " api_key=abcdefghijklmnop") component.handleInput(character);
    component.handleInput("\u0010");
    expect(component.render(80).join("\n")).toContain("remove likely credential");
    component.handleInput("\u0013");
    expect(component.render(80).join("\n")).toContain("remove likely credential");
    expect(results).toEqual([]);
  });

  it("cancels through escape and pointer dismissal", () => {
    const results: unknown[] = [];
    const component = new ReportWorkspaceComponent({
      context: {},
      theme,
      onDone: (draft) => results.push(draft),
    });
    expect(component.inputLayer.pointerPolicy).toBe("full");
    component.inputLayer.handleInput({ type: "key", data: "\u001b" });
    const regions: RenderedRegion[] = [];
    component.render(160, pointerContext(regions));
    regions
      .find((region) => region.id === "report-field:kind")
      ?.handlePointer({
        kind: "dismiss",
        column: 1,
        row: 1,
      });
    expect(results).toEqual([undefined, undefined]);
  });
});
