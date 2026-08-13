import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  NoticeStack,
  type NoticeClock,
  type NoticeScheduler,
  type NoticeStackTheme,
  type NoticeTimer,
} from "../src/core/tui/notice-stack.ts";

interface ScheduledTask {
  readonly dueAt: number;
  readonly callback: () => void;
  readonly sequence: number;
}

class FakeRuntime implements NoticeClock, NoticeScheduler {
  private readonly tasks = new Map<NoticeTimer, ScheduledTask>();
  private time = 0;
  private sequence = 0;

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, delayMs: number): NoticeTimer {
    const timer: NoticeTimer = { cancel: () => this.tasks.delete(timer) };
    this.tasks.set(timer, {
      dueAt: this.time + delayMs,
      callback,
      sequence: this.sequence++,
    });
    return timer;
  }

  clearTimeout(timer: NoticeTimer): void {
    timer.cancel();
  }

  advanceBy(ms: number): void {
    const target = this.time + ms;
    while (true) {
      const next = [...this.tasks.entries()]
        .filter(([, task]) => task.dueAt <= target)
        .toSorted(
          ([, left], [, right]) => left.dueAt - right.dueAt || left.sequence - right.sequence,
        )[0];
      if (next === undefined) break;
      const [timer, task] = next;
      this.tasks.delete(timer);
      this.time = task.dueAt;
      task.callback();
    }
    this.time = target;
  }

  get pendingCount(): number {
    return this.tasks.size;
  }
}

const identityTheme: NoticeStackTheme = {
  fg: (_color, text) => text,
  surfaceFor: (_surface, text) => text,
};

function contextAt(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: rowOffset + region.row,
        column: columnOffset + region.column,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      contextAt(regions, rowOffset + rows, columnOffset + columns),
  };
}

function setup(
  options: {
    readonly maxVisible?: number;
    readonly theme?: NoticeStackTheme;
    readonly onAction?: ConstructorParameters<typeof NoticeStack>[1]["onAction"];
  } = {},
): {
  readonly stack: NoticeStack;
  readonly runtime: FakeRuntime;
  readonly renders: () => number;
} {
  const runtime = new FakeRuntime();
  let renders = 0;
  const stack = new NoticeStack(
    { requestRender: () => renders++ },
    {
      theme: options.theme ?? identityTheme,
      clock: runtime,
      scheduler: runtime,
      ...(options.maxVisible === undefined ? {} : { maxVisible: options.maxVisible }),
      ...(options.onAction === undefined ? {} : { onAction: options.onAction }),
    },
  );
  return { stack, runtime, renders: () => renders };
}

describe("core/tui notice stack", () => {
  it("adds, updates, and deduplicates stable ids in deterministic activity order", () => {
    const { stack, runtime } = setup();
    stack.add({
      id: "alpha",
      level: "info",
      message: "first",
      lifetime: { kind: "pinned" },
    });
    runtime.advanceBy(5);
    stack.add({
      id: "beta",
      level: "warning",
      message: "second",
      lifetime: { kind: "pinned" },
    });
    runtime.advanceBy(5);
    stack.add({
      id: "alpha",
      level: "success",
      message: "first complete",
      detail: "saved",
      lifetime: { kind: "pinned" },
    });

    expect(stack.snapshot()).toEqual([
      expect.objectContaining({
        id: "alpha",
        level: "success",
        message: "first complete",
        detail: "saved",
        count: 2,
        createdAt: 0,
        updatedAt: 10,
      }),
      expect.objectContaining({ id: "beta", count: 1, createdAt: 5, updatedAt: 5 }),
    ]);

    runtime.advanceBy(5);
    expect(stack.update("beta", { level: "error", detail: "needs attention" })).toBe(true);
    expect(stack.update("missing", { message: "ignored" })).toBe(false);
    expect(stack.snapshot().map(({ id }) => id)).toEqual(["beta", "alpha"]);
    expect(stack.snapshot()[0]).toEqual(
      expect.objectContaining({
        level: "error",
        detail: "needs attention",
        count: 1,
        updatedAt: 15,
      }),
    );
  });

  it("expires transient notices through the injected scheduler and resets updated lifetimes", () => {
    const { stack, runtime, renders } = setup();
    stack.add({
      id: "temporary",
      level: "info",
      message: "working",
      lifetime: { kind: "transient", durationMs: 100 },
    });
    stack.add({
      id: "pinned",
      level: "warning",
      message: "keep me",
      lifetime: { kind: "pinned" },
    });
    expect(runtime.pendingCount).toBe(1);

    runtime.advanceBy(99);
    expect(stack.update("temporary", { message: "still working" })).toBe(true);
    runtime.advanceBy(99);
    expect(stack.snapshot().map(({ id }) => id)).toContain("temporary");
    runtime.advanceBy(1);
    expect(stack.snapshot().map(({ id }) => id)).toEqual(["pinned"]);
    expect(runtime.pendingCount).toBe(0);
    expect(renders()).toBe(4);
  });

  it("uses semantic level styling without relying on color alone", () => {
    const fg = vi.fn<NoticeStackTheme["fg"]>((_color, text) => text);
    const { stack } = setup({
      maxVisible: 4,
      theme: { fg, surfaceFor: (_surface, text) => text },
    });
    for (const level of ["info", "success", "warning", "error"] as const) {
      stack.add({ id: level, level, message: `${level} message`, lifetime: { kind: "pinned" } });
    }

    const lines = stack.render(80);
    expect(lines.join("\n")).toContain("[info]");
    expect(lines.join("\n")).toContain("[success]");
    expect(lines.join("\n")).toContain("[warning]");
    expect(lines.join("\n")).toContain("[error]");
    expect(fg.mock.calls).toEqual(
      expect.arrayContaining([
        ["accent", "[info]"],
        ["success", "[success]"],
        ["warning", "[warning]"],
        ["error", "[error]"],
      ]),
    );
  });

  it("caps visible notices and reports deterministic overflow within viewport rows", () => {
    const { stack } = setup({ maxVisible: 2 });
    for (let index = 1; index <= 4; index += 1) {
      stack.add({
        id: String(index),
        level: "info",
        message: `notice ${index}`,
        lifetime: { kind: "pinned" },
      });
    }

    expect(stack.render(60)).toEqual([
      expect.stringContaining("notice 4"),
      expect.stringContaining("notice 3"),
      expect.stringContaining("+2 more notices"),
    ]);
    expect(stack.renderViewport(60, 2)).toEqual([
      expect.stringContaining("notice 4"),
      expect.stringContaining("+3 more notices"),
    ]);
    expect(stack.renderViewport(60, 1)).toEqual([expect.stringContaining("notice 4")]);

    const uncapped = setup({ maxVisible: 4 }).stack;
    for (let index = 1; index <= 3; index += 1) {
      uncapped.add({
        id: String(index),
        level: "info",
        message: `notice ${index}`,
        lifetime: { kind: "pinned" },
      });
    }
    expect(uncapped.renderViewport(60, 2)).toEqual([
      expect.stringContaining("notice 3"),
      expect.stringContaining("+2 more notices"),
    ]);
  });

  it("sanitizes content and stays width-safe down to one column", () => {
    const { stack } = setup();
    stack.add({
      id: "narrow",
      level: "error",
      message: "\x1b[31mline\n\t界界界界\u202e\x1b[0m",
      detail: "more\ninformation",
      lifetime: { kind: "pinned" },
    });

    for (const width of [1, 7, 20, 80]) {
      const lines = stack.render(width);
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      expect(lines.join("\n")).not.toContain("\n\t");
      expect(lines.join("\n")).not.toContain("\u202e");
    }
    expect(stack.render(80).join("\n")).toContain("d dismiss");
  });

  it("handles keyboard, cancellation, and pointer actions against rendered notices", () => {
    const actions = vi.fn<NonNullable<ConstructorParameters<typeof NoticeStack>[1]["onAction"]>>();
    const { stack } = setup({ onAction: actions });
    stack.add({
      id: "actionable",
      level: "info",
      message: "update available",
      action: { id: "open", label: "open settings" },
      lifetime: { kind: "pinned" },
    });
    const regions: RenderedRegion[] = [];
    stack.render(80, contextAt(regions, 2, 3));
    const action = regions.find(({ id }) => id.endsWith("-action"));
    expect(action).toEqual(expect.objectContaining({ row: 2, clickOnly: true }));
    action?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(actions).toHaveBeenCalledWith(
      expect.objectContaining({ id: "actionable" }),
      expect.objectContaining({ id: "open" }),
    );
    expect(stack.snapshot()).toEqual([]);

    stack.add({
      id: "keyboard",
      level: "success",
      message: "done",
      lifetime: { kind: "pinned" },
    });
    expect(stack.pointerPolicy).toBe("click-only");
    expect(stack.inputLayer.pointerPolicy).toBe("click-only");
    expect(stack.cancelClaim.isActive()).toBe(true);
    stack.inputLayer.handleInput({ type: "key", data: "d" });
    expect(stack.snapshot()).toEqual([]);
    expect(stack.cancelClaim.isActive()).toBe(false);
  });

  it("dismisses exact pointer targets and keeps copied clicks inert", () => {
    const { stack } = setup();
    for (const id of ["first", "second"] as const) {
      stack.add({ id, level: "info", message: id, lifetime: { kind: "pinned" } });
    }
    const regions: RenderedRegion[] = [];
    stack.render(60, contextAt(regions));
    const dismiss = regions.find(({ id }) => id === "notice-0-dismiss");
    expect(dismiss).toBeDefined();
    dismiss?.handlePointer({ kind: "activate", column: 0, row: 0, copyMode: true });
    expect(stack.snapshot()).toHaveLength(2);
    dismiss?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(stack.snapshot().map(({ id }) => id)).toEqual(["second"]);
  });

  it("cancels all timers and ignores late work after idempotent cleanup", () => {
    const { stack, runtime, renders } = setup();
    stack.add({
      id: "temporary",
      level: "warning",
      message: "closing",
      lifetime: { kind: "transient", durationMs: 50 },
    });
    expect(runtime.pendingCount).toBe(1);
    const rendersBeforeDispose = renders();

    stack.dispose();
    stack.dispose();
    stack.invalidate();
    runtime.advanceBy(100);
    stack.add({
      id: "late",
      level: "error",
      message: "ignored",
      lifetime: { kind: "pinned" },
    });

    expect(runtime.pendingCount).toBe(0);
    expect(stack.render(80)).toEqual([]);
    expect(stack.snapshot()).toEqual([]);
    expect(renders()).toBe(rendersBeforeDispose);
  });
});
