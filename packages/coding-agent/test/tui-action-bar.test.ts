import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  ActionBar,
  type ActionBarAction,
  type ActionBarInvocation,
  ActionList,
  type ResolvedActionBarAction,
} from "../src/core/tui/action-bar.ts";

interface State {
  readonly canDelete: boolean;
  readonly pending: number;
}

type Action = "refresh" | "delete" | "apply";

function regionsInto(regions: RenderedRegion[], rows = 0, columns = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + rows, column: region.column + columns });
    },
    offset: (moreRows: number, moreColumns = 0): RenderContext =>
      regionsInto(regions, rows + moreRows, columns + moreColumns),
  };
}

function actions(): readonly ActionBarAction<Action, State>[] {
  return [
    { id: "refresh", value: "refresh", keys: ["r"], label: "refresh" },
    {
      id: "delete",
      value: "delete",
      keys: ["d"],
      label: (state) => `delete ${state.pending}`,
      enabled: (state) => state.canDelete,
    },
    {
      id: "apply",
      value: "apply",
      keys: ["a"],
      keyHint: "a",
      label: "apply a deliberately long pending configuration",
      disabled: (state) => state.pending === 0,
    },
  ];
}

describe("core/tui ActionBar", () => {
  it("activates typed actions without owning caller state", () => {
    let state: State = { canDelete: false, pending: 2 };
    const onAction = vi.fn<(invocation: ActionBarInvocation<Action, State>) => void>();
    const bar = new ActionBar({
      actions: actions(),
      getState: () => state,
      onAction,
      onCancel: vi.fn<() => void>(),
    });

    expect(bar.handleInput("d")).toBe("disabled");
    expect(onAction).not.toHaveBeenCalled();
    expect(bar.render(80).join("\n")).toContain("delete 2 (disabled)");

    state = { canDelete: true, pending: 3 };
    expect(bar.handleInput("d")).toBe("activated");
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        value: "delete",
        index: 1,
        state,
        label: "delete 3",
        enabled: true,
        source: "keyboard",
      }),
    );
  });

  it("moves focus with universal keys and activates the focused row", () => {
    const onAction = vi.fn<(invocation: ActionBarInvocation<Action, State>) => void>();
    const onFocusChange = vi.fn<(action: ResolvedActionBarAction<Action, State>) => void>();
    const bar = new ActionBar({
      actions: actions(),
      getState: () => ({ canDelete: true, pending: 1 }),
      onAction,
      onCancel: vi.fn<() => void>(),
      onFocusChange,
    });

    expect(bar.handleInput("\t")).toBe("moved");
    expect(bar.handleInput("\u001b[C")).toBe("moved");
    expect(bar.handleInput("\r")).toBe("activated");
    expect(onAction.mock.lastCall?.[0].value).toBe("apply");
    expect(onFocusChange).toHaveBeenCalledTimes(2);
    expect(bar.handleInput("unbound")).toBe("ignored");
  });

  it("publishes wrapped pointer regions with hover, scroll, click, and dismiss parity", () => {
    const onAction = vi.fn<(invocation: ActionBarInvocation<Action, State>) => void>();
    const onCancel = vi.fn<() => void>();
    const bar = new ActionBar({
      actions: actions(),
      getState: () => ({ canDelete: true, pending: 1 }),
      onAction,
      onCancel,
      regionIdPrefix: "board-action",
      legend: false,
    });
    const regions: RenderedRegion[] = [];

    const lines = bar.render(24, regionsInto(regions));
    expect(lines.length).toBeGreaterThan(1);
    expect(bar.pointerPolicy).toBe("full");
    expect(bar.inputLayer.pointerPolicy).toBe("full");

    const deleteRegion = regions.find((region) => region.id === "board-action-delete");
    expect(deleteRegion).toEqual(expect.objectContaining({ activateOnRelease: true }));
    if (deleteRegion === undefined) throw new Error("test: missing delete action region");

    deleteRegion.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(bar.activeIndex).toBe(1);
    expect(onAction).not.toHaveBeenCalled();
    deleteRegion.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    expect(bar.activeIndex).toBe(2);
    expect(onAction).not.toHaveBeenCalled();
    deleteRegion.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onAction.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({
        value: "delete",
        source: "pointer",
      }),
    );

    deleteRegion?.handlePointer({ kind: "activate", column: 0, row: 0, copyMode: true });
    expect(onAction).toHaveBeenCalledTimes(1);
    deleteRegion?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("settles cancellation once through keyboard, pointer authority, or lifecycle", () => {
    const onCancel = vi.fn<() => void>();
    const onDispose = vi.fn<() => void>();
    const bar = new ActionBar({
      actions: actions(),
      getState: () => ({ canDelete: true, pending: 1 }),
      onAction: vi.fn<(invocation: ActionBarInvocation<Action, State>) => void>(),
      onCancel,
      onDispose,
    });

    expect(bar.cancelClaim.isActive()).toBe(true);
    expect(bar.handleInput("q")).toBe("cancelled");
    bar.cancelClaim.settle({ kind: "keyboard", data: "\u001b" });
    expect(onCancel).toHaveBeenCalledOnce();
    expect(bar.cancelClaim.isActive()).toBe(false);
    expect(bar.handleInput("r")).toBe("ignored");

    bar.dispose();
    bar.dispose();
    expect(onDispose).toHaveBeenCalledOnce();
  });

  it("derives actionable legends and keeps every layout width-safe", () => {
    const bar = new ActionBar({
      actions: actions(),
      getState: () => ({ canDelete: false, pending: 1 }),
      onAction: vi.fn<(invocation: ActionBarInvocation<Action, State>) => void>(),
      onCancel: vi.fn<() => void>(),
    });

    const wide = bar.render(120);
    expect(wide[0]).toContain("refresh ·");
    expect(wide.at(-1)).toContain("r/click refresh");
    expect(wide.at(-1)).not.toContain("d/click");
    expect(wide.at(-1)).toContain("q/esc/click outside close");

    for (const width of [20, 7, 1, Number.NaN]) {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      expect(bar.render(width).every((line) => visibleWidth(line) <= columns)).toBe(true);
    }
    expect(bar.render(20).at(-1)).toContain("q/esc");
  });

  it("keeps the focused wrapped row and its pointer region in a short viewport", () => {
    const bar = new ActionBar({
      actions: actions(),
      getState: () => ({ canDelete: true, pending: 1 }),
      onAction: vi.fn<(invocation: ActionBarInvocation<Action, State>) => void>(),
      onCancel: vi.fn<() => void>(),
      initialIndex: 2,
    });
    const regions: RenderedRegion[] = [];

    const lines = bar.renderViewport(20, 2, regionsInto(regions, 4, 3));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("[a]");
    expect(regions.find((region) => region.id === "action-bar-apply")).toEqual(
      expect.objectContaining({ row: 4, column: 3, activateOnRelease: true }),
    );
  });

  it("offers a vertical ActionList without changing the interaction contract", () => {
    const onAction = vi.fn<(invocation: ActionBarInvocation<Action, State>) => void>();
    const list = new ActionList({
      actions: actions(),
      getState: () => ({ canDelete: true, pending: 1 }),
      onAction,
      onCancel: vi.fn<() => void>(),
      legend: false,
    });

    expect(list.render(80)).toHaveLength(3);
    list.inputLayer.handleInput({ type: "key", data: "a" });
    expect(onAction.mock.lastCall?.[0].value).toBe("apply");
  });

  it("rejects ambiguous, empty, and cancel-stealing bindings", () => {
    const shared = {
      getState: () => ({ canDelete: true, pending: 1 }),
      onAction: vi.fn<(invocation: ActionBarInvocation<Action, State>) => void>(),
      onCancel: vi.fn<() => void>(),
    };

    expect(
      () =>
        new ActionBar({
          ...shared,
          actions: [
            { id: "first", value: "refresh", keys: ["r"], label: "first" },
            { id: "second", value: "delete", keys: ["r"], label: "second" },
          ],
        }),
    ).toThrow("tui: action key is shared");
    expect(
      () =>
        new ActionBar({
          ...shared,
          actions: [{ id: "", value: "refresh", keys: ["r"], label: "first" }],
        }),
    ).toThrow("tui: action id must not be empty");
    expect(
      () =>
        new ActionBar({
          ...shared,
          actions: [{ id: "quit", value: "refresh", keys: ["q"], label: "quit" }],
        }),
    ).toThrow("tui: action quit uses a reserved navigation or cancel key");
  });
});
