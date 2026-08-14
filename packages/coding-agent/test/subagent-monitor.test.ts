import {
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
  createSubagentMonitor,
  renderSubagentMonitorDetail,
  type SubagentMonitorDeps,
  type SubagentMonitorRecord,
} from "../src/index.ts";

const fg = (_color: string, text: string): string => text;
const theme: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

function record(over: Partial<SubagentMonitorRecord> = {}): SubagentMonitorRecord {
  return {
    id: "agent-1",
    name: "reviewer",
    task: "check monitor parity",
    status: "running",
    startedAt: 0,
    ...over,
  };
}

function monitor(records: readonly SubagentMonitorRecord[]) {
  const state = new Map(records.map((item) => [item.id, item]));
  const cancelled: string[] = [];
  const deps: SubagentMonitorDeps = {
    records,
    status: (id) => state.get(id),
    now: () => 2_000,
    cancel: (id) => cancelled.push(id),
    fg,
    listTheme: theme,
    requestRender: () => {},
    done: () => {},
  };
  return { component: createSubagentMonitor(deps), cancelled };
}

describe("package subagent monitor", () => {
  it("renders active context with an actionable empty state", () => {
    const active = monitor([record()]);
    expect(active.component.render(80).join("\n")).toContain("check monitor parity");
    active.component.dispose();
    const empty = monitor([]);
    expect(empty.component.render(80).join("\n")).toContain("start background work from /agents");
    empty.component.dispose();
  });

  it('resolves `q` as close — the hint advertises "q/esc close"', () => {
    let closed = false;
    const records = [record()];
    const state = new Map(records.map((item) => [item.id, item]));
    const component = createSubagentMonitor({
      records,
      status: (id) => state.get(id),
      now: () => 2_000,
      cancel: () => {},
      fg,
      listTheme: theme,
      requestRender: () => {},
      done: () => {
        closed = true;
      },
    });
    expect(component.render(80).join("\n")).toContain("q/esc close");
    component.handleInput?.("q");
    expect(closed).toBe(true);
    component.dispose();
  });

  it("uses equal keyboard and pointer drill-in paths", () => {
    const records = [
      record({ id: "a", name: "alpha", result: "alpha output" }),
      record({ id: "b", name: "bravo", result: "bravo output" }),
    ];
    const keyboard = monitor(records);
    keyboard.component.handleInput?.("\u001b[B");
    keyboard.component.handleInput?.("\r");
    expect(keyboard.component.render(80).join("\n")).toContain("bravo output");
    keyboard.component.dispose();

    const pointer = monitor(records);
    pointer.component.mouseTarget.activate(1);
    expect(pointer.component.render(80).join("\n")).toContain("bravo output");
    pointer.component.dispose();
  });

  it("uses equal keyboard and pointer selection before drill-in", () => {
    const records = [record({ id: "a", name: "alpha" }), record({ id: "b", name: "bravo" })];
    const keyboard = monitor(records);
    keyboard.component.handleInput?.("\u001b[B");
    expect(keyboard.component.render(80).join("\n")).toContain("bravo");
    keyboard.component.dispose();

    const pointer = monitor(records);
    pointer.component.mouseTarget.hover(1);
    expect(pointer.component.render(80).join("\n")).toContain("bravo");
    pointer.component.dispose();
  });

  it("uses equal keyboard and pointer actions for workspace reorder and rename", async () => {
    const records = [record({ id: "a", name: "alpha" }), record({ id: "b", name: "bravo" })];
    const state = new Map(records.map((item) => [item.id, item]));
    const moves: Array<[string, -1 | 1]> = [];
    const renamed: string[] = [];
    const component = createSubagentMonitor({
      records,
      status: (id) => state.get(id),
      now: () => 2_000,
      cancel: () => {},
      reorder: (id, direction) => {
        moves.push([id, direction]);
        return { ok: true };
      },
      rename: async (id) => {
        renamed.push(id);
        const current = state.get(id);
        if (current !== undefined) state.set(id, { ...current, name: "renamed" });
        return { ok: true };
      },
      fg,
      listTheme: theme,
      requestRender: () => {},
      done: () => {},
    });
    component.handleInput?.("\u001b[1;2B");
    component.handleInput?.("r");
    await Promise.resolve();
    expect(moves).toEqual([["a", 1]]);
    expect(renamed).toEqual(["a"]);
    expect(component.render(80).join("\n")).toContain("renamed");
    const upRow = component.render(80).findIndex((line) => line.includes("move up"));
    const renameRow = component.render(80).findIndex((line) => line.includes("r rename"));
    component.mouseTarget.activate(component.mouseTarget.hitTest(upRow) ?? 0);
    component.mouseTarget.activate(component.mouseTarget.hitTest(renameRow) ?? 0);
    await Promise.resolve();
    expect(moves).toEqual([
      ["a", 1],
      ["a", -1],
    ]);
    expect(renamed).toEqual(["a", "a"]);
    component.dispose();
  });

  it("cancels only live work", () => {
    const running = monitor([record({ id: "live" })]);
    running.component.handleInput?.("x");
    expect(running.cancelled).toEqual(["live"]);
    running.component.dispose();
    const done = monitor([record({ id: "done", status: "done" })]);
    done.component.handleInput?.("x");
    expect(done.cancelled).toEqual([]);
    done.component.dispose();
  });

  it("exposes every rendered monitor action to pointer and keyboard alike", async () => {
    const stopped: string[] = [];
    const records = [record({ id: "live" }), record({ id: "done", status: "done" })];
    const state = new Map(records.map((item) => [item.id, item]));
    const merged: string[] = [];
    const pruned: string[] = [];
    const component = createSubagentMonitor({
      records,
      status: (id) => state.get(id),
      now: () => 2_000,
      cancel: (id) => stopped.push(id),
      merge: async (id) => {
        merged.push(id);
        return { ok: true };
      },
      prune: async (id) => {
        pruned.push(id);
        return { ok: true };
      },
      fg,
      listTheme: theme,
      requestRender: () => {},
      done: () => {},
    });
    const stopRow = component.render(80).findIndex((line) => line.includes("x stop"));
    expect(component.mouseTarget.hitTest(stopRow)).toBeLessThan(0);
    component.mouseTarget.activate(component.mouseTarget.hitTest(stopRow) ?? 0);
    expect(stopped).toEqual(["live"]);

    component.handleInput?.("\u001b[B");
    const rendered = component.render(80);
    const mergeRow = rendered.findIndex((line) => line.includes("m merge"));
    const pruneRow = rendered.findIndex((line) => line.includes("p prune"));
    component.mouseTarget.activate(component.mouseTarget.hitTest(mergeRow) ?? 0);
    component.mouseTarget.activate(component.mouseTarget.hitTest(pruneRow) ?? 0);
    await Promise.resolve();
    expect(merged).toEqual(["done"]);
    expect(pruned).toEqual(["done"]);
    component.dispose();

    const keyboardStopped: string[] = [];
    const keyboardMerged: string[] = [];
    const keyboardPruned: string[] = [];
    const keyboard = createSubagentMonitor({
      records,
      status: (id) => state.get(id),
      now: () => 2_000,
      cancel: (id) => keyboardStopped.push(id),
      merge: async (id) => {
        keyboardMerged.push(id);
        return { ok: true };
      },
      prune: async (id) => {
        keyboardPruned.push(id);
        return { ok: true };
      },
      fg,
      listTheme: theme,
      requestRender: () => {},
      done: () => {},
    });
    keyboard.handleInput?.("x");
    keyboard.handleInput?.("\u001b[B");
    keyboard.handleInput?.("m");
    keyboard.handleInput?.("p");
    await Promise.resolve();
    expect(keyboardStopped).toEqual(["live"]);
    expect(keyboardMerged).toEqual(["done"]);
    expect(keyboardPruned).toEqual(["done"]);
    keyboard.dispose();
  });

  it("publishes native pointer regions for list actions and output", async () => {
    const merged: string[] = [];
    const component = createSubagentMonitor({
      records: [record({ id: "done", status: "done", result: "first\nsecond" })],
      status: () => record({ id: "done", status: "done", result: "first\nsecond" }),
      now: () => 2_000,
      cancel: () => {},
      merge: async (id) => {
        merged.push(id);
        return { ok: true };
      },
      fg,
      listTheme: theme,
      requestRender: () => {},
      done: () => {},
    });
    const regions: RenderedRegion[] = [];
    const context = {
      publish: (region: RenderedRegion): void => {
        regions.push(region);
      },
      offset: (): never => {
        throw new Error("unused");
      },
    };
    component.render(80, context as never);
    expect(regions.map((region) => region.id)).toContain("table-row-0");
    regions
      .find((region) => region.id === "subagent-monitor--2")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await Promise.resolve();
    expect(merged).toEqual(["done"]);

    component.handleInput?.("\r");
    regions.length = 0;
    component.render(80, context as never);
    expect(regions.map((region) => region.id)).toEqual(
      expect.arrayContaining(["subagent-monitor-output", "subagent-monitor-back"]),
    );
    expect(regions.find((region) => region.id === "subagent-monitor-output")).toEqual(
      expect.objectContaining({ activateOnRelease: true }),
    );
    expect(regions.find((region) => region.id === "subagent-monitor-back")).toEqual(
      expect.objectContaining({ clickOnly: true }),
    );
    regions
      .find((region) => region.id === "subagent-monitor-back")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(component.render(80).join("\n")).toContain("check monitor parity");
    component.dispose();
  });

  it("lets a pointer leave output through the same back action as escape", () => {
    const component = monitor([record({ result: "output" })]).component;
    component.handleInput?.("\r");
    const backRow = component.render(80).findIndex((line) => line.includes("esc back"));
    component.mouseTarget.activate(component.mouseTarget.hitTest(backRow) ?? 0);
    expect(component.render(80).join("\n")).toContain("check monitor parity");
    component.dispose();
  });

  it("keeps output open when its scrollable body is clicked", () => {
    const component = monitor([record({ result: "first line\nsecond line" })]).component;
    component.handleInput?.("\r");
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region): void => {
        regions.push(region);
      },
      offset: () => context,
    };

    component.render(80, context);
    regions
      .find((region) => region.id === "subagent-monitor-output")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    expect(component.render(80).join("\n")).toContain("actions · esc back");

    regions.length = 0;
    component.render(80, context);
    regions
      .find((region) => region.id === "subagent-monitor-back")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    expect(component.render(80).join("\n")).toContain("q/esc close");
    component.dispose();
  });

  it("reports a rejecting merge instead of leaving the notice stuck on the in-progress state", async () => {
    const component = createSubagentMonitor({
      records: [record({ id: "done", status: "done" })],
      status: () => record({ id: "done", status: "done" }),
      now: () => 2_000,
      cancel: () => {},
      merge: async () => {
        throw new Error("worktree locked");
      },
      fg,
      listTheme: theme,
      requestRender: () => {},
      done: () => {},
    });

    const mergeRow = component.render(80).findIndex((line) => line.includes("m merge"));
    component.mouseTarget.activate(component.mouseTarget.hitTest(mergeRow) ?? 0);
    expect(component.render(80).join("\n")).toContain("merge…");

    await Promise.resolve();
    await Promise.resolve();

    expect(component.render(80).join("\n")).toContain("merge failed: worktree locked");
    component.dispose();
  });

  it("keeps details bounded to latest activity", () => {
    const tail = Array.from({ length: 12 }, (_, index) => `step ${index}`);
    const output = renderSubagentMonitorDetail(record({ tail }), 0, fg).join("\n");
    expect(output).toContain("step 11");
    expect(output).not.toContain("step 0");
  });

  it("keeps table, detail, async notice, and output lines within narrow widths", async () => {
    const component = createSubagentMonitor({
      records: [record({ id: "done", status: "done", result: "a very long output line" })],
      status: () => record({ id: "done", status: "done", result: "a very long output line" }),
      now: () => 2_000,
      cancel: () => {},
      merge: async () => ({ ok: true }),
      fg,
      listTheme: theme,
      requestRender: () => {},
      done: () => {},
    });

    component.handleInput?.("m");
    await Promise.resolve();
    for (const width of [20, 8, 1]) {
      expect(component.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
    }

    component.handleInput?.("\r");
    for (const width of [20, 8, 1]) {
      expect(component.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
    }
    component.dispose();
  });

  it("respects the host viewport height and keeps the legend visible", () => {
    const component = monitor([
      record({ id: "a", name: "alpha" }),
      record({ id: "b", name: "bravo" }),
      record({ id: "c", name: "charlie" }),
    ]).component;
    const lines = component.renderViewport?.(40, 4) ?? [];
    expect(lines).toHaveLength(4);
    expect(lines[3]).toContain("q/esc");
    expect(lines.every((line) => visibleWidth(line) <= 40)).toBe(true);

    component.handleInput?.("\r");
    const output = component.renderViewport?.(40, 3) ?? [];
    expect(output).toHaveLength(3);
    expect(output.join("\n")).toContain("esc back");
    component.dispose();
  });
});
