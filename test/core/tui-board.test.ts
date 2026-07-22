import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
  boardWithSeparator,
  type BoardEvent,
  mountBoard,
  onBoardEvent,
  openBoardCount,
  resetOpenBoards,
} from "../../core/tui/board.ts";

function fakeBoard(overrides?: Partial<Component & { dispose?: () => void }>): Component {
  return {
    render: (width: number): string[] => [`row ${width}`],
    invalidate: (): void => {},
    ...overrides,
  };
}

/** An identity theme: paint/weight functions return the text unchanged, so the
 * centered frame renders its glyphs verbatim (no ANSI) for substring asserts. */
const IDENTITY_THEME = {
  fg: (_role: string, text: string): string => text,
  bg: (_role: string, text: string): string => text,
  bold: (text: string): string => text,
} as unknown as Theme;

describe("core/tui/board open/close events", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  it("fires open on wrap and close on dispose, with the settled count", () => {
    const seen: Array<[BoardEvent, number]> = [];
    onBoardEvent((event, count) => seen.push([event, count]));

    const a = boardWithSeparator(fakeBoard()) as Component & { dispose?: () => void };
    const b = boardWithSeparator(fakeBoard()) as Component & { dispose?: () => void };
    a.dispose?.();
    b.dispose?.();

    expect(seen).toEqual([
      ["open", 1],
      ["open", 2],
      ["close", 1],
      ["close", 0],
    ]);
  });

  it("does not fire a second close on a double dispose", () => {
    let closes = 0;
    onBoardEvent((event) => {
      if (event === "close") closes += 1;
    });
    const board = boardWithSeparator(fakeBoard()) as Component & { dispose?: () => void };
    board.dispose?.();
    board.dispose?.();
    expect(closes).toBe(1);
    expect(openBoardCount()).toBe(0);
  });

  it("stops notifying an unsubscribed listener", () => {
    let hits = 0;
    const off = onBoardEvent(() => {
      hits += 1;
    });
    boardWithSeparator(fakeBoard());
    off();
    boardWithSeparator(fakeBoard());
    expect(hits).toBe(1);
  });

  it("resetOpenBoards clears the count and the listeners", () => {
    let hits = 0;
    onBoardEvent(() => {
      hits += 1;
    });
    boardWithSeparator(fakeBoard());
    resetOpenBoards();
    expect(openBoardCount()).toBe(0);
    boardWithSeparator(fakeBoard());
    expect(hits).toBe(1); // listener dropped by reset, only saw the first open
  });
});

describe("core/tui/board chrome", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  it("renders the legend row between content and the separator", () => {
    const wrapped = boardWithSeparator(fakeBoard(), {
      legend: () => ["↑↓ move · ⏎ pick"],
    });
    expect(wrapped.render(42)).toEqual(["row 42", "↑↓ move · ⏎ pick", ""]);
  });

  it("omits the trailing separator for a full-height board (T-341 seam)", () => {
    const wrapped = boardWithSeparator(fakeBoard(), { height: "full" });
    expect(wrapped.render(42)).toEqual(["row 42"]);
  });

  it("keeps the anchored trailing blank by default", () => {
    const wrapped = boardWithSeparator(fakeBoard());
    expect(wrapped.render(42)).toEqual(["row 42", ""]);
  });

  it("omits the trailing separator for a centered board (T-346)", () => {
    const wrapped = boardWithSeparator(fakeBoard(), { height: "centered" });
    expect(wrapped.render(42)).toEqual(["row 42"]);
  });
});

describe("core/tui/board mountBoard", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  it("mounts through ctx.ui.custom, marks open, and resolves done", async () => {
    const ctx = {
      ui: {
        custom: (
          factory: (
            tui: undefined,
            theme: undefined,
            keybindings: undefined,
            done: (result: string) => void,
          ) => Component,
          options: { overlay?: boolean },
        ): Promise<string> =>
          new Promise((resolve) => {
            expect(options).toEqual({ overlay: false });
            const component = factory(undefined, undefined, undefined, resolve) as Component & {
              dispose?: () => void;
            };
            expect(openBoardCount()).toBe(1);
            expect(component.render(80).at(-1)).toBe("");
            component.handleInput?.("go");
          }),
      },
    } as unknown as Pick<ExtensionContext, "ui">;

    let received = "";
    const result = await mountBoard<string>(ctx, (done) => ({
      render: (): string[] => ["x"],
      invalidate: (): void => {},
      handleInput: (data: string): void => {
        received = data;
        done("picked");
      },
    }));
    expect(result).toBe("picked");
    expect(received).toBe("go");
  });

  it("forwards the host tui.requestRender to build's host arg (T-349)", async () => {
    let rendered = 0;
    const tui = {
      requestRender: (): void => {
        rendered += 1;
      },
    };
    const ctx = {
      ui: {
        custom: (
          factory: (
            tui: { requestRender: () => void },
            theme: undefined,
            keybindings: undefined,
            done: (result: string) => void,
          ) => Component,
          _options: { overlay?: boolean },
        ): Promise<string> =>
          new Promise((resolve) => {
            const component = factory(tui, undefined, undefined, resolve);
            component.handleInput?.("go");
          }),
      },
    } as unknown as Pick<ExtensionContext, "ui">;

    const result = await mountBoard<string>(ctx, (done, host) => ({
      render: (): string[] => ["x"],
      invalidate: (): void => {},
      handleInput: (): void => {
        host.requestRender(); // async-rerender seam: forwards to the host tui
        done("ok");
      },
    }));
    expect(result).toBe("ok");
    expect(rendered).toBe(1);
  });

  it("host.requestRender is a no-op (never throws) when the host lacks it — drift-safe", async () => {
    const ctx = {
      ui: {
        custom: (
          factory: (
            tui: undefined,
            theme: undefined,
            keybindings: undefined,
            done: (result: string) => void,
          ) => Component,
          _options: { overlay?: boolean },
        ): Promise<string> =>
          new Promise((resolve) => {
            // A host that does not expose requestRender (older Pi): tui is undefined.
            const component = factory(undefined, undefined, undefined, resolve);
            component.handleInput?.("go");
          }),
      },
    } as unknown as Pick<ExtensionContext, "ui">;

    const result = await mountBoard<string>(ctx, (done, host) => ({
      render: (): string[] => ["x"],
      invalidate: (): void => {},
      handleInput: (): void => {
        host.requestRender(); // must not throw
        done("ok");
      },
    }));
    expect(result).toBe("ok");
  });
});

describe("core/tui/board centered overlay (T-346)", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  type CustomOptions = {
    overlay?: boolean;
    overlayOptions?: { anchor?: string; width?: unknown; maxHeight?: unknown };
  };
  type CustomFactory<T> = (
    tui: undefined,
    theme: Theme,
    keybindings: undefined,
    done: (result: T) => void,
  ) => Component;

  it("mounts a centered overlay, frames the content with a title + legend footer, resolves done", async () => {
    let captured: CustomOptions | undefined;
    let framed: string[] = [];
    const ctx = {
      ui: {
        notify: (): void => {},
        custom: (factory: CustomFactory<string>, options: CustomOptions): Promise<string> =>
          new Promise((resolve) => {
            captured = options;
            const component = factory(undefined, IDENTITY_THEME, undefined, resolve);
            framed = component.render(60);
            component.handleInput?.("\r");
          }),
      },
    } as unknown as Pick<ExtensionContext, "ui">;

    const result = await mountBoard<string>(
      ctx,
      (done) => ({
        render: (): string[] => ["reviewer *", "quick"],
        invalidate: (): void => {},
        handleInput: (data: string): void => {
          if (data === "\r") done("reviewer");
        },
      }),
      { height: "centered", title: "agents", legend: () => ["↑↓ move · enter use · esc close"] },
    );

    expect(result).toBe("reviewer");
    // Mounted as a centered floating overlay, not the anchored in-editor path.
    expect(captured?.overlay).toBe(true);
    expect(captured?.overlayOptions?.anchor).toBe("center");
    // A bordered card: title on the top rule, content in the body, legend on the
    // bottom rule as the footer.
    expect(framed[0]).toContain("╭");
    expect(framed[0]).toContain("agents");
    expect(framed.join("\n")).toContain("reviewer *");
    expect(framed.at(-1)).toContain("╰");
    expect(framed.at(-1)).toContain("esc close");
  });

  it("feature-detects: falls back to the anchored mount and warns when the overlay is unsupported", async () => {
    const calls: CustomOptions[] = [];
    const notes: Array<[string, string | undefined]> = [];
    const ctx = {
      ui: {
        notify: (message: string, type?: string): void => {
          notes.push([message, type]);
        },
        custom: (factory: CustomFactory<string>, options: CustomOptions): Promise<string> => {
          calls.push(options);
          if (options.overlay === true) {
            // An older host without centered-overlay support rejects the mount.
            return Promise.reject(new Error("showOverlay is not a function"));
          }
          return new Promise((resolve) => {
            const component = factory(undefined, IDENTITY_THEME, undefined, resolve);
            component.handleInput?.("\r");
          });
        },
      },
    } as unknown as Pick<ExtensionContext, "ui">;

    const result = await mountBoard<string>(
      ctx,
      (done) => ({
        render: (): string[] => ["row"],
        invalidate: (): void => {},
        handleInput: (data: string): void => {
          if (data === "\r") done("anchored-ok");
        },
      }),
      { height: "centered", title: "agents", legend: () => ["esc close"] },
    );

    expect(result).toBe("anchored-ok");
    expect(calls[0]?.overlay).toBe(true); // tried the centered overlay first
    expect(calls[1]?.overlay).toBe(false); // then degraded to anchored
    expect(notes[0]?.[0]).toContain("centered overlay unsupported");
    expect(notes[0]?.[1]).toBe("warning");
  });
});
