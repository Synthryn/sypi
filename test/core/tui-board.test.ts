import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
  BOARD_MAX_VISIBLE,
  boardWithSeparator,
  type BoardEvent,
  centeredBoardMaxHeight,
  centeredBoardWidth,
  mountBoard,
  onBoardEvent,
  openBoardCount,
  resetOpenBoards,
  rowBudget,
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

/** Panel-bg SGR the theme double below arms behind a centered board's cells. */
const PANEL_OPEN = "\x1b[48;5;236m";
const BG_RESET = "\x1b[49m";

/** Like IDENTITY_THEME but with a real (non-identity) bg — fg stays verbatim so
 * frame glyphs read plainly, while bg wraps text in a distinct panel colour. */
const PANEL_THEME = {
  fg: (_role: string, text: string): string => text,
  bg: (_role: string, text: string): string => `${PANEL_OPEN}${text}${BG_RESET}`,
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

describe("core/tui/board q-as-close (T-358)", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  it("translates a bare q into Esc for the inner component (iOS soft keyboard has no Esc)", () => {
    const seen: string[] = [];
    const wrapped = boardWithSeparator(
      fakeBoard({
        handleInput: (d: string): void => {
          seen.push(d);
        },
      }),
    );
    wrapped.handleInput?.("q");
    expect(seen).toEqual(["\x1b"]);
  });

  it("does not break Esc — Esc still reaches the inner unchanged", () => {
    const seen: string[] = [];
    const wrapped = boardWithSeparator(
      fakeBoard({
        handleInput: (d: string): void => {
          seen.push(d);
        },
      }),
    );
    wrapped.handleInput?.("\x1b");
    expect(seen).toEqual(["\x1b"]);
  });

  it("forwards any other key untouched (only a bare q is close)", () => {
    const seen: string[] = [];
    const wrapped = boardWithSeparator(
      fakeBoard({
        handleInput: (d: string): void => {
          seen.push(d);
        },
      }),
    );
    wrapped.handleInput?.("j");
    wrapped.handleInput?.("query"); // a multi-char chunk that merely starts with q
    expect(seen).toEqual(["j", "query"]);
  });
});

describe("core/tui/board rowBudget (T-358)", () => {
  it("returns the historical 12 when the row count is unknown", () => {
    expect(rowBudget(undefined)).toBe(12);
    expect(rowBudget(0)).toBe(12);
    expect(rowBudget(Number.NaN)).toBe(12);
  });

  it("caps at 12 on a tall terminal so desktop stays byte-identical", () => {
    expect(rowBudget(24)).toBe(12);
    expect(rowBudget(40)).toBe(12);
    expect(rowBudget(20)).toBe(12); // 20 - 5 chrome = 15, capped to 12
  });

  it("shrinks below 12 on a short terminal (rows minus 5 chrome)", () => {
    expect(rowBudget(15)).toBe(10); // 15 - 5
    expect(rowBudget(12)).toBe(7); // 12 - 5 — an iPhone portrait viewport
  });

  it("floors at 3 on a pathologically short terminal", () => {
    expect(rowBudget(6)).toBe(3);
    expect(rowBudget(1)).toBe(3);
  });

  it("BOARD_MAX_VISIBLE is derived from rowBudget (12 under the non-TTY test runner)", () => {
    expect(BOARD_MAX_VISIBLE).toBe(rowBudget());
    expect(BOARD_MAX_VISIBLE).toBe(12);
  });
});

describe("core/tui/board centered sizing (T-358)", () => {
  it("goes (near-)full-width on a narrow terminal, guarded to never exceed cols", () => {
    expect(centeredBoardWidth(40)).toBe(40); // was a fixed-40 modal — now full-width
    expect(centeredBoardWidth(50)).toBe(50);
    expect(centeredBoardWidth(32)).toBe(32); // would have overflowed at the old min-40
  });

  it("keeps the historical modal on a wide terminal (byte-identical desktop)", () => {
    expect(centeredBoardWidth(60)).toBe(42); // floor(60 * 0.7)
    expect(centeredBoardWidth(90)).toBe(62); // floor(90 * 0.7) — 62.999… in IEEE754
    expect(centeredBoardWidth(200)).toBe(90); // capped at 90
  });

  it("falls back to a percentage when the column count is unknown", () => {
    expect(centeredBoardWidth(undefined)).toBe("70%");
    expect(centeredBoardWidth(0)).toBe("70%");
  });

  it("goes full-height on a short terminal, keeps the 80% cap on a tall one", () => {
    expect(centeredBoardMaxHeight(12)).toBe("100%"); // phone rows
    expect(centeredBoardMaxHeight(15)).toBe("100%");
    expect(centeredBoardMaxHeight(20)).toBe("80%"); // at the breakpoint, still capped
    expect(centeredBoardMaxHeight(40)).toBe("80%");
    expect(centeredBoardMaxHeight(undefined)).toBe("80%");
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

  it("arms an opaque panel bg on every centered frame line, re-arming past inner resets", async () => {
    let framed: string[] = [];
    const ctx = {
      ui: {
        notify: (): void => {},
        custom: (factory: CustomFactory<string>, _options: CustomOptions): Promise<string> =>
          new Promise((resolve) => {
            const component = factory(undefined, PANEL_THEME, undefined, resolve);
            framed = component.render(60);
            component.handleInput?.("\r");
          }),
      },
    } as unknown as Pick<ExtensionContext, "ui">;

    await mountBoard<string>(
      ctx,
      (done) => ({
        // An inner row that resets its own bg mid-line (a SelectList selected row):
        // the panel must re-arm after it so the fill never gets a hole.
        render: (): string[] => [`sel${BG_RESET}tail`, "plain"],
        invalidate: (): void => {},
        handleInput: (data: string): void => {
          if (data === "\r") done("x");
        },
      }),
      { height: "centered", title: "agents", legend: () => ["esc close"] },
    );

    // Every frame line — top rule, body, bottom rule — opens on the panel bg and
    // closes it, so the whole card is one solid block over the transcript.
    expect(framed.length).toBeGreaterThan(0);
    for (const line of framed) {
      expect(line.startsWith(PANEL_OPEN)).toBe(true);
      expect(line.endsWith(BG_RESET)).toBe(true);
    }
    // The inner row's own bg reset is re-armed with the panel bg so the tail of
    // that row still sits on the panel, not the terminal's default background.
    const rearmed = framed.find((l) => l.includes("sel") && l.includes("tail"));
    expect(rearmed).toBeDefined();
    expect(rearmed).toContain(`${BG_RESET}${PANEL_OPEN}`);
  });

  it("renders sane with no panel bg when the theme bg is a no-op (fallback path)", async () => {
    let framed: string[] = [];
    const ctx = {
      ui: {
        notify: (): void => {},
        custom: (factory: CustomFactory<string>, _options: CustomOptions): Promise<string> =>
          new Promise((resolve) => {
            const component = factory(undefined, IDENTITY_THEME, undefined, resolve);
            framed = component.render(60);
            component.handleInput?.("\r");
          }),
      },
    } as unknown as Pick<ExtensionContext, "ui">;

    await mountBoard<string>(
      ctx,
      (done) => ({
        render: (): string[] => ["row"],
        invalidate: (): void => {},
        handleInput: (data: string): void => {
          if (data === "\r") done("x");
        },
      }),
      { height: "centered", title: "agents", legend: () => ["esc close"] },
    );

    // An identity (no-op) bg yields no panel arming at all — the frame is exactly
    // the plain card, so no line carries the panel-open SGR. Never crashes.
    for (const line of framed) expect(line.includes(PANEL_OPEN)).toBe(false);
    expect(framed[0]).toContain("agents");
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
