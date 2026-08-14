import {
  type CancelClaim,
  type KeybindingsManager,
  type OverlayHandle,
  type PointerIntent,
  type RenderedRegion,
  type RenderContext,
  type TuiInputLayer,
  type TUI,
  visibleWidth,
} from "@synthryn/sypi-tui";

import { describe, expect, it, vi } from "vitest";
import { isManagedCommandOutputCaptured } from "../src/core/output-guard.ts";
import {
  activityMessage,
  ActivityService,
  activitySubject,
  adaptLegacyStyledText,
  backgroundSpan,
  card,
  formatDuration,
  genericToolCard,
  hstack,
  mountFramedOverlay,
  mountOverlay,
  modalOverlayMaxHeight,
  modalOverlayOptions,
  modalOverlayWidth,
  openSettingsWorkspace,
  openSettingsWorkspaceCount,
  renderStyledText,
  runBoard,
  rowBudget,
  span,
  styledWidth,
  Tabs,
  tuiComponent,
  reviewPane,
  renderToolCallLine,
  renderToolCard,
  strArg,
} from "../src/core/tui/index.ts";
import type {
  OverlayComponent,
  OverlayFactory,
  OverlayHostOptions,
} from "../src/core/tui/overlay.ts";
import type { BoundTheme } from "../src/core/tui/span.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { TUI as RuntimeTUI } from "../../tui/src/tui.ts";
import { RecordingTerminal } from "../../tui/test/recording-terminal.ts";

const theme: BoundTheme = {
  fg: (color, text) => `<${color}>${text}</${color}>`,
  bg: (color, text) => `[${color}]${text}[/${color}]`,
  bold: (text) => `*${text}*`,
};

function contextForRegions(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: row + region.row, column: column + region.column });
    },
    offset: (rows, columns = 0): RenderContext =>
      contextForRegions(regions, row + rows, column + columns),
  };
}

const identityTheme: BoundTheme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
};

const emptyBoardFactory: OverlayFactory<string> = () => ({
  render: () => [],
  invalidate: () => {},
});

describe("styled text", () => {
  it("renders nested foreground and background roles without changing visible width", () => {
    const text = backgroundSpan("selectedBg", "a", span("accent", "界"), "b");
    expect(renderStyledText(text, theme)).toBe(
      "[selectedBg]a[/selectedBg][selectedBg]<accent>界</accent>[/selectedBg][selectedBg]b[/selectedBg]",
    );
    expect(styledWidth(text)).toBe(4);
  });

  it("adapts a nested root span tree without changing theme precedence or width", () => {
    const legacy = {
      bg: "selectedBg" as const,
      content: ["a", { role: "accent" as const, content: ["界"] }, "b"],
    };
    const adapted = adaptLegacyStyledText(legacy);
    expect(renderStyledText(adapted, theme)).toBe(
      "[selectedBg]a[/selectedBg][selectedBg]<accent>界</accent>[/selectedBg][selectedBg]b[/selectedBg]",
    );
    expect(styledWidth(adapted)).toBe(4);
  });
});

describe("card", () => {
  it("keeps every rendered line inside the requested width", () => {
    const render = card({
      title: span("accent", "long title"),
      status: span("success", "ready"),
      body: ["a body line that cannot fit", "界界界"],
      hint: "enter select",
      theme: identityTheme,
    });
    for (const width of [1, 2, 8, 20, 40]) {
      for (const line of render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });

  it("applies an optional panel background to every complete line", () => {
    const lines = card({
      title: "title",
      body: ["body"],
      theme: identityTheme,
      panelBackground: (line) => `\x1b[40m${line}\x1b[49m`,
    })(30);
    expect(lines).toHaveLength(3);
    expect(lines.every((line) => line.startsWith("\x1b[40m") && line.endsWith("\x1b[49m"))).toBe(
      true,
    );
  });
});

describe("tool card", () => {
  it("reads only string tool arguments for extension targets", () => {
    expect(strArg({ path: "report.txt", count: 3 }, "path")).toBe("report.txt");
    expect(strArg({ path: 3 }, "path")).toBeUndefined();
    expect(strArg(null, "path")).toBeUndefined();
  });

  it("composes generic running, collapsed, and expanded cards", () => {
    const spec = genericToolCard({ target: () => "report.txt" });
    expect(renderToolCallLine("inspect", spec, "report.txt", identityTheme)).toContain(
      "inspect report.txt",
    );

    const input = {
      text: "first\nsecond",
      diff: undefined,
      target: "report.txt",
      isError: false,
      expanded: false,
      durationMs: 300,
    };
    const collapsed = renderToolCard("inspect", spec, input, 60, identityTheme);
    expect(collapsed[0]).toContain("2 lines · 0.3s");
    expect(collapsed.at(-1)).toContain("click to expand");
    const expanded = renderToolCard(
      "inspect",
      spec,
      { ...input, expanded: true },
      60,
      identityTheme,
    );
    expect(expanded.some((line) => line.includes("│ first"))).toBe(true);
    expect(expanded.some((line) => line.includes("│ second"))).toBe(true);
    for (const line of [...collapsed, ...expanded]) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(60);
    }
  });

  it("does not expand a collapsed card just to measure its hint", () => {
    let expanded = false;
    const spec = genericToolCard({
      collapse: () => ["preview"],
      expand: () => {
        expanded = true;
        return ["full output"];
      },
    });

    const lines = renderToolCard(
      "inspect",
      spec,
      {
        text: "large output",
        diff: undefined,
        target: "",
        isError: false,
        expanded: false,
        durationMs: undefined,
      },
      40,
      identityTheme,
    );

    expect(expanded).toBe(false);
    expect(lines.some((line) => line.includes("preview"))).toBe(true);
  });

  it("keeps error detail visible while collapsed", () => {
    const lines = renderToolCard(
      "inspect",
      genericToolCard(),
      {
        text: "failed safely\nmore detail",
        diff: undefined,
        target: "",
        isError: true,
        expanded: false,
        durationMs: undefined,
      },
      30,
      identityTheme,
    );
    expect(lines.some((line) => line.includes("failed safely"))).toBe(true);
    expect(lines.at(-1)).toContain("click to expand");
  });
});

describe("Tabs", () => {
  it("cycles panes and review with keyboard parity", () => {
    const tabs = new Tabs(
      [
        { label: "one", valid: true, body: () => ["first"] },
        { label: "two", valid: false, body: () => ["second"] },
      ],
      { theme: identityTheme, review: () => ["summary"] },
    );

    expect(tabs.handleInput("\t")).toBe("moved");
    expect(tabs.activeIndex).toBe(1);
    expect(tabs.handleInput("\u001b[C")).toBe("moved");
    expect(tabs.onReview).toBe(true);
    expect(tabs.render(40)).toContain("summary");
    const regions: RenderedRegion[] = [];
    tabs.render(40, contextForRegions(regions));
    expect(regions.every((region) => region.activateOnRelease)).toBe(true);
    expect(tabs.handleInput("\u001b[D")).toBe("moved");
    expect(tabs.activeIndex).toBe(1);
    expect(tabs.handleInput("\u001b")).toBe("cancel");
    expect(tabs.handleInput("x")).toBe("ignored");
  });

  it("renders review rows and remains width-safe", () => {
    const review = reviewPane(
      [
        { label: "complete", value: "choice", valid: true },
        { label: "pending", value: "", valid: false },
      ],
      identityTheme,
    );
    const tabs = new Tabs([{ label: "very long label", valid: true, body: review }], {
      theme: identityTheme,
    });

    for (const line of tabs.render(12)) expect(visibleWidth(line)).toBeLessThanOrEqual(12);
    expect(review(40)[1]).toContain("pending: not set");
  });
});

describe("tuiComponent", () => {
  it("caches by width and state key, clamps output, and forwards lifecycle methods", () => {
    let state = "one";
    const render = vi.fn<() => string[]>(() => ["far too long"]);
    const input = vi.fn<(data: string) => void>();
    const dispose = vi.fn<() => void>();
    const component = tuiComponent({
      render,
      stateKey: () => state,
      handleInput: input,
      dispose,
    });

    expect(component.render(4).map(stripAnsi)).toEqual(["far…"]);
    expect(component.render(4).map(stripAnsi)).toEqual(["far…"]);
    expect(render).toHaveBeenCalledTimes(1);
    state = "two";
    component.render(4);
    expect(render).toHaveBeenCalledTimes(2);
    component.invalidate();
    component.render(4);
    expect(render).toHaveBeenCalledTimes(3);
    component.handleInput?.("x");
    component.dispose?.();
    expect(input).toHaveBeenCalledWith("x");
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("republishes pointer regions into each contextual frame", () => {
    const render = vi.fn<(width: number, context?: RenderContext) => string[]>(
      (_width, context): string[] => {
        context?.publish({
          id: "cached-action",
          column: 0,
          row: 0,
          width: 4,
          height: 1,
          handlePointer: (): void => {},
        });
        return ["okay"];
      },
    );
    const component = tuiComponent({ render });
    const first: RenderedRegion[] = [];
    const second: RenderedRegion[] = [];

    component.render(8, contextForRegions(first));
    component.render(8, contextForRegions(second));

    expect(render).toHaveBeenCalledTimes(2);
    expect(first).toEqual([expect.objectContaining({ id: "cached-action" })]);
    expect(second).toEqual([expect.objectContaining({ id: "cached-action" })]);
  });
});

describe("mountOverlay", () => {
  it("forces overlay mode and resolves through the component callback", async () => {
    let submit: (() => void) | undefined;
    let overlay = false;
    const controller = mountOverlay(
      {
        custom: async <T>(
          factory: OverlayFactory<T>,
          options?: OverlayHostOptions & { overlay?: boolean },
        ): Promise<T> => {
          overlay = options?.overlay === true;
          let resolveResult: ((value: T) => void) | undefined;
          const result = new Promise<T>((resolve) => {
            resolveResult = resolve;
          });
          await factory({} as TUI, {} as Theme, {} as KeybindingsManager, (value) =>
            resolveResult?.(value),
          );
          return result;
        },
      },
      (_tui, _theme, _keybindings, done) => {
        submit = () => done("submitted");
        return { render: () => [], invalidate: () => {} };
      },
      { cancelValue: () => "cancelled" },
    );
    expect(overlay).toBe(true);
    submit?.();
    expect(await controller.result).toBe("submitted");
  });

  it("cancels before host mount and hides a handle created afterward", async () => {
    let invokeFactory: (() => void) | undefined;
    let hidden = false;
    const controller = mountOverlay(
      {
        custom: <T>(
          factory: OverlayFactory<T>,
          options?: OverlayHostOptions & { overlay?: boolean },
        ): Promise<T> => {
          let resolveResult: ((value: T) => void) | undefined;
          const result = new Promise<T>((resolve) => {
            resolveResult = resolve;
          });
          invokeFactory = () => {
            void factory({} as TUI, {} as Theme, {} as KeybindingsManager, (value) =>
              resolveResult?.(value),
            );
            const handle: OverlayHandle = {
              hide: () => (hidden = true),
              setHidden: () => {},
              isHidden: () => false,
              focus: () => {},
              unfocus: () => {},
              isFocused: () => false,
            };
            options?.onHandle?.(handle);
          };
          return result;
        },
      },
      () => ({ render: () => [], invalidate: () => {} }),
      { cancelValue: () => "cancelled" },
    );
    controller.cancel();
    invokeFactory?.();
    expect(await controller.result).toBe("cancelled");
    expect(hidden).toBe(true);
  });
});

describe("mountFramedOverlay", () => {
  it("opens Settings in one fullscreen workspace and settles its lifecycle", async () => {
    let complete: (() => void) | undefined;
    let hostOptions: (OverlayHostOptions & { overlay?: boolean }) | undefined;
    let closed = 0;
    const workspace = openSettingsWorkspace<string | undefined>({
      host: {
        custom: <T>(
          factory: OverlayFactory<T>,
          options?: OverlayHostOptions & { overlay?: boolean },
        ): Promise<T> => {
          hostOptions = options;
          return new Promise<T>((resolve) => {
            void factory({} as TUI, {} as Theme, {} as KeybindingsManager, resolve);
          });
        },
      },
      factory: (_tui, _theme, _keybindings, finish) => {
        complete = () => finish(undefined);
        return { render: () => [], invalidate: () => {} };
      },
      frame: {
        title: "Settings",
        cancelValue: () => "cancelled",
        viewport: () => ({ columns: 80, rows: 24 }),
      },
      onClose: () => {
        closed += 1;
      },
    });

    expect(openSettingsWorkspaceCount()).toBe(1);
    expect(isManagedCommandOutputCaptured()).toBe(true);
    expect(workspace.phase()).toBe("open");
    expect(hostOptions?.overlay).toBe(true);
    const overlayOptions = hostOptions?.overlayOptions;
    expect(typeof overlayOptions).toBe("function");
    expect(typeof overlayOptions === "function" ? overlayOptions() : undefined).toMatchObject({
      anchor: "center",
      fullscreen: true,
      pointerPolicy: "full",
      width: 80,
      maxHeight: "100%",
    });

    complete?.();
    expect(await workspace.result).toBeUndefined();
    expect(workspace.phase()).toBe("closed");
    expect(openSettingsWorkspaceCount()).toBe(0);
    expect(isManagedCommandOutputCaptured()).toBe(false);
    expect(closed).toBe(1);
  });

  it("owns responsive row budgets and horizontal composition", () => {
    expect(rowBudget(undefined)).toBe(12);
    expect(rowBudget(6)).toBe(3);
    expect(rowBudget(14)).toBe(9);
    expect(rowBudget(40)).toBe(12);
    expect(
      hstack(
        [
          { child: () => ["map"], size: 3 },
          { child: (width) => [`legend:${width}`], size: "grow" },
        ],
        { gap: 2 },
      )(20),
    ).toEqual(["map  legend:15"]);
  });

  it("maps semantic modal sizes to responsive centered geometry", () => {
    const expectedWidths = {
      small: [20, 36, 60],
      medium: [20, 56, 90],
      large: [20, 72, 120],
      full: [20, 80, 160],
    } as const;
    const columns = [20, 80, 160] as const;
    for (const size of ["small", "medium", "large", "full"] as const) {
      for (const [index, width] of columns.entries()) {
        expect(modalOverlayWidth(size, width)).toBe(expectedWidths[size][index]);
        expect(modalOverlayOptions(size, { columns: width, rows: 24 })).toEqual({
          anchor: "center",
          width: expectedWidths[size][index],
          maxHeight:
            size === "small"
              ? "60%"
              : size === "medium"
                ? "80%"
                : size === "large"
                  ? "90%"
                  : "100%",
          dimBackground: true,
          ...(size === "full" ? { fullscreen: true } : {}),
        });
      }
    }
    expect(modalOverlayMaxHeight("medium", 24)).toBe("80%");
    expect(modalOverlayOptions("large", { columns: 20, rows: 10 })).toEqual({
      anchor: "center",
      width: 20,
      maxHeight: "100%",
      dimBackground: true,
    });
  });

  it("keeps keyboard and pointer focus through every modal footprint", async () => {
    for (const [size, columns] of [
      ["small", 20],
      ["medium", 80],
      ["large", 80],
      ["full", 160],
    ] as const) {
      let mounted: OverlayComponent | undefined;
      let options: (OverlayHostOptions & { overlay?: boolean }) | undefined;
      let hidden = false;
      const keyboard = vi.fn<(data: string) => void>();
      const pointer = vi.fn<TuiInputLayer["handleInput"]>();
      const controller = mountFramedOverlay(
        {
          custom: async <T>(
            factory: OverlayFactory<T>,
            hostOptions?: OverlayHostOptions & { overlay?: boolean },
          ): Promise<T> => {
            options = hostOptions;
            return new Promise<T>((resolve) => {
              void Promise.resolve(
                factory({} as TUI, {} as Theme, {} as KeybindingsManager, resolve),
              ).then((component) => {
                mounted = component;
                hostOptions?.onHandle?.({
                  hide: () => {
                    hidden = true;
                  },
                  setHidden: () => {},
                  isHidden: () => false,
                  focus: () => {},
                  unfocus: () => {},
                  isFocused: () => true,
                });
                return undefined;
              });
            });
          },
        },
        () => ({
          render: () => ["board"],
          invalidate: () => {},
          handleInput: keyboard,
          inputLayer: { pointerPolicy: "full", handleInput: pointer },
          pointerPolicy: "full",
        }),
        {
          title: "board",
          size,
          cancelValue: () => "cancelled",
          viewport: () => ({ columns, rows: 24 }),
        },
      );

      await vi.waitFor(() => expect(mounted).toBeDefined());
      expect(options?.overlay).toBe(true);
      const overlayOptions = options?.overlayOptions;
      expect(typeof overlayOptions).toBe("function");
      expect(typeof overlayOptions === "function" ? overlayOptions() : undefined).toEqual(
        modalOverlayOptions(size, { columns, rows: 24 }),
      );
      mounted?.handleInput?.("j");
      const click = {
        type: "pointer" as const,
        action: "press" as const,
        button: 0,
        rawButton: 0,
        column: 0,
        row: 0,
        data: "",
      };
      mounted?.inputLayer?.handleInput(click);
      expect(keyboard).toHaveBeenCalledWith("j");
      expect(pointer).toHaveBeenCalledWith(click);
      controller.cancel();
      expect(await controller.result).toBe("cancelled");
      expect(hidden).toBe(true);
    }
  });

  it("derives responsive centered dimensions", () => {
    expect(modalOverlayWidth("small", undefined)).toBe("45%");
    expect(modalOverlayWidth("small", 20)).toBe(20);
    expect(modalOverlayWidth("small", 80)).toBe(36);
    expect(modalOverlayWidth("small", 200)).toBe(60);
    expect(modalOverlayMaxHeight("small", 19)).toBe("100%");
    expect(modalOverlayMaxHeight("small", 20)).toBe("60%");
    expect(modalOverlayOptions("medium", { columns: 80, rows: 24 })).toEqual({
      anchor: "center",
      width: 56,
      maxHeight: "80%",
      dimBackground: true,
    });
    expect(modalOverlayOptions("large")).toEqual({
      anchor: "center",
      width: "90%",
      maxHeight: "90%",
      dimBackground: true,
      minWidth: 60,
    });
  });

  it("frames live chrome and forwards component lifecycle", async () => {
    let mounted: OverlayComponent | undefined;
    let hostOptions: (OverlayHostOptions & { overlay?: boolean }) | undefined;
    let submit: (() => void) | undefined;
    let legend = "enter select";
    const render = vi.fn<(width: number) => string[]>((width) => [`body ${width}`]);
    const input = vi.fn<(data: string) => void>();
    const typedInput = vi.fn<TuiInputLayer["handleInput"]>();
    const invalidate = vi.fn<() => void>();
    const dispose = vi.fn<() => void>();
    const activate = vi.fn<(intent: PointerIntent) => void>();
    let pointerPolicy: "click-only" | "full" | undefined;
    const activeInputLayer: TuiInputLayer = { pointerPolicy: "full", handleInput: typedInput };
    const activeCancelClaim: CancelClaim = {
      rung: "focused-layer",
      isActive: () => true,
      settle: () => {},
    };
    let inputLayer: TuiInputLayer | undefined;
    let cancelClaim: CancelClaim | undefined;
    let wantsKeyRelease: boolean | undefined;
    const controller = mountFramedOverlay(
      {
        custom: async <T>(
          factory: OverlayFactory<T>,
          options?: OverlayHostOptions & { overlay?: boolean },
        ): Promise<T> => {
          hostOptions = options;
          let resolveResult: ((value: T) => void) | undefined;
          const result = new Promise<T>((resolve) => {
            resolveResult = resolve;
          });
          mounted = await factory(
            {} as TUI,
            {
              fg: (_color: string, text: string) => text,
              bg: (_color: string, text: string) => text,
              bold: (text: string) => text,
            } as Theme,
            {} as KeybindingsManager,
            (value) => resolveResult?.(value),
          );
          return result;
        },
      },
      (_tui, _theme, _keybindings, done) => {
        submit = () => done("submitted");
        return {
          render: (width, context) => {
            context?.publish({
              id: "choice",
              column: 1,
              row: 1,
              width: 8,
              height: 1,
              handlePointer: activate,
            });
            return render(width);
          },
          handleInput: input,
          get inputLayer(): TuiInputLayer | undefined {
            return inputLayer;
          },
          get cancelClaim(): CancelClaim | undefined {
            return cancelClaim;
          },
          get pointerPolicy(): "click-only" | "full" | undefined {
            return pointerPolicy;
          },
          invalidate,
          dispose,
          get wantsKeyRelease(): boolean | undefined {
            return wantsKeyRelease;
          },
        };
      },
      {
        title: "questions",
        legend: () => [legend],
        cancelValue: () => "cancelled",
        viewport: () => ({ columns: 80, rows: 24 }),
      },
    );

    await vi.waitFor(() => expect(mounted).toBeDefined());
    expect(hostOptions?.overlay).toBe(true);
    expect(
      typeof hostOptions?.overlayOptions === "function"
        ? hostOptions.overlayOptions()
        : hostOptions?.overlayOptions,
    ).toEqual({ anchor: "center", width: 56, maxHeight: "80%", dimBackground: true });
    const regions: Array<RenderedRegion & { readonly column: number; readonly row: number }> = [];
    const renderContext = (rowOffset = 0, columnOffset = 0): RenderContext => ({
      publish: (region) => {
        regions.push({
          ...region,
          column: columnOffset + region.column,
          row: rowOffset + region.row,
        });
      },
      offset: (rows, columns = 0) => renderContext(rowOffset + rows, columnOffset + columns),
    });
    expect(mounted?.render(40, renderContext()).join("\n")).toContain("questions");
    expect(mounted?.render(40).join("\n")).toContain("enter select");
    legend = "esc cancel";
    expect(mounted?.render(40).join("\n")).toContain("esc cancel");
    expect(render).toHaveBeenCalledWith(34);
    expect(regions).toEqual([
      expect.objectContaining({ id: "choice", column: 5, row: 3, width: 8, height: 1 }),
    ]);
    regions.at(0)?.handlePointer({ kind: "activate", column: 5, row: 3 });
    expect(activate).toHaveBeenCalledWith({ kind: "activate", column: 5, row: 3 });
    expect(mounted?.inputLayer).toBeUndefined();
    expect(mounted?.cancelClaim).toBeDefined();
    expect(mounted?.pointerPolicy).toBeUndefined();
    expect(mounted?.wantsKeyRelease).toBeUndefined();
    inputLayer = activeInputLayer;
    cancelClaim = activeCancelClaim;
    pointerPolicy = "full";
    wantsKeyRelease = true;
    expect(mounted?.inputLayer).toBe(activeInputLayer);
    mounted?.inputLayer?.handleInput({ type: "key", data: "x" });
    expect(typedInput).toHaveBeenCalledWith({ type: "key", data: "x" });
    expect(mounted?.cancelClaim).toBe(activeCancelClaim);
    expect(mounted?.pointerPolicy).toBe("full");
    expect(mounted?.wantsKeyRelease).toBe(true);
    mounted?.handleInput?.("x");
    mounted?.invalidate();
    mounted?.dispose?.();
    mounted?.dispose?.();
    expect(input).toHaveBeenCalledWith("x");
    expect(invalidate).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    submit?.();
    expect(await controller.result).toBe("submitted");
  });

  it("gives framed content without a cancel contract a backdrop cancel claim", async () => {
    let mounted: OverlayComponent | undefined;
    const keyboard = vi.fn<(data: string) => void>();
    const controller = mountFramedOverlay(
      {
        custom: async <T>(factory: OverlayFactory<T>): Promise<T> =>
          new Promise<T>((resolve) => {
            void Promise.resolve(
              factory({} as TUI, {} as Theme, {} as KeybindingsManager, resolve),
            ).then((component) => {
              mounted = component;
              return undefined;
            });
          }),
      },
      () => ({ render: () => ["body"], handleInput: keyboard, invalidate: () => {} }),
      { title: "questions", cancelValue: () => "cancelled" },
    );

    await vi.waitFor(() => expect(mounted).toBeDefined());
    const claim = mounted?.cancelClaim;
    expect(claim?.isActive()).toBe(true);
    claim?.settle({ kind: "keyboard", data: "\x1b" });
    expect(keyboard).toHaveBeenCalledWith("\x1b");
    expect(claim?.isActive()).toBe(true);
    claim?.settle({ kind: "pointer", data: "", column: 0, row: 0 });
    expect(await controller.result).toBe("cancelled");
  });

  it("restores pointer dismissal when a framed modal becomes interactive", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const runtime = new RuntimeTUI(terminal);
    runtime.start();
    let mounted: OverlayComponent | undefined;
    let active = false;
    try {
      const controller = mountFramedOverlay(
        {
          custom: async <T>(
            factory: OverlayFactory<T>,
            options?: OverlayHostOptions & { overlay?: boolean },
          ): Promise<T> =>
            new Promise<T>((resolve) => {
              let handle: OverlayHandle | undefined;
              void Promise.resolve(
                factory(
                  runtime,
                  {
                    fg: (_color: string, text: string): string => text,
                    bg: (_color: string, text: string): string => text,
                    bold: (text: string): string => text,
                  } as Theme,
                  {} as KeybindingsManager,
                  (value): void => {
                    handle?.hide();
                    resolve(value);
                  },
                ),
              ).then((component) => {
                mounted = component;
                const overlayOptions =
                  typeof options?.overlayOptions === "function"
                    ? options.overlayOptions()
                    : options?.overlayOptions;
                handle = runtime.showOverlay(component, overlayOptions);
                return component;
              });
            }),
        },
        (_tui, _theme, _keybindings, done) => {
          const pointer = vi.fn<TuiInputLayer["handleInput"]>();
          const cancelClaim: CancelClaim = {
            rung: "focused-layer",
            isActive: () => active,
            settle: () => done("dismissed"),
          };
          return {
            render: () => ["loading"],
            invalidate: () => {},
            get cancelClaim(): CancelClaim | undefined {
              return active ? cancelClaim : undefined;
            },
            get inputLayer(): TuiInputLayer | undefined {
              return active ? { pointerPolicy: "full", handleInput: pointer } : undefined;
            },
            get pointerPolicy(): "full" | undefined {
              return active ? "full" : undefined;
            },
          };
        },
        { title: "loading", cancelValue: () => "cancelled" },
      );

      await vi.waitFor(() => expect(mounted).toBeDefined());
      active = true;
      runtime.requestRender();
      await runtime.waitForRenderForTest();
      expect(mounted?.pointerPolicy).toBe("full");

      terminal.sendInput("\x1b[<0;1;1M");
      await expect(controller.result).resolves.toBe("dismissed");
    } finally {
      runtime.stop();
    }
  });

  it("retries once as anchored after centered rejection", async () => {
    const overlays: Array<boolean | undefined> = [];
    const notify = vi.fn<(message: string, level: "warning") => void>();
    let mounted: OverlayComponent | undefined;
    let submit: (() => void) | undefined;
    const controller = mountFramedOverlay(
      {
        notify,
        custom: async <T>(
          factory: OverlayFactory<T>,
          options?: OverlayHostOptions & { overlay?: boolean },
        ): Promise<T> => {
          overlays.push(options?.overlay);
          if (options?.overlay === true) throw new Error("unsupported");
          let resolveResult: ((value: T) => void) | undefined;
          const result = new Promise<T>((resolve) => {
            resolveResult = resolve;
          });
          mounted = await factory(
            {} as TUI,
            {
              fg: (_color: string, text: string) => text,
              bg: (_color: string, text: string) => text,
              bold: (text: string) => text,
            } as Theme,
            {} as KeybindingsManager,
            (value) => resolveResult?.(value),
          );
          return result;
        },
      },
      (_tui, _theme, _keybindings, done) => {
        submit = () => done("anchored");
        return { render: () => ["body"], invalidate: () => {} };
      },
      { title: "questions", cancelValue: () => "cancelled" },
    );

    await vi.waitFor(() => expect(mounted).toBeDefined());
    expect(overlays).toEqual([true, false]);
    expect(notify).toHaveBeenCalledWith("tui: unsupported; using anchored layout", "warning");
    expect(mounted?.render(30).join("\n")).toContain("questions");
    submit?.();
    expect(await controller.result).toBe("anchored");
  });

  it("settles cancellation without starting anchored fallback", async () => {
    let rejectCentered: ((reason: Error) => void) | undefined;
    let customCalls = 0;
    const custom = <T>(
      _factory: OverlayFactory<T>,
      _options?: OverlayHostOptions & { overlay?: boolean },
    ): Promise<T> => {
      customCalls += 1;
      return new Promise<T>((_resolve, reject) => {
        rejectCentered = reject;
      });
    };
    const cancelValue = vi.fn<() => string>(() => "cancelled");
    const controller = mountFramedOverlay(
      { custom },
      () => ({ render: () => [], invalidate: () => {} }),
      { title: "questions", cancelValue },
    );
    controller.cancel();
    rejectCentered?.(new Error("unsupported"));

    expect(await controller.result).toBe("cancelled");
    expect(customCalls).toBe(1);
    expect(cancelValue).toHaveBeenCalledOnce();
  });
});

describe("runBoard", () => {
  it("keeps overlay, dialog, and headless presentation parity", async () => {
    const overlay = vi.fn<() => void>();
    const dialog = vi.fn<() => Promise<string>>(async () => "dialog value");
    const headless = vi.fn<() => string>(() => "headless value");
    const host = {
      custom: async <T>(
        _factory: OverlayFactory<T>,
        _options?: OverlayHostOptions & { overlay?: boolean },
      ): Promise<T> => {
        overlay();
        return "overlay value" as T;
      },
    };
    const frame = { title: "questions", cancelValue: () => "cancelled" };

    await expect(
      runBoard({
        runtime: { hasUI: true, mode: "tui" },
        host,
        factory: emptyBoardFactory,
        frame,
        dialog,
        headless,
      }),
    ).resolves.toEqual({ route: "overlay", value: "overlay value" });
    expect(overlay).toHaveBeenCalledOnce();
    expect(dialog).not.toHaveBeenCalled();
    expect(headless).not.toHaveBeenCalled();

    await expect(
      runBoard({
        runtime: { hasUI: true, mode: "rpc" },
        host,
        factory: emptyBoardFactory,
        frame,
        dialog,
        headless,
      }),
    ).resolves.toEqual({ route: "dialog", value: "dialog value" });
    expect(overlay).toHaveBeenCalledOnce();
    expect(dialog).toHaveBeenCalledOnce();
    expect(headless).not.toHaveBeenCalled();

    await expect(
      runBoard({
        runtime: { hasUI: false, mode: "tui" },
        host,
        factory: emptyBoardFactory,
        frame,
        dialog,
        headless,
      }),
    ).resolves.toEqual({ route: "headless", value: "headless value" });
    expect(overlay).toHaveBeenCalledOnce();
    expect(dialog).toHaveBeenCalledOnce();
    expect(headless).toHaveBeenCalledOnce();
  });
});

describe("ActivityService", () => {
  it("bridges declaration and live-call lifecycle to subscribers", () => {
    const service = new ActivityService(() => 123);
    const seen: Array<string | undefined> = [];
    const unsubscribe = service.subscribe((current) => seen.push(current?.subject));
    service.declare("read", { verb: "reading", subject: (args) => String(args) });

    expect(service.begin("call-1", "read", "/repo/one.ts")).toBe(true);
    service.update("call-1", "/repo/two.ts");
    expect(service.current()).toEqual({
      id: "call-1",
      tool: "read",
      verb: "reading",
      subject: "two.ts",
      startedAt: 123,
    });
    service.end("call-1");
    unsubscribe();
    expect(seen).toEqual([undefined, "one.ts", "two.ts", undefined]);
  });

  it("keeps newest live call current and restores previous work when it ends", () => {
    const service = new ActivityService(() => 1);
    service.declare("read", { verb: "reading" });
    service.begin("first", "read");
    service.begin("second", "read");
    expect(service.current()?.id).toBe("second");
    service.end("second");
    expect(service.current()?.id).toBe("first");
  });

  it("does not leak leading environment values", () => {
    expect(activitySubject("TOKEN=hunter2 /usr/bin/npm run check")).toBe("npm");
    expect(activitySubject("TOKEN='hunter two' /usr/bin/npm run check")).toBe("npm");
    expect(activitySubject("TOKEN='incomplete secret")).toBe("");
  });

  it("returns an unregister function that cannot remove a newer declaration", () => {
    const service = new ActivityService();
    const unregisterOld = service.declare("read", { verb: "old" });
    service.declare("read", { verb: "new" });
    unregisterOld();
    expect(service.phrase("read", {})).toEqual({ verb: "new", subject: "" });
  });
});

describe("activityMessage", () => {
  it("drops elapsed and subject before truncating the verb", () => {
    const phrase = { verb: "reading", subject: "manager.ts" };
    expect(activityMessage(phrase, 40, 12_000)).toBe("reading manager.ts · 12s");
    expect(activityMessage(phrase, 18, 12_000)).toBe("reading manager.ts");
    expect(activityMessage(phrase, 8, 12_000)).toBe("reading");
    expect(stripAnsi(activityMessage(phrase, 4, 12_000))).toBe("rea…");
  });
});

describe("formatDuration", () => {
  it("formats compact tool-card elapsed time", () => {
    expect(formatDuration(300)).toBe("0.3s");
    expect(formatDuration(64_000)).toBe("1m04s");
    expect(formatDuration(-1)).toBe("0.0s");
  });
});
