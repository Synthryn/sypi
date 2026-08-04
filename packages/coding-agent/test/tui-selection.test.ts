import type { Component, KeybindingsManager, TUI } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import { mountBoard, type BoardHost } from "../src/core/tui/selection.ts";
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

  it("keeps the default centered hint when no legend is passed (back-compat)", async () => {
    const ctx = boardCtx((component) => {
      expect(component.render(60).join("\n")).toContain("enter select · q/esc close");
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(ctx, (done) => board(done), { height: "centered" });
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
