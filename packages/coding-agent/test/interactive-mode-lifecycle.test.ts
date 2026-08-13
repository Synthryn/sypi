import {
  type Component,
  type KeybindingsManager,
  type OverlayHandle,
  type OverlayOptions,
  type RenderContext,
  type TuiInputLayer,
  Container,
  TUI,
} from "@synthryn/sypi-tui";

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme, type Theme } from "../src/modes/interactive/theme/theme.ts";

type CustomSurfaceOptions = {
  overlay?: boolean;
  overlayOptions?: OverlayOptions | (() => OverlayOptions);
  onHandle?: (handle: OverlayHandle) => void;
};

type CustomSurfaceFactory<T> = (
  tui: TUI,
  theme: Theme,
  keybindings: KeybindingsManager,
  done: (result: T) => void,
) => Component | Promise<Component>;

type CustomSurfaceMethods = {
  showExtensionCustom<T>(
    this: InteractiveMode,
    factory: CustomSurfaceFactory<T>,
    options?: CustomSurfaceOptions,
  ): Promise<T>;
  cancelCustomSurfaceMounts(this: InteractiveMode): void;
  resetExtensionUI(this: InteractiveMode): void;
  stop(this: InteractiveMode): void;
};

type SurfaceFixture = {
  readonly context: Record<string, unknown>;
  readonly editor: SurfaceComponent;
  readonly editorContainer: Container;
  readonly terminal: VirtualTerminal;
  readonly ui: TUI;
  readonly warnings: ReturnType<typeof vi.fn<(message: string) => void>>;
};

class SurfaceComponent implements Component {
  private readonly label: string;
  focused = false;
  readonly input: string[] = [];
  disposeCalls = 0;
  rawInputCalls = 0;
  timerTicks = 0;
  private readonly timer: ReturnType<typeof setInterval> | undefined;
  private readonly removeInputListener: (() => void) | undefined;
  private readonly throwOnDispose: boolean;

  constructor(
    label: string,
    options: { tui?: TUI; trackResources?: boolean; throwOnDispose?: boolean } = {},
  ) {
    this.label = label;
    this.throwOnDispose = options.throwOnDispose ?? false;
    if (options.trackResources && options.tui) {
      this.timer = setInterval(() => {
        this.timerTicks += 1;
      }, 10);
      this.removeInputListener = options.tui.addInputListener(() => {
        this.rawInputCalls += 1;
        return undefined;
      });
    }
  }

  handleInput(data: string): void {
    this.input.push(data);
  }

  getText(): string {
    return this.label;
  }

  setText(_text: string): void {}

  render(): string[] {
    return [this.label];
  }

  invalidate(): void {}

  dispose(): void {
    this.disposeCalls += 1;
    if (this.timer) clearInterval(this.timer);
    this.removeInputListener?.();
    if (this.throwOnDispose) throw new Error(`${this.label} dispose failed`);
  }
}

class PointerSurface implements Component {
  focused = false;
  activations = 0;
  readonly keys: string[] = [];
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") this.keys.push(event.data);
    },
  };

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "continue",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind === "activate") this.activations += 1;
      },
    });
    return ["continue"];
  }

  invalidate(): void {}
}

const methods = InteractiveMode.prototype as unknown as CustomSurfaceMethods;

function createFixture(columns = 80): SurfaceFixture {
  const terminal = new VirtualTerminal(columns, 24);
  const ui = new TUI(terminal);
  const editor = new SurfaceComponent("editor");
  const editorContainer = new Container();
  editorContainer.addChild(editor);
  ui.addChild(editorContainer);
  ui.setFocus(editor);
  ui.start();
  const warnings = vi.fn<(message: string) => void>();
  const context = Object.assign(
    Object.create(InteractiveMode.prototype) as Record<string, unknown>,
    {
      ui,
      editor,
      editorContainer,
      keybindings: {} as KeybindingsManager,
      showWarning: warnings,
    },
  );
  return { context, editor, editorContainer, terminal, ui, warnings };
}

function showSurface<T>(
  fixture: SurfaceFixture,
  factory: CustomSurfaceFactory<T>,
  options?: CustomSurfaceOptions,
): Promise<T> {
  return methods.showExtensionCustom.call(
    fixture.context as unknown as InteractiveMode,
    factory,
    options,
  ) as Promise<T>;
}

async function settleFactory(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function configureResetContext(fixture: SurfaceFixture): void {
  Object.assign(fixture.context, {
    clearExtensionTerminalInputListeners: vi.fn<() => void>(),
    clearExtensionFooter: vi.fn<() => void>(),
    setExtensionHeader: vi.fn<(factory: undefined) => void>(),
    clearExtensionWidgets: vi.fn<() => void>(),
    footerDataProvider: { clearExtensionStatuses: vi.fn<() => void>() },
    autocompleteProviderWrappers: [],
    setCustomEditorComponent: vi.fn<(factory: undefined) => void>(),
    setupAutocompleteProvider: vi.fn<() => void>(),
    defaultEditor: {},
    updateTerminalTitle: vi.fn<() => void>(),
    setWorkingIndicator: vi.fn<() => void>(),
    setHiddenThinkingLabel: vi.fn<() => void>(),
    activeStatusIndicator: undefined,
  });
}

function configureStopContext(fixture: SurfaceFixture): ReturnType<typeof vi.spyOn> {
  Object.assign(fixture.context, {
    isStopped: false,
    runtimeHost: { session: { settingsManager: { getShowTerminalProgress: () => false } } },
    clearStatusIndicator: vi.fn<() => void>(),
    streamingRenderGate: { clear: vi.fn<() => void>() },
    themeController: { disableAutoSync: vi.fn<() => void>() },
    clearExtensionTerminalInputListeners: vi.fn<() => void>(),
    notificationCenter: { dispose: vi.fn<() => void>() },
    herdrReporter: { dispose: vi.fn<() => Promise<void>>().mockResolvedValue(undefined) },
    footerDataProvider: { dispose: vi.fn<() => void>() },
    unsubscribe: undefined,
    unregisterSignalHandlers: vi.fn<() => void>(),
    isInitialized: true,
  });
  return vi.spyOn(fixture.ui, "dispose");
}

beforeAll(() => {
  initTheme("dark");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("InteractiveMode custom surface transactions", () => {
  test("hides only completed overlay when stacked surfaces settle out of order", async () => {
    const fixture = createFixture();
    let finishFirst: ((result: string) => void) | undefined;
    let finishSecond: ((result: string) => void) | undefined;
    const first = new SurfaceComponent("first");
    const second = new SurfaceComponent("second");
    try {
      const firstResult = showSurface(
        fixture,
        (_tui, _theme, _keybindings, done) => {
          finishFirst = done;
          return first;
        },
        { overlay: true },
      );
      await settleFactory();
      const secondResult = showSurface(
        fixture,
        (_tui, _theme, _keybindings, done) => {
          finishSecond = done;
          return second;
        },
        { overlay: true },
      );
      await settleFactory();

      finishFirst?.("first");
      await expect(firstResult).resolves.toBe("first");
      fixture.terminal.sendInput("next");

      expect(first.disposeCalls).toBe(1);
      expect(second.focused).toBe(true);
      expect(second.input).toEqual(["next"]);
      finishSecond?.("second");
      await expect(secondResult).resolves.toBe("second");
      expect(second.disposeCalls).toBe(1);
    } finally {
      fixture.ui.dispose();
    }
  });

  test("routes a narrow custom overlay through one keyboard and pointer authority", async () => {
    const fixture = createFixture(20);
    const surface = new PointerSurface();
    let finish: ((result: undefined) => void) | undefined;
    try {
      const result = showSurface(
        fixture,
        (_tui, _theme, _keybindings, done) => {
          finish = done;
          return surface;
        },
        { overlay: true, overlayOptions: { fullscreen: true, pointerPolicy: "full" } },
      );
      await settleFactory();
      await fixture.terminal.waitForRender();
      fixture.terminal.sendInput("keyboard");
      // One-line fullscreen boards are vertically centered (row 12 of the
      // 24-row fixture); the surface's pointer region sits there.
      fixture.terminal.sendInput("\x1b[<0;1;12M");

      expect(surface.keys).toEqual(["keyboard"]);
      expect(surface.activations).toBe(1);
      finish?.(undefined);
      await expect(result).resolves.toBeUndefined();
      expect(fixture.editor.focused).toBe(true);
    } finally {
      fixture.ui.dispose();
    }
  });

  test("settles synchronous completion before factory return and disposes delayed component once", async () => {
    const fixture = createFixture();
    const surface = new SurfaceComponent("synchronous");
    try {
      const result = showSurface(fixture, (_tui, _theme, _keybindings, done) => {
        done("settled");
        return surface;
      });

      await expect(result).resolves.toBe("settled");
      await settleFactory();
      expect(surface.disposeCalls).toBe(1);
      expect(fixture.editorContainer.children).toEqual([fixture.editor]);
    } finally {
      fixture.ui.dispose();
    }
  });

  test("does not restore a stale editor surface after newer surface takes focus", async () => {
    const fixture = createFixture();
    let finishOuter: ((result: string) => void) | undefined;
    let finishInner: ((result: string) => void) | undefined;
    const outer = new SurfaceComponent("outer");
    const inner = new SurfaceComponent("inner");
    try {
      const outerResult = showSurface(fixture, (_tui, _theme, _keybindings, done) => {
        finishOuter = done;
        return outer;
      });
      await settleFactory();
      const innerResult = showSurface(fixture, (_tui, _theme, _keybindings, done) => {
        finishInner = done;
        return inner;
      });
      await settleFactory();

      finishOuter?.("outer");
      await expect(outerResult).resolves.toBe("outer");
      expect(fixture.editorContainer.children).toHaveLength(1);
      expect((fixture.editorContainer.children[0] as { component?: Component }).component).toBe(
        inner,
      );
      expect(inner.focused).toBe(true);
      finishInner?.("inner");
      await expect(innerResult).resolves.toBe("inner");
      expect(fixture.editorContainer.children).toEqual([fixture.editor]);
    } finally {
      fixture.ui.dispose();
    }
  });

  test("rejects factory and handle failures after transactional cleanup", async () => {
    const fixture = createFixture();
    const handleFailureSurface = new SurfaceComponent("handle");
    try {
      await expect(
        showSurface(fixture, async () => Promise.reject(new Error("factory failed"))),
      ).rejects.toThrow("factory failed");
      expect(fixture.editorContainer.children).toEqual([fixture.editor]);

      await expect(
        showSurface(fixture, () => handleFailureSurface, {
          overlay: true,
          onHandle: () => {
            throw new Error("handle failed");
          },
        }),
      ).rejects.toThrow("handle failed");
      expect(handleFailureSurface.disposeCalls).toBe(1);
      expect(fixture.ui.hasOverlay()).toBe(false);
    } finally {
      fixture.ui.dispose();
    }
  });

  test("cleans listener and timer once when repeated completion and reset race", async () => {
    vi.useFakeTimers();
    const fixture = createFixture();
    const surface = new SurfaceComponent("tracked", { tui: fixture.ui, trackResources: true });
    let finish: ((result: string) => void) | undefined;
    try {
      const result = showSurface(fixture, (_tui, _theme, _keybindings, done) => {
        finish = done;
        return surface;
      });
      await settleFactory();
      finish?.("done");
      finish?.("again");
      methods.cancelCustomSurfaceMounts.call(fixture.context as unknown as InteractiveMode);
      await expect(result).resolves.toBe("done");

      fixture.terminal.sendInput("after");
      vi.advanceTimersByTime(100);
      expect(surface.disposeCalls).toBe(1);
      expect(surface.rawInputCalls).toBe(0);
      expect(surface.timerTicks).toBe(0);
    } finally {
      fixture.ui.dispose();
    }
  });

  test("reset and shutdown settle unresolved surfaces while later cleanup still runs", async () => {
    const resetFixture = createFixture();
    const resetSurface = new SurfaceComponent("reset", {
      tui: resetFixture.ui,
      trackResources: true,
      throwOnDispose: true,
    });
    try {
      const resetResult = showSurface(resetFixture, () => resetSurface);
      await settleFactory();
      configureResetContext(resetFixture);
      methods.resetExtensionUI.call(resetFixture.context as unknown as InteractiveMode);
      await expect(resetResult).resolves.toBeUndefined();
      resetFixture.terminal.sendInput("after-reset");
      expect(resetSurface.disposeCalls).toBe(1);
      expect(resetSurface.rawInputCalls).toBe(0);
      expect(resetFixture.editorContainer.children).toEqual([resetFixture.editor]);
      expect(resetFixture.warnings).toHaveBeenCalledWith(
        "extension ui: custom surface cleanup failed: reset dispose failed",
      );
    } finally {
      resetFixture.ui.dispose();
    }

    const shutdownFixture = createFixture();
    const shutdownSurface = new SurfaceComponent("shutdown");
    const disposeSpy = configureStopContext(shutdownFixture);
    const shutdownResult = showSurface(shutdownFixture, () => shutdownSurface, { overlay: true });
    await settleFactory();
    methods.stop.call(shutdownFixture.context as unknown as InteractiveMode);
    methods.stop.call(shutdownFixture.context as unknown as InteractiveMode);
    await expect(shutdownResult).resolves.toBeUndefined();
    expect(shutdownSurface.disposeCalls).toBe(1);
    expect(disposeSpy).toHaveBeenCalledOnce();
  });
});
