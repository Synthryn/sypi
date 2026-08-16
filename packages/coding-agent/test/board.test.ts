/**
 * The board chrome the root facade used to own: the anchored trailing
 * separator and the open-board lifecycle signal. Both now live in the product
 * TUI — `mountBoard` (anchored legend + separator) and `runBoard` (the
 * open-board counter) — with the disposal semantics split between the board
 * wrapper and the host overlay.
 */
import { describe, expect, it } from "vitest";
import type { Component, KeybindingsManager, OverlayHandle, TUI } from "@synthryn/sypi-tui";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import { mountBoard, permissionRequestBoard } from "../src/core/tui/selection.ts";
import {
  openBoardCount,
  runBoard,
  type OverlayFactory,
  type OverlayHostOptions,
} from "../src/core/tui/overlay.ts";
import type { BoundTheme } from "../src/core/tui/span.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";

const identityTheme: BoundTheme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
};

const tui: TUI = { requestRender: (): void => {} } as unknown as TUI;

/** Inner board that renders a fixed body and closes on esc, mirroring product pickers. */
function closableBoard(
  _tui: TUI,
  _theme: Theme,
  _keybindings: KeybindingsManager,
  done: (value: string | undefined) => void,
): Component {
  return {
    render: (width: number): string[] => [`row ${width}`],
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

describe("core/tui board chrome", () => {
  it("renders permission requests as a centered tool request board", async () => {
    let rendered: string[] = [];
    const ctx = boardCtx((component) => {
      rendered = component.render(60);
      component.handleInput?.("\x1b");
    });

    await expect(
      permissionRequestBoard(ctx, "Allow the `bash` tool call?", [
        "allow once",
        "deny once",
        "always allow",
        "always deny",
      ]),
    ).resolves.toBeUndefined();
    expect(rendered.join("\n")).toContain("tool request");
    expect(rendered.join("\n")).toContain("Allow the `bash` tool call?");
    expect(rendered.join("\n")).toContain("allow once");
    expect(rendered.join("\n")).toContain("enter/click select");
  });

  it("appends one trailing blank row after the legend and forwards render width", async () => {
    const ctx = boardCtx((component) => {
      expect(component.render(42)).toEqual(["row 42", "↑↓ move", ""]);
      component.handleInput?.("\x1b");
    });
    await mountBoard<string | undefined>(
      ctx,
      (done) =>
        closableBoard(tui, identityTheme as unknown as Theme, {} as KeybindingsManager, done),
      {
        height: "anchored",
        legend: (): string[] => ["↑↓ move"],
      },
    );
  });

  it("keeps the open-board count balanced across a runBoard overlay lifecycle", async () => {
    expect(openBoardCount()).toBe(0);
    let during: number | undefined;
    const host = {
      custom: async <T>(
        factory: OverlayFactory<T>,
        options?: OverlayHostOptions & { overlay?: boolean },
      ): Promise<T> => {
        options?.onHandle?.({ hide: (): void => {} } as OverlayHandle);
        return new Promise<T>((resolve) => {
          void (async () => {
            const component = await factory(tui, {} as Theme, {} as KeybindingsManager, resolve);
            during = openBoardCount();
            component.handleInput?.("\x1b");
          })();
        });
      },
    };
    const result = await runBoard<string | undefined>({
      runtime: { hasUI: true, mode: "tui" },
      host,
      factory: closableBoard,
      frame: { title: "board", cancelValue: (): string | undefined => undefined },
      dialog: async (): Promise<string | undefined> => undefined,
      headless: (): string | undefined => undefined,
    });
    expect(result).toEqual({ route: "overlay", value: undefined });
    expect(during).toBe(1);
    expect(openBoardCount()).toBe(0);
  });
});
