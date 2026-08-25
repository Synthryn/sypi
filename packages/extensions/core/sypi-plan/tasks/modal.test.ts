import { TUI, type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { RecordingTerminal } from "../../../../tui/test/recording-terminal.ts";
import type { TaskDoc } from "./frontmatter.ts";
import { createTaskModal } from "./modal.ts";

function task(body: string): TaskDoc {
  return {
    meta: {
      id: "T-010",
      title: "Long body",
      status: "doing",
      assignee: "jarod",
      priority: "medium",
      tags: ["ui"],
      depends_on: [],
      created_at: "2026-08-13",
      updated_at: "2026-08-13",
    },
    body,
  };
}

function contextInto(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: region.row + rowOffset,
        column: region.column + columnOffset,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      contextInto(regions, rowOffset + rows, columnOffset + columns),
  };
}

describe("task detail modal body", () => {
  it("shares keyboard and pointer scrolling without losing action rows", () => {
    const originalRows = process.stdout.rows;
    try {
      process.stdout.rows = 24;
      const requestRender = vi.fn<() => void>();
      const results: Array<{ readonly kind: "edit" | "move" | "assign" } | undefined> = [];
      const modal = createTaskModal(
        task(Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n")),
        [],
        (result) => results.push(result),
        (_color, text) => text,
        { requestRender },
      );
      const regions: RenderedRegion[] = [];
      const before = modal.render(40, contextInto(regions));
      const body = regions.find((region) => region.id === "task-modal-body");

      expect(before.join("\n")).toContain("line 1");
      expect(body).toBeDefined();
      body?.handlePointer({ kind: "scroll", delta: 1, column: 0, row: 0 });
      expect(requestRender).toHaveBeenCalledOnce();
      const afterPointer = modal.render(40);
      expect(afterPointer.join("\n")).toContain("line 2");
      expect(afterPointer).toHaveLength(before.length);

      modal.handleInput?.("j");
      expect(requestRender).toHaveBeenCalledTimes(2);
      expect(modal.render(40).join("\n")).toContain("line 3");
      expect(modal.render(40).join("\n")).toContain("e edit  m move  a assign");
      expect(modal.render(40).every((line) => visibleWidth(line) <= 40)).toBe(true);

      regions
        .find((region) => region.id === "task-modal-edit")
        ?.handlePointer({ kind: "activate", column: 0, row: 0 });
      expect(results).toEqual([{ kind: "edit" }]);
    } finally {
      process.stdout.rows = originalRows;
    }
  });

  it("defers action clicks until release while keeping the body wheel-only", async () => {
    const results: Array<{ readonly kind: "edit" | "move" | "assign" } | undefined> = [];
    const modal = createTaskModal(
      task(Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n")),
      [],
      (result) => results.push(result),
      (_color, text) => text,
    );
    const regions: RenderedRegion[] = [];
    modal.renderViewport?.(40, 20, contextInto(regions));

    const body = regions.find((region) => region.id === "task-modal-body");
    const actionRegions = regions.filter((region) => region.id.startsWith("task-modal-"));
    const edit = regions.find((region) => region.id === "task-modal-edit");
    expect(body?.wheelOnly).toBe(true);
    expect(actionRegions).toHaveLength(4);
    expect(actionRegions.filter((region) => region.id !== "task-modal-body")).toHaveLength(3);
    expect(
      actionRegions
        .filter((region) => region.id !== "task-modal-body")
        .every((region) => region.clickOnly),
    ).toBe(true);
    expect(edit).toBeDefined();

    const terminal = new RecordingTerminal(40, 20);
    const tui = new TUI(terminal);
    tui.addChild(modal);
    tui.setFocus(modal);
    tui.start();
    try {
      await tui.waitForRenderForTest();
      const column = (edit?.column ?? 0) + 1;
      const row = (edit?.row ?? 0) + 1;
      terminal.sendInput(`\x1b[<0;${column};${row}M`);
      expect(results).toEqual([]);
      terminal.sendInput(`\x1b[<0;${column};${row}m`);
      expect(results).toEqual([{ kind: "edit" }]);
    } finally {
      tui.stop();
    }
  });

  it("keeps empty descriptions and cancellation deterministic", () => {
    const results: Array<{ readonly kind: "edit" | "move" | "assign" } | undefined> = [];
    const modal = createTaskModal(
      task(""),
      ["T-001"],
      (result) => results.push(result),
      (_color, text) => text,
    );

    const output = modal.render(20).join("\n");
    expect(output).toContain("(no description)");
    expect(output).toContain("blocked by: T-001");
    modal.cancelClaim?.settle({ kind: "keyboard", data: "q" });
    modal.cancelClaim?.settle({ kind: "keyboard", data: "q" });
    expect(results).toEqual([undefined]);
  });

  it("honors the supplied viewport rows so actions stay reachable", () => {
    const modal = createTaskModal(
      task(Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n")),
      [],
      () => {},
      (_color, text) => text,
    );
    const regions: RenderedRegion[] = [];
    const lines = modal.renderViewport?.(40, 12, contextInto(regions)) ?? [];

    expect(lines).toHaveLength(12);
    expect(lines.at(-1)).toContain("e edit");
    expect(regions.find((region) => region.id === "task-modal-edit")?.row).toBe(11);
  });
});
