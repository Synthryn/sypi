/**
 * The product board lives in two homes: the sizing/count logic moved to
 * core/tui/overlay.ts (modalOverlayWidth/MaxHeight, rowBudget) and the mount
 * moved to core/tui/selection.ts (mountBoard). Root-only board APIs are pruned
 * here: the open/close event registry (onBoardEvent / resetOpenBoards — the
 * product counts routed boards via runBoard, with no event surface),
 * boardWithSeparator's separator chrome (the product wraps a legend only when
 * one is given), q-as-close (product DISMISS_BINDING maps "q" at the table, see
 * tui-event), and the drift-safe no-op host (the product host requires
 * tui.requestRender).
 */
import { describe, expect, it } from "vitest";
import type { ExtensionContext, Theme } from "@synthryn/sypi-coding-agent";
import type { Component } from "@synthryn/sypi-tui";
import {
  modalOverlayMaxHeight,
  modalOverlayWidth,
  mountFramedOverlay,
  type OverlayHost,
  rowBudget,
} from "../../../coding-agent/src/core/tui/overlay.ts";
import { type BoardHeight, mountBoard } from "../../../coding-agent/src/core/tui/selection.ts";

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

/** Like IDENTITY_THEME but with a real (non-identity) surface — fg stays
 * verbatim so frame glyphs read plainly, while surface wraps text in a
 * distinct panel colour. */
const PANEL_THEME = {
  fg: (_role: string, text: string): string => text,
  bg: (_role: string, text: string): string => `${PANEL_OPEN}${text}${BG_RESET}`,
  bold: (text: string): string => text,
  surface: (_color: string, text: string): string => `${PANEL_OPEN}${text}${BG_RESET}`,
} as unknown as Theme;

describe("core/tui/board rowBudget", () => {
  it("returns the historical 12 when the row count is unknown", () => {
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
});

describe("core/tui/overlay centered sizing", () => {
  it("goes (near-)full-width on a narrow terminal, guarded to never exceed cols", () => {
    expect(modalOverlayWidth("normal", 40)).toBe(40);
    expect(modalOverlayWidth("normal", 50)).toBe(50);
    expect(modalOverlayWidth("normal", 32)).toBe(32);
  });

  it("keeps the historical modal on a wide terminal (byte-identical desktop)", () => {
    expect(modalOverlayWidth("normal", 60)).toBe(42); // floor(60 * 0.7)
    expect(modalOverlayWidth("normal", 90)).toBe(62); // floor(90 * 0.7) — 62.999… in IEEE754
    expect(modalOverlayWidth("normal", 200)).toBe(90); // capped at 90
  });

  it("falls back to a percentage when the column count is unknown", () => {
    expect(modalOverlayWidth("normal", undefined)).toBe("70%");
    expect(modalOverlayWidth("normal", 0)).toBe("70%");
  });

  it("goes full-height on a short terminal, keeps the 80% cap on a tall one", () => {
    expect(modalOverlayMaxHeight("normal", 12)).toBe("100%"); // phone rows
    expect(modalOverlayMaxHeight("normal", 15)).toBe("100%");
    expect(modalOverlayMaxHeight("normal", 20)).toBe("80%"); // at the breakpoint, still capped
    expect(modalOverlayMaxHeight("normal", 40)).toBe("80%");
    expect(modalOverlayMaxHeight("normal", undefined)).toBe("80%");
  });
});

describe("core/tui/board chrome via mountBoard", () => {
  /** Mount an anchored/full board through the product mount and grab the wrapped component. */
  function boardComponent(height: BoardHeight, legend?: () => string[]): Component {
    let component: Component | undefined;
    const ctx = {
      ui: {
        custom: (
          factory: (
            tui: undefined,
            theme: Theme,
            keybindings: undefined,
            done: (result: string) => void,
          ) => Component,
          _options: { overlay?: boolean },
        ): Promise<string> =>
          new Promise((resolve) => {
            component = factory(undefined, IDENTITY_THEME, undefined, resolve);
          }),
      },
    } as unknown as Pick<ExtensionContext, "ui">;
    void (async (): Promise<void> => {
      await mountBoard<string>(
        ctx,
        (done) =>
          fakeBoard({
            handleInput: (data: string): void => {
              done(data);
            },
          }),
        {
          height,
          ...(legend === undefined ? {} : { legend }),
        },
      );
    })();
    if (component === undefined) throw new Error("board not mounted");
    return component;
  }

  it("renders the legend row between content and the separator when anchored", () => {
    const wrapped = boardComponent("anchored", () => ["↑↓ move · ⏎ pick"]);
    expect(wrapped.render(42)).toEqual(["row 42", "↑↓ move · ⏎ pick", ""]);
  });

  it("omits the trailing separator for a full-height board (seam case)", () => {
    const wrapped = boardComponent("full", () => ["↑↓ move · ⏎ pick"]);
    expect(wrapped.render(42)).toEqual(["row 42", "↑↓ move · ⏎ pick"]);
  });

  it("renders no chrome when no legend is given (back-compat)", () => {
    const wrapped = boardComponent("anchored");
    expect(wrapped.render(42)).toEqual(["row 42"]);
  });
});

describe("core/tui/board mountBoard", () => {
  it("mounts through ctx.ui.custom, forwards input, and resolves done", async () => {
    const ctx = {
      ui: {
        custom: (
          factory: (
            tui: undefined,
            theme: Theme,
            keybindings: undefined,
            done: (result: string) => void,
          ) => Component,
          options: { overlay?: boolean },
        ): Promise<string> =>
          new Promise((resolve) => {
            expect(options).toEqual({ overlay: false });
            const component = factory(
              undefined,
              IDENTITY_THEME,
              undefined,
              resolve,
            ) as Component & {
              dispose?: () => void;
            };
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

  it("forwards the host tui.requestRender to build's host arg", async () => {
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
            theme: Theme,
            keybindings: undefined,
            done: (result: string) => void,
          ) => Component,
          _options: { overlay?: boolean },
        ): Promise<string> =>
          new Promise((resolve) => {
            const component = factory(tui, IDENTITY_THEME, undefined, resolve);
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
});

describe("core/tui/board centered overlay", () => {
  type CustomOptions = {
    overlay?: boolean;
    overlayOptions?: (() => { anchor?: string }) | undefined;
  };
  type CustomFactory<T> = (
    tui: undefined,
    theme: Theme,
    keybindings: undefined,
    done: (result: T) => void,
  ) => Component | Promise<Component>;

  /** A host whose custom resolves as soon as the framed component drives done. */
  function framedHost(drive: (component: Component) => void): {
    host: OverlayHost;
    captured: () => CustomOptions | undefined;
    framed: () => string[];
  } {
    let captured: CustomOptions | undefined;
    let framed: string[] = [];
    const host = {
      custom: (factory: CustomFactory<string>, options: CustomOptions): Promise<string> =>
        new Promise((resolve) => {
          captured = options;
          void Promise.resolve(factory(undefined, IDENTITY_THEME, undefined, resolve)).then(
            (component) => {
              framed = component.render(60);
              return drive(component);
            },
          );
        }),
      notify: (): void => {},
    } as unknown as OverlayHost;
    return { host, captured: () => captured, framed: () => framed };
  }

  it("mounts a centered overlay, frames the content with a title + legend footer, resolves done", async () => {
    const h = framedHost((component) => component.handleInput?.("\r"));
    const { result } = mountFramedOverlay<string>(
      h.host,
      (_tui, _theme, _keybindings, done) => ({
        render: (): string[] => ["reviewer *", "quick"],
        invalidate: (): void => {},
        handleInput: (data: string): void => {
          if (data === "\r") done("reviewer");
        },
      }),
      { title: "agents", legend: () => ["↑↓ move · enter use · esc close"], cancelValue: () => "" },
    );

    expect(await result).toBe("reviewer");
    // Mounted as a centered floating overlay, not the anchored in-editor path.
    expect(h.captured()?.overlay).toBe(true);
    expect(h.captured()?.overlayOptions?.().anchor).toBe("center");
    // A bordered card: title on the top rule, content in the body, legend on the
    // bottom rule as the footer.
    const framed = h.framed();
    expect(framed[0]).toContain("╭");
    expect(framed[0]).toContain("agents");
    expect(framed.join("\n")).toContain("reviewer *");
    expect(framed.at(-1)).toContain("╰");
    expect(framed.at(-1)).toContain("esc close");
  });

  it("arms an opaque panel bg on every centered frame line", async () => {
    let framed: string[] = [];
    const host = {
      custom: (factory: CustomFactory<string>, _options: CustomOptions): Promise<string> =>
        new Promise((resolve) => {
          void Promise.resolve(factory(undefined, PANEL_THEME, undefined, resolve)).then(
            (component) => {
              framed = component.render(60);
              return component.handleInput?.("\r");
            },
          );
        }),
      notify: (): void => {},
    } as unknown as OverlayHost;

    const { result } = await mountFramedOverlay<string>(
      host,
      (_tui, _theme, _keybindings, done) => ({
        // An inner row that resets its own bg mid-line (a SelectList selected row).
        render: (): string[] => [`sel${BG_RESET}tail`, "plain"],
        invalidate: (): void => {},
        handleInput: (data: string): void => {
          if (data === "\r") done("x");
        },
      }),
      { title: "agents", legend: () => ["esc close"], cancelValue: () => "" },
    );
    await result;

    // Every frame line — top rule, body, bottom rule — opens on the panel bg and
    // closes it, so the whole card is one solid block over the transcript.
    expect(framed.length).toBeGreaterThan(0);
    for (const line of framed) {
      expect(line.startsWith(PANEL_OPEN)).toBe(true);
      expect(line.endsWith(BG_RESET)).toBe(true);
    }
    // The inner row's own reset still reads as part of the card body.
    expect(framed.some((l) => l.includes("sel") && l.includes("tail"))).toBe(true);
  });

  it("renders sane with no panel bg when the theme surface is absent (fallback path)", async () => {
    const h = framedHost((component) => component.handleInput?.("\r"));

    const { result } = await mountFramedOverlay<string>(
      h.host,
      (_tui, _theme, _keybindings, done) => ({
        render: (): string[] => ["row"],
        invalidate: (): void => {},
        handleInput: (data: string): void => {
          if (data === "\r") done("x");
        },
      }),
      { title: "agents", legend: () => ["esc close"], cancelValue: () => "" },
    );
    await result;

    // An identity theme without a `surface` yields no panel arming at all — the
    // frame is exactly the plain card, so no line carries the panel-open SGR.
    for (const line of h.framed()) expect(line.includes(PANEL_OPEN)).toBe(false);
    expect(h.framed()[0]).toContain("agents");
  });

  it("feature-detects: falls back to the anchored mount and warns when the overlay is unsupported", async () => {
    const calls: CustomOptions[] = [];
    const notes: Array<[string, string | undefined]> = [];
    const host = {
      custom: (factory: CustomFactory<string>, options: CustomOptions): Promise<string> => {
        calls.push(options);
        if (options.overlay === true) {
          // An older host without centered-overlay support rejects the mount.
          return Promise.reject(new Error("showOverlay is not a function"));
        }
        return new Promise((resolve) => {
          void Promise.resolve(factory(undefined, IDENTITY_THEME, undefined, resolve)).then(
            (component) => component.handleInput?.("\r"),
          );
        });
      },
      notify: (message: string, level: "warning"): void => {
        notes.push([message, level]);
      },
    } as unknown as OverlayHost;

    const { result } = mountFramedOverlay<string>(
      host,
      (_tui, _theme, _keybindings, done) => ({
        render: (): string[] => ["row"],
        invalidate: (): void => {},
        handleInput: (data: string): void => {
          if (data === "\r") done("anchored-ok");
        },
      }),
      { title: "agents", legend: () => ["esc close"], cancelValue: () => "" },
    );

    expect(await result).toBe("anchored-ok");
    expect(calls[0]?.overlay).toBe(true); // tried the centered overlay first
    expect(calls[1]?.overlay).toBe(false); // then degraded to anchored
    expect(notes[0]?.[0]).toContain("using anchored layout");
    expect(notes[0]?.[1]).toBe("warning");
  });
});
