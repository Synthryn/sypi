import { existsSync } from "node:fs";
import type {
  RenderContext,
  RenderedRegion,
  SelectItem,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { TUI } from "../../tui/src/tui.ts";
import { RecordingTerminal } from "../../tui/test/recording-terminal.ts";
import {
  ARCHIVED_REPORTS_HINT,
  buildReportBoardRows,
  createReportBoard,
  DELETE_REPORT_HINT,
  OPEN_REPORTS_HINT,
  reportAge,
  type ReportBoardAction,
} from "../src/modes/interactive/components/report-board.ts";

const theme: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

const items: SelectItem[] = [
  { value: "id-1", label: "first", description: "detail" },
  { value: "id-2", label: "second", description: "detail" },
];

describe("report board", () => {
  it("has no root-extension board carrier", () => {
    expect(existsSync(new URL("../../../extensions/sypi-report/board.ts", import.meta.url))).toBe(
      false,
    );
  });

  it("routes the complete open-view keyboard contract", () => {
    const results: Array<ReportBoardAction | undefined> = [];
    const board = createReportBoard(items, theme, false, (result) => results.push(result));
    expect(board.render(160).at(-1)).toBe(OPEN_REPORTS_HINT);
    board.handleInput?.("y");
    board.handleInput?.("c");
    board.handleInput?.("n");
    board.handleInput?.("d");
    board.handleInput?.("y");
    board.handleInput?.("a");
    board.handleInput?.("\r");
    board.handleInput?.("\u001b");
    expect(results).toEqual([
      { kind: "copy" },
      { kind: "copy" },
      { kind: "new" },
      { kind: "delete", id: "id-1" },
      { kind: "toggle" },
      { kind: "view", id: "id-1" },
      undefined,
    ]);
  });

  it("advertises and settles pointer dismissal", () => {
    for (const archivedView of [false, true]) {
      const results: Array<ReportBoardAction | undefined> = [];
      const board = createReportBoard(items, theme, archivedView, (result) => results.push(result));
      expect(board.legend()).toContain("click outside close");
      board.cancelClaim.settle({ kind: "pointer", data: "mouse", column: 0, row: 0 });
      expect(results).toEqual([undefined]);
    }
  });

  it("uses outside dismissal to leave delete confirmation safely", () => {
    const results: Array<ReportBoardAction | undefined> = [];
    const board = createReportBoard(items, theme, false, (result) => results.push(result));

    board.handleInput?.("d");
    expect(board.legend()).toContain("click outside keep");
    board.cancelClaim.settle({ kind: "pointer", data: "mouse", column: 0, row: 0 });

    expect(results).toEqual([]);
    expect(board.legend()).toContain("click outside close");
    board.cancelClaim.settle({ kind: "pointer", data: "mouse", column: 0, row: 0 });
    expect(results).toEqual([undefined]);
  });

  it("settles an outside click through the mounted overlay", async () => {
    const terminal = new RecordingTerminal(40, 12);
    const tui = new TUI(terminal);
    const results: Array<ReportBoardAction | undefined> = [];
    const board = createReportBoard(items, theme, false, (result) => results.push(result), true);
    tui.start();
    const handle = tui.showOverlay(board, { row: 0, col: 0, width: 40 });
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<0;40;12M");

    expect(results).toEqual([undefined]);
    handle.hide();
    tui.stop();
  });

  it("forwards pointer selection and exposes only safe confirmation actions while armed", () => {
    const results: Array<ReportBoardAction | undefined> = [];
    const board = createReportBoard(items, theme, false, (result) => results.push(result));
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    board.render(100, context);
    expect(board.pointerPolicy).toBe("full");
    regions[1]?.handlePointer({
      kind: "activate",
      column: 0,
      row: 0,
    });
    expect(results).toEqual([{ kind: "view", id: "id-2" }]);

    board.handleInput?.("d");
    expect(board.pointerPolicy).toBe("click-only");
    const armedRegions: RenderedRegion[] = [];
    const armedContext: RenderContext = {
      publish: (region) => armedRegions.push(region),
      offset: () => armedContext,
    };
    board.render(100, armedContext);
    expect(armedRegions.map((region) => region.id)).toEqual([
      "report-delete-confirm",
      "report-delete-keep",
    ]);
    armedRegions[1]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(board.pointerPolicy).toBe("full");

    board.handleInput?.("d");
    armedRegions.length = 0;
    board.render(100, armedContext);
    armedRegions[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(results).toEqual([
      { kind: "view", id: "id-2" },
      { kind: "delete", id: "id-2" },
    ]);
  });

  it("keeps delete confirmation actions visible and reachable when narrow", () => {
    for (const width of [20, 19, 10]) {
      const board = createReportBoard(items, theme, false, () => {});
      const regions: RenderedRegion[] = [];
      const context: RenderContext = {
        publish: (region): void => {
          regions.push(region);
        },
        offset: () => context,
      };

      board.handleInput?.("d");
      const lines = board.render(width, context);
      const confirm = regions.find((region) => region.id === "report-delete-confirm");
      const keep = regions.find((region) => region.id === "report-delete-keep");
      if (confirm === undefined || keep === undefined) throw new Error("expected delete actions");

      expect(lines.join("\n")).toContain("[ delete ]");
      expect(lines.join("\n")).toContain("[ keep ]");
      expect(confirm.column).toBeGreaterThanOrEqual(0);
      expect(confirm.column + (confirm.width ?? 0)).toBeLessThanOrEqual(width);
      expect(keep.column).toBeGreaterThanOrEqual(0);
      expect(keep.column + (keep.width ?? 0)).toBeLessThanOrEqual(width);
      keep.handlePointer({ kind: "activate", column: 0, row: 0 });
      expect(board.pointerPolicy).toBe("full");
    }
  });

  it("limits the archived view to view, delete, toggle, and close", () => {
    const results: Array<ReportBoardAction | undefined> = [];
    const board = createReportBoard(items, theme, true, (result) => results.push(result));
    expect(board.render(160).at(-1)).toBe(ARCHIVED_REPORTS_HINT);
    board.handleInput?.("y");
    board.handleInput?.("c");
    board.handleInput?.("n");
    board.handleInput?.("d");
    board.handleInput?.("y");
    board.handleInput?.("a");
    expect(results).toEqual([{ kind: "delete", id: "id-1" }, { kind: "toggle" }]);
  });

  it("keeps both empty report views actionable", () => {
    const open = createReportBoard([], theme, false, () => {});
    const archived = createReportBoard([], theme, true, () => {});

    expect(open.render(40).join("\n")).toContain("no open reports");
    expect(open.render(160).at(-1)).toBe(OPEN_REPORTS_HINT);
    expect(archived.render(40).join("\n")).toContain("no archived reports");
    expect(archived.render(160).at(-1)).toBe(ARCHIVED_REPORTS_HINT);
  });

  it("arms delete behind a confirm and keeps the report on every other key", () => {
    for (const cancelKey of ["n", "q", "\u001b"]) {
      const results: Array<ReportBoardAction | undefined> = [];
      const board = createReportBoard(items, theme, false, (result) => results.push(result));
      board.handleInput?.("d");
      expect(board.legend()).toBe(DELETE_REPORT_HINT);
      expect(board.render(160)).toContain('delete "first"?');
      board.handleInput?.(cancelKey);
      expect(results).toEqual([]);
      expect(board.legend()).toBe(OPEN_REPORTS_HINT);
      expect(board.render(160).at(-1)).toBe(OPEN_REPORTS_HINT);
    }
  });

  it("deletes only after the armed row is confirmed with y", () => {
    const results: Array<ReportBoardAction | undefined> = [];
    const board = createReportBoard(items, theme, false, (result) => results.push(result));
    board.handleInput?.("d");
    board.handleInput?.("j");
    board.handleInput?.("a");
    expect(results).toEqual([]);
    board.handleInput?.("y");
    expect(results).toEqual([{ kind: "delete", id: "id-1" }]);
    expect(board.legend()).toBe(OPEN_REPORTS_HINT);
  });

  it("builds bounded rows for legacy and structured reports", () => {
    const now = 172_800_000;
    const rows = buildReportBoardRows(
      [
        {
          id: "legacy",
          createdAt: now - 120_000,
          text: "y".repeat(100),
          cwd: "/deep/path/project",
        },
        {
          version: 2,
          id: "structured",
          createdAt: now,
          kind: "bug",
          title: "focus is lost",
          observed: "focus moves",
          expected: "focus stays",
          steps: "open the board",
          impact: "degraded",
        },
      ],
      now,
    );
    expect(rows[0]?.description).toBe("2m · project");
    expect(rows[0]?.label.length).toBeLessThanOrEqual(60);
    expect(rows[0]?.label.endsWith("…")).toBe(true);
    expect(rows[1]).toMatchObject({
      label: "focus is lost",
      description: "now · structured draft · bug",
    });
  });

  it("buckets relative age without future underflow", () => {
    expect(reportAge(10_000, 20_000)).toBe("now");
    expect(reportAge(120_000, 0)).toBe("2m");
    expect(reportAge(7_200_000, 0)).toBe("2h");
    expect(reportAge(172_800_000, 0)).toBe("2d");
  });
});
