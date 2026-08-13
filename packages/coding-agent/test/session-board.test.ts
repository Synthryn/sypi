import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createSessionBoard,
  type SessionBoardAction,
} from "../src/modes/interactive/components/session-board.ts";
import { getSelectListTheme, initTheme } from "../src/modes/interactive/theme/theme.ts";

function regionsInto(regions: RenderedRegion[], rows = 0, columns = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + rows, column: region.column + columns });
    },
    offset: (moreRows: number, moreColumns = 0): RenderContext =>
      regionsInto(regions, rows + moreRows, columns + moreColumns),
  };
}

function infoLines(count = 12): string {
  return Array.from({ length: count }, (_, index) => `stat ${index + 1}`).join("\n");
}

describe("session board", () => {
  beforeEach(() => initTheme("dark"));

  it("keeps stats and both actions visible in a constrained viewport", () => {
    const board = createSessionBoard(infoLines(), getSelectListTheme(), () => {});
    const lines = board.renderViewport?.(80, 8) ?? [];
    const rendered = lines.join("\n");

    expect(lines).toHaveLength(8);
    expect(rendered).toContain("stat 1");
    expect(rendered).toContain("export");
    expect(rendered).toContain("import");
  });

  it("routes keyboard and pointer selection through the same actions", () => {
    const keyboard: Array<SessionBoardAction | undefined> = [];
    const keyboardBoard = createSessionBoard(infoLines(), getSelectListTheme(), (action) =>
      keyboard.push(action),
    );
    keyboardBoard.handleInput?.("\x1b[B");
    keyboardBoard.handleInput?.("\r");
    expect(keyboard).toEqual(["import"]);

    const pointer: Array<SessionBoardAction | undefined> = [];
    const pointerBoard = createSessionBoard(infoLines(), getSelectListTheme(), (action) =>
      pointer.push(action),
    );
    const regions: RenderedRegion[] = [];
    pointerBoard.renderViewport?.(80, 8, regionsInto(regions));
    regions
      .find((region) => region.id === "session-action-0")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(pointer).toEqual(["export"]);
  });

  it("scrolls stats without moving the pinned actions", () => {
    const board = createSessionBoard(infoLines(), getSelectListTheme(), () => {});
    const regions: RenderedRegion[] = [];
    board.renderViewport?.(60, 6, regionsInto(regions));
    regions
      .find((region) => region.id === "session-stats-scroll")
      ?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    expect(regions.some((region) => region.id === "session-stats-scroll-scrollbar")).toBe(true);

    const rendered = board.renderViewport?.(60, 6).join("\n") ?? "";
    expect(rendered).not.toContain("stat 1");
    expect(rendered).toContain("stat 2");
    expect(rendered).toContain("export");
    expect(rendered).toContain("import");
  });

  it("fits a 20-column terminal and closes safely", () => {
    const selected: Array<SessionBoardAction | undefined> = [];
    const board = createSessionBoard(infoLines(), getSelectListTheme(), (action) =>
      selected.push(action),
    );
    // The shared frame spends four border and two padding columns.
    const framedContentWidth = 20 - 6;
    const rendered = board.renderViewport?.(framedContentWidth, 8) ?? [];

    expect(rendered.every((line) => visibleWidth(line) <= framedContentWidth)).toBe(true);
    board.handleInput?.("\x1b");
    expect(selected).toEqual([undefined]);
  });
});
