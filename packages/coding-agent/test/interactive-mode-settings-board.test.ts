import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OverlayFactory, OverlayHostOptions } from "../src/core/tui/overlay.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { FirstTimeSetupComponent } from "../src/modes/interactive/components/first-time-setup.ts";

type SettingsBoardMode = {
  readonly ui: { readonly terminal: { readonly columns?: number; readonly rows?: number } };
  showExtensionCustom<T>(
    factory: OverlayFactory<T>,
    options?: OverlayHostOptions & { readonly overlay?: boolean },
  ): Promise<T>;
  showWarning(message: string): void;
  showError(message: string): void;
};

const settingsBoardMethod = InteractiveMode.prototype as unknown as {
  showSettingsSelector(this: SettingsBoardMode): void;
};

type FirstRunSetupMode = {
  readonly ui: {
    readonly terminal: { clearScreen(): void };
    invalidate(): void;
    requestRender(force?: boolean): void;
  };
  readonly runtimeHost: { readonly services: { readonly agentDir: string } };
  readonly settingsManager: {
    resetFirstRun(): void;
    flush(): Promise<void>;
    getMotionLevel(): "none";
    skipFirstRun(completedAt: number): void;
    completeFirstRun(
      theme: "dark" | "light",
      shareAnalytics: boolean,
      completedAt: number,
      selection?: { readonly provider: string; readonly model: string },
    ): void;
    reload(): Promise<void>;
  };
  readonly keybindings: { reload(): void };
  readonly session: { readonly modelRuntime: never; reload(): Promise<void> };
  readonly themeController: {
    getTerminalTheme(): "dark";
    preview(theme: "dark" | "light"): void;
    applyFromSettings(): Promise<void>;
  };
  showExtensionCustom<T>(
    factory: (tui: never, theme: never, keybindings: never, done: (result: T) => void) => unknown,
    options?: unknown,
  ): Promise<T>;
  showStatus(message: string): void;
  showError(message: string): void;
};

const firstRunSetupMethod = InteractiveMode.prototype as unknown as {
  startFirstRunSetup(this: FirstRunSetupMode, intent: "onboarding" | "defaults"): Promise<void>;
};

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function firstRunSetupMode(): {
  readonly mode: FirstRunSetupMode;
  readonly clearScreen: ReturnType<typeof vi.fn>;
  readonly invalidate: ReturnType<typeof vi.fn>;
  readonly requestRender: ReturnType<typeof vi.fn>;
  readonly resetFirstRun: ReturnType<typeof vi.fn>;
  readonly settingsReload: ReturnType<typeof vi.fn>;
  readonly showStatus: ReturnType<typeof vi.fn>;
  readonly showError: ReturnType<typeof vi.fn>;
  readonly showExtensionCustomCalls: () => number;
  component: unknown;
} {
  const agentDir = mkdtempSync(join(tmpdir(), "sypi-reset-onboarding-"));
  temporaryDirectories.push(agentDir);
  const clearScreen = vi.fn<() => void>();
  const invalidate = vi.fn<() => void>();
  const requestRender = vi.fn<(force?: boolean) => void>();
  const resetFirstRun = vi.fn<() => void>();
  const settingsReload = vi.fn<() => Promise<void>>(async () => {});
  const showStatus = vi.fn<(message: string) => void>();
  const showError = vi.fn<(message: string) => void>();
  let component: unknown;
  let showExtensionCustomCalls = 0;
  const showExtensionCustom: FirstRunSetupMode["showExtensionCustom"] = async <T>(
    factory: (tui: never, theme: never, keybindings: never, done: (result: T) => void) => unknown,
    _options?: unknown,
  ): Promise<T> => {
    showExtensionCustomCalls += 1;
    component = factory(undefined as never, undefined as never, undefined as never, () => {});
    return undefined as T;
  };
  return {
    mode: {
      ui: { terminal: { clearScreen }, invalidate, requestRender },
      runtimeHost: { services: { agentDir } },
      settingsManager: {
        resetFirstRun,
        flush: async () => {},
        getMotionLevel: () => "none",
        skipFirstRun: () => {},
        completeFirstRun: () => {},
        reload: settingsReload,
      },
      keybindings: { reload: () => {} },
      session: { modelRuntime: undefined as never, reload: async () => {} },
      themeController: {
        getTerminalTheme: () => "dark",
        preview: () => {},
        applyFromSettings: async () => {},
      },
      showExtensionCustom,
      showStatus,
      showError,
    },
    clearScreen,
    invalidate,
    requestRender,
    resetFirstRun,
    settingsReload,
    showStatus,
    showError,
    showExtensionCustomCalls: () => showExtensionCustomCalls,
    get component() {
      return component;
    },
  };
}

describe("InteractiveMode /settings board", () => {
  it("mounts settings in a fullscreen shared workspace", () => {
    let options: (OverlayHostOptions & { readonly overlay?: boolean }) | undefined;
    const mode: SettingsBoardMode = {
      ui: { terminal: { columns: 100, rows: 40 } },
      showExtensionCustom: <T>(
        _factory: OverlayFactory<T>,
        next?: OverlayHostOptions & { readonly overlay?: boolean },
      ): Promise<T> => {
        options = next;
        return new Promise<T>(() => {});
      },
      showWarning: vi.fn<(message: string) => void>(),
      showError: vi.fn<(message: string) => void>(),
    };

    settingsBoardMethod.showSettingsSelector.call(mode);

    expect(options?.overlay).toBe(true);
    const overlayOptions = options?.overlayOptions;
    expect(typeof overlayOptions).toBe("function");
    expect(typeof overlayOptions === "function" ? overlayOptions() : undefined).toMatchObject({
      anchor: "center",
      fullscreen: true,
      pointerPolicy: "full",
      width: expect.anything(),
      maxHeight: expect.anything(),
    });
  });

  it.each(["onboarding", "defaults"] as const)(
    "uses the same live onboarding flow after reset %s",
    async (intent) => {
      const fixture = firstRunSetupMode();

      await firstRunSetupMethod.startFirstRunSetup.call(fixture.mode, intent);

      expect(fixture.showExtensionCustomCalls()).toBe(1);
      expect(fixture.component).toBeInstanceOf(FirstTimeSetupComponent);
      expect(fixture.clearScreen).toHaveBeenCalledTimes(1);
      expect(fixture.invalidate).toHaveBeenCalledTimes(1);
      expect(fixture.requestRender).toHaveBeenCalledWith(true);
      expect(fixture.resetFirstRun).toHaveBeenCalledTimes(intent === "onboarding" ? 1 : 0);
      expect(fixture.settingsReload).toHaveBeenCalledTimes(intent === "defaults" ? 1 : 0);
    },
  );

  it("leaves a visible recovery error when defaults reset cannot reload", async () => {
    const fixture = firstRunSetupMode();
    fixture.settingsReload.mockRejectedValueOnce(new Error("settings file is locked"));

    await firstRunSetupMethod.startFirstRunSetup.call(fixture.mode, "defaults");

    expect(fixture.showExtensionCustomCalls()).toBe(1);
    expect(fixture.showError).toHaveBeenCalledWith(
      expect.stringContaining("settings: reset failed during reload settings"),
    );
    expect(fixture.requestRender).toHaveBeenLastCalledWith(true);
  });

  it("mounts onboarding before a defaults reset finishes", async () => {
    const fixture = firstRunSetupMode();
    let resolveReload: (() => void) | undefined;
    const pendingReload = new Promise<void>((resolve) => {
      resolveReload = resolve;
    });
    fixture.settingsReload.mockReturnValueOnce(pendingReload);

    const run = firstRunSetupMethod.startFirstRunSetup.call(fixture.mode, "defaults");
    await Promise.resolve();

    expect(fixture.showExtensionCustomCalls()).toBe(1);
    expect(fixture.component).toBeInstanceOf(FirstTimeSetupComponent);
    resolveReload?.();
    await run;
  });
});
