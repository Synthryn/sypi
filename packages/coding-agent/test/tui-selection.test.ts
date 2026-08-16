import type {
  CancelClaim,
  Component,
  KeybindingsManager,
  PointerPolicy,
  RenderContext,
  RenderedRegion,
  TuiInputLayer,
  TUI,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import {
  INPUT_STEP_HINT,
  mountBoard,
  runConfirm,
  runForm,
  type BoardHost,
} from "../src/core/tui/selection.ts";
import type { BoundTheme } from "../src/core/tui/span.ts";

const identityTheme: BoundTheme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
};

const tui: TUI = { requestRender: vi.fn<() => void>() } as unknown as TUI;

/** Inner board that renders a fixed body and closes on esc, mirroring product pickers. */
function board(done: (value: string | undefined) => void): Component {
  return {
    render: (width: number): string[] => [`row @ ${width}`],
    invalidate: (): void => {},
    handleInput: (data: string): void => {
      if (data === "\x1b") done(undefined);
    },
  };
}

/**
 * A ctx whose `ui.custom` mounts the factory's component (stub tui/theme/
 * keybindings) and hands it to `drive`, resolving whatever the component's
 * `done` reports — the mount seam mountBoard runs through in the TUI.
 */
function boardCtx(drive: (component: Component) => void): Pick<ExtensionContext, "ui"> {
  const custom = (
    factory: (
      tui: TUI,
      theme: BoundTheme,
      keybindings: KeybindingsManager,
      done: (result: string | undefined) => void,
    ) => Component,
    options: { overlay?: boolean },
  ): Promise<string | undefined> =>
    new Promise((resolve) => {
      void options;
      const component = factory(tui, identityTheme, {} as KeybindingsManager, resolve);
      drive(component);
    });
  return { ui: { custom } } as unknown as Pick<ExtensionContext, "ui">;
}

/** A capturing RenderContext: appends published regions, offsets resolved to absolute. */
function regionsInto(regions: RenderedRegion[], rows = 0, columns = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + rows, column: region.column + columns });
    },
    offset: (moreRows: number, moreColumns = 0): RenderContext =>
      regionsInto(regions, rows + moreRows, columns + moreColumns),
  };
}

/** Inner board that publishes one pointer region at its local origin. */
function pointerBoard(done: (value: string | undefined) => void): Component {
  return {
    render: (width: number, context?: RenderContext): string[] => {
      context?.publish({
        id: "row-0",
        column: 0,
        row: 0,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (): void => done("clicked"),
      });
      return [`row @ ${width}`];
    },
    invalidate: (): void => {},
    pointerPolicy: "click-only",
  };
}

describe("core/tui selection mountBoard", () => {
  it("renders the legend below an anchored board plus the trailing separator", async () => {
    const ctx = boardCtx((component) => {
      expect(component.render(60)).toEqual(["row @ 60", "↑↓ move · enter pick · q/esc close", ""]);
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(ctx, (done) => board(done), {
      height: "anchored",
      legend: () => ["↑↓ move · enter pick · q/esc close"],
    });
  });

  it("renders the legend below a full-height board without the anchored separator", async () => {
    const ctx = boardCtx((component) => {
      expect(component.render(60)).toEqual([
        "row @ 60",
        "tab fields  arrows choose  ctrl-s save  esc cancel",
      ]);
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(ctx, (done) => board(done), {
      height: "full",
      legend: () => ["tab fields  arrows choose  ctrl-s save  esc cancel"],
    });
  });

  it("draws a centered legend as the frame's footer hint", async () => {
    const ctx = boardCtx((component) => {
      const lines = component.render(60).join("\n");
      expect(lines).toContain("reports");
      expect(lines).toContain("enter view · a archive · esc close");
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(ctx, (done) => board(done), {
      height: "centered",
      title: "reports",
      legend: () => ["enter view · a archive · esc close"],
    });
  });

  it("gives a centered text step its own legend instead of the list hint", async () => {
    const ctx = boardCtx((component) => {
      const lines = component.render(60).join("\n");
      expect(lines).toContain(INPUT_STEP_HINT);
      expect(lines).not.toContain("↑↓/wheel move · enter/click select · q/esc close");
      component.handleInput?.("\x1b");
    });
    await runForm(ctx, [{ kind: "input", key: "name", title: "name" }], undefined, "centered");
  });

  it("types q into a centered text step rather than closing it", async () => {
    const ctx = boardCtx((component) => {
      component.handleInput?.("q");
      expect(component.render(60).join("\n")).toContain("q");
      component.handleInput?.("\r");
    });
    const result = await runForm(
      ctx,
      [{ kind: "input", key: "name", title: "name" }],
      undefined,
      "centered",
    );
    expect(result).toEqual({ aborted: false, values: { name: "q" } });
  });

  it("starts a centered text step from its initial value", async () => {
    const ctx = boardCtx((component) => {
      component.handleInput?.("!");
      component.handleInput?.("\r");
    });
    const result = await runForm(
      ctx,
      [{ kind: "input", key: "name", title: "name", initialValue: "Ada" }],
      undefined,
      "centered",
    );
    expect(result).toEqual({ aborted: false, values: { name: "Ada!" } });
  });

  it("keeps confirm, decline, and dismissal as distinct typed results", async () => {
    const options = {
      title: "publish",
      message: "publish this release?",
      confirmValue: "yes",
      cancelValue: "no",
      confirmLabel: "yes",
      cancelLabel: "no",
      height: "centered" as const,
    };

    await expect(
      runConfirm(
        boardCtx((component) => component.handleInput?.("\r")),
        options,
      ),
    ).resolves.toBe("yes");
    await expect(
      runConfirm(
        boardCtx((component) => {
          component.handleInput?.("\t");
          component.handleInput?.("\r");
        }),
        options,
      ),
    ).resolves.toBe("no");
    await expect(
      runConfirm(
        boardCtx((component) => component.handleInput?.("\x1b")),
        options,
      ),
    ).resolves.toBeUndefined();
  });

  it("treats a form's no choice as a value while escape still aborts", async () => {
    const declined = await runForm(
      boardCtx((component) => {
        component.handleInput?.("\t");
        component.handleInput?.("\r");
      }),
      [{ kind: "confirm", key: "publish", title: "publish?", yes: "ship", no: "hold" }],
      undefined,
      "centered",
    );
    expect(declined).toEqual({ aborted: false, values: { publish: "hold" } });

    const aborted = await runForm(
      boardCtx((component) => component.handleInput?.("\x1b")),
      [{ kind: "confirm", key: "publish", title: "publish?" }],
      undefined,
      "centered",
    );
    expect(aborted).toEqual({ aborted: true });
  });

  it("keeps confirm pointer cancellation distinct from choosing the cancel action", async () => {
    const options = {
      title: "publish",
      message: "publish this release?",
      confirmValue: "yes",
      cancelValue: "no",
      height: "centered" as const,
    };
    const chooseNo = await runConfirm(
      boardCtx((component) => {
        const regions: RenderedRegion[] = [];
        component.render(60, regionsInto(regions));
        regions
          .find((region) => region.id === "confirm-dialog-action-cancel")
          ?.handlePointer({ kind: "activate", column: 0, row: 0 });
      }),
      options,
    );
    expect(chooseNo).toBe("no");

    const dismissed = await runConfirm(
      boardCtx((component) => {
        const regions: RenderedRegion[] = [];
        component.render(60, regionsInto(regions));
        regions
          .find((region) => region.id === "confirm-dialog-action-cancel")
          ?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
      }),
      options,
    );
    expect(dismissed).toBeUndefined();
  });

  it("keeps the default centered hint when no legend is passed (back-compat)", async () => {
    const ctx = boardCtx((component) => {
      expect(component.render(60).join("\n")).toContain(
        "↑↓/wheel move · enter/click select · q/esc close",
      );
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(ctx, (done) => board(done), { height: "centered" });
  });

  it("keeps a centered board's mode-dependent pointer policy live", async () => {
    let policy: PointerPolicy | undefined;
    const ctx = boardCtx((component) => {
      expect(component.pointerPolicy).toBeUndefined();
      component.handleInput?.("x");
      expect(component.pointerPolicy).toBe("full");
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(
      ctx,
      (done) => ({
        get pointerPolicy(): PointerPolicy | undefined {
          return policy;
        },
        render: () => ["row"],
        invalidate: () => {},
        handleInput: (data) => {
          if (data === "x") policy = "full";
          else if (data === "\x1b") done(undefined);
        },
      }),
      { height: "centered" },
    );
  });

  it("forwards centered-board contracts that appear after mount", async () => {
    const typedInput = vi.fn<TuiInputLayer["handleInput"]>();
    const claim: CancelClaim = {
      rung: "focused-layer",
      isActive: () => true,
      settle: () => {},
    };
    const layer: TuiInputLayer = { pointerPolicy: "full", handleInput: typedInput };
    let active = false;
    const ctx = boardCtx((component) => {
      expect(component.cancelClaim).toBeUndefined();
      expect(component.inputLayer).toBeUndefined();
      expect(component.wantsKeyRelease).toBeUndefined();

      active = true;
      expect(component.cancelClaim).toBe(claim);
      expect(component.inputLayer).toBe(layer);
      expect(component.pointerPolicy).toBe("full");
      expect(component.wantsKeyRelease).toBe(true);
      component.inputLayer?.handleInput({ type: "key", data: "x" });
      expect(typedInput).toHaveBeenCalledWith({ type: "key", data: "x" });
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(
      ctx,
      (done) => ({
        get cancelClaim(): CancelClaim | undefined {
          return active ? claim : undefined;
        },
        get inputLayer(): TuiInputLayer | undefined {
          return active ? layer : undefined;
        },
        get pointerPolicy(): PointerPolicy | undefined {
          return active ? "full" : undefined;
        },
        get wantsKeyRelease(): boolean | undefined {
          return active || undefined;
        },
        render: () => ["row"],
        invalidate: () => {},
        handleInput: (data): void => {
          if (data === "\x1b") done(undefined);
        },
      }),
      { height: "centered" },
    );
  });

  it("returns the inner board unchanged for an anchored board without a legend (back-compat)", async () => {
    const ctx = boardCtx((component) => {
      expect(component.render(60)).toEqual(["row @ 60"]);
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(ctx, (done) => board(done), { height: "anchored" });
  });

  it("exposes the bound fg accessor and theme to the build (root-board parity)", async () => {
    let host: BoardHost | undefined;
    const ctx = boardCtx((component) => {
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(
      ctx,
      (done, buildHost) => {
        host = buildHost;
        return board(done);
      },
      { height: "centered" },
    );
    expect(host?.fg("accent", "text")).toBe("text");
    expect(host?.theme.fg("accent", "text")).toBe("text");
    expect(() => host?.requestRender()).not.toThrow();
  });

  it("forwards the render context into a centered frame shifted by the card chrome", async () => {
    const regions: RenderedRegion[] = [];
    const value = await mountBoard<string | undefined>(
      boardCtx((component) => {
        component.render(60, regionsInto(regions));
        expect(component.pointerPolicy).toBe("click-only");
        regions[0]?.handlePointer({ kind: "activate", row: 0, column: 0 });
      }),
      (done) => pointerBoard(done),
      { height: "centered", title: "extensions" },
    );
    expect(value).toBe("clicked");
    // Body row 0 lands at frame row 1 (below the title border), column 2 (`│ `).
    expect(regions.map((region) => [region.row, region.column])).toEqual([[1, 2]]);
  });

  it("passes the render context through the legend wrapper unshifted", async () => {
    const regions: RenderedRegion[] = [];
    await mountBoard<string | undefined>(
      boardCtx((component) => {
        component.render(60, regionsInto(regions));
        expect(component.pointerPolicy).toBe("click-only");
        regions[0]?.handlePointer({ kind: "activate", row: 0, column: 0 });
      }),
      (done) => pointerBoard(done),
      { height: "anchored", legend: () => ["esc close"] },
    );
    expect(regions.map((region) => [region.row, region.column])).toEqual([[0, 0]]);
  });

  it("routes through the host runBoard lifecycle when cancelValue is set", async () => {
    interface CapturedBoard {
      factory: (
        tui: TUI,
        theme: BoundTheme,
        keybindings: KeybindingsManager,
        done: (value: string) => void,
      ) => Component;
      frame: {
        title: string;
        legend?: (width: number) => string[];
        cancelValue: () => string;
      };
      dialog: () => Promise<string>;
      headless: () => string | Promise<string>;
    }
    let captured: CapturedBoard | undefined;
    let host: BoardHost | undefined;
    const runBoard = (options: CapturedBoard): Promise<{ route: "overlay"; value: string }> =>
      new Promise((resolve) => {
        captured = options;
        const component = options.factory(tui, identityTheme, {} as KeybindingsManager, (value) =>
          resolve({ route: "overlay", value }),
        );
        component.handleInput?.("\r");
      });
    const value = await mountBoard<string>(
      { ui: { runBoard } } as unknown as Pick<ExtensionContext, "ui">,
      (done, buildHost) => {
        host = buildHost;
        return {
          render: (width: number): string[] => [`row @ ${width}`],
          invalidate: (): void => {},
          handleInput: (data: string): void => {
            if (data === "\r") done("picked");
          },
        };
      },
      { title: "tasks", legend: () => ["esc close"], cancelValue: (): string => "cancelled" },
    );
    expect(value).toBe("picked");
    expect(captured?.frame.title).toBe("tasks");
    expect(captured?.frame.legend?.(60)).toEqual(["esc close"]);
    expect(await captured?.dialog()).toBe("cancelled");
    expect(await captured?.headless()).toBe("cancelled");
    expect(host?.fg("accent", "text")).toBe("text");
    expect(host?.bold("text")).toBe("text");
  });

  it("stays on the ui.custom mount without cancelValue even when runBoard exists", async () => {
    const runBoard = vi.fn<() => void>();
    let mounted = false;
    const custom = (
      factory: (
        tui: TUI,
        theme: BoundTheme,
        keybindings: KeybindingsManager,
        done: (result: string | undefined) => void,
      ) => Component,
    ): Promise<string | undefined> =>
      new Promise((resolve) => {
        mounted = true;
        const component = factory(tui, identityTheme, {} as KeybindingsManager, resolve);
        component.handleInput?.("\x1b");
      });
    await mountBoard<string | undefined>(
      { ui: { custom, runBoard } } as unknown as Pick<ExtensionContext, "ui">,
      (done) => board(done),
      { height: "anchored" },
    );
    expect(mounted).toBe(true);
    expect(runBoard).not.toHaveBeenCalled();
  });

  it("keeps the centered overlay mount when a legend is passed", async () => {
    let overlay: boolean | undefined;
    const custom = (
      factory: (
        tui: TUI,
        theme: BoundTheme,
        keybindings: KeybindingsManager,
        done: (result: string | undefined) => void,
      ) => Component,
      options: { overlay?: boolean },
    ): Promise<string | undefined> =>
      new Promise((resolve) => {
        overlay = options.overlay;
        const component = factory(tui, identityTheme, {} as KeybindingsManager, resolve);
        component.handleInput?.("\x1b");
      });
    await mountBoard<string | undefined>(
      { ui: { custom } } as unknown as Pick<ExtensionContext, "ui">,
      (done) => board(done),
      { height: "centered", legend: () => ["esc close"] },
    );
    expect(overlay).toBe(true);
  });
});
