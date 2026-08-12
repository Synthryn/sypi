import type { Component, OverlayOptions, TUI } from "@synthryn/sypi-tui";
import type { KeybindingsManager } from "../../core/keybindings.ts";
import { readCatalog } from "../../core/catalog/index.ts";
import { createFirstRunProviderRoute } from "../../core/first-run-provider-route.ts";
import { resetToDefaults, type SettingsResetResult } from "../../core/settings-reset.ts";
import type { SettingsManager } from "../../core/settings-manager.ts";
import { copyToClipboard } from "../../utils/clipboard.ts";
import { openBrowser } from "../../utils/open-browser.ts";
import type { Theme } from "./theme/theme.ts";
import type { InteractiveThemeController } from "./theme/theme-controller.ts";
import {
  FirstTimeSetupComponent,
  type FirstRunExtension,
  type FirstTimeSetupOptions,
  type FirstTimeSetupResult,
} from "./components/first-time-setup.ts";

type FirstRunProviderRuntime = Parameters<typeof createFirstRunProviderRoute>[0];

export type FirstRunSetupFactory<T> = (
  tui: TUI,
  theme: Theme,
  keybindings: KeybindingsManager,
  done: (result: T) => void,
) => Component | Promise<Component>;

type FirstRunSetupSurfaceOptions = {
  readonly overlay?: boolean;
  readonly overlayOptions?: OverlayOptions | (() => OverlayOptions);
};

type FirstRunSetupSettings = Pick<
  SettingsManager,
  | "completeFirstRun"
  | "flush"
  | "getMotionLevel"
  | "getGlobalSettings"
  | "reload"
  | "resetFirstRun"
  | "setPackages"
  | "skipFirstRun"
>;

type FirstRunSetupThemeController = Pick<
  InteractiveThemeController,
  "applyFromSettings" | "getTerminalTheme" | "preview"
>;

export interface FirstRunSetupHost {
  readonly ui: {
    readonly terminal: {
      clearScreen(): void;
      readonly columns?: number;
      readonly rows?: number;
    };
    invalidate(): void;
    requestRender(force?: boolean): void;
  };
  readonly runtimeHost: { readonly services: { readonly agentDir: string } };
  readonly settingsManager: FirstRunSetupSettings;
  readonly keybindings: Pick<KeybindingsManager, "reload">;
  readonly session: {
    readonly modelRuntime: FirstRunProviderRuntime;
    reload(): Promise<void>;
  };
  readonly themeController: FirstRunSetupThemeController;
  showExtensionCustom<T>(
    factory: FirstRunSetupFactory<T>,
    options?: FirstRunSetupSurfaceOptions,
  ): Promise<T>;
  showStatus?(message: string): void;
  showError(message: string): void;
}

function clearAndRender(host: FirstRunSetupHost): void {
  host.ui.terminal.clearScreen();
  host.ui.invalidate();
  host.ui.requestRender(true);
}

function setupOptions(
  host: FirstRunSetupHost,
): Omit<FirstTimeSetupOptions, "onSubmit" | "onCancel"> {
  return {
    detectedTheme: host.themeController.getTerminalTheme(),
    motionLevel: host.settingsManager.getMotionLevel(),
    viewportRows: () => host.ui.terminal.rows ?? process.stdout.rows ?? 40,
    providerRoute: createFirstRunProviderRoute(host.session.modelRuntime),
    extensions: readCatalog(process.cwd()).extensions.flatMap((entry): FirstRunExtension[] => {
      if (entry.core === true || entry.source.kind !== "remote") return [];
      return [
        {
          name: entry.name,
          summary: entry.summary,
          source: entry.source.spec,
          requirements: (entry.requirements ?? []).map(
            (requirement) => `${requirement.kind}: ${requirement.name}`,
          ),
        },
      ];
    }),
    copyText: copyToClipboard,
    openUrl: async (url) => {
      openBrowser(url);
    },
    onThemePreview: (themeName) => host.themeController.preview(themeName),
    onRequestRender: () => host.ui.requestRender(),
  };
}

async function persistSetupResult(
  host: FirstRunSetupHost,
  result: FirstTimeSetupResult,
): Promise<void> {
  if (result.kind === "skipped") {
    host.settingsManager.skipFirstRun(Date.now());
  } else {
    const selectedExtensions = result.extensionSources ?? [];
    if (selectedExtensions.length > 0) {
      const existingPackages = host.settingsManager.getGlobalSettings().packages ?? [];
      const configuredSources = new Set(
        existingPackages.map((packageSource) =>
          typeof packageSource === "string" ? packageSource : packageSource.source,
        ),
      );
      const additions = selectedExtensions.filter((source) => !configuredSources.has(source));
      if (additions.length > 0) {
        host.settingsManager.setPackages([...existingPackages, ...additions]);
      }
    }
    host.settingsManager.completeFirstRun(
      result.theme,
      result.shareAnalytics,
      Date.now(),
      result.modelSelection,
    );
  }
  await host.settingsManager.flush();
  await host.session.reload();
  await host.themeController.applyFromSettings();
}

export async function runFirstRunSetup(
  host: FirstRunSetupHost,
  intent: "onboarding" | "defaults",
): Promise<void> {
  // Clear the settings board before a reset can await disk, theme, or session
  // work; otherwise the old board remains visible while onboarding is rebuilt.
  clearAndRender(host);
  host.showStatus?.(
    intent === "defaults" ? "setup: restoring defaults" : "setup: opening onboarding",
  );
  let ready = false;
  let finish: ((result: FirstTimeSetupResult | undefined) => void) | undefined;
  const prepare: Promise<SettingsResetResult> =
    intent === "defaults"
      ? resetToDefaults({
          agentDir: host.runtimeHost.services.agentDir,
          settingsManager: host.settingsManager,
          keybindings: host.keybindings,
          session: host.session,
          themeController: host.themeController,
        })
      : (async () => {
          host.settingsManager.resetFirstRun();
          await host.settingsManager.flush();
          return { ok: true } as const;
        })();
  const surface = host.showExtensionCustom<FirstTimeSetupResult | undefined>(
    (_tui, _theme, _keybindings, done) => {
      finish = done;
      return new FirstTimeSetupComponent({
        ...setupOptions(host),
        isReady: () => ready,
        readinessMessage: () =>
          ready
            ? undefined
            : intent === "defaults"
              ? "setup: restoring defaults"
              : "setup: opening onboarding",
        onSubmit: (result) => {
          if (ready) done(result);
        },
        onCancel: () => done(undefined),
      });
    },
    {
      overlay: true,
      overlayOptions: () => ({
        anchor: "center",
        width: Math.max(1, Math.floor(host.ui.terminal.columns ?? process.stdout.columns ?? 80)),
        maxHeight: "100%",
        fullscreen: true,
        pointerPolicy: "full",
      }),
    },
  );
  const reset = await prepare;
  if (!reset.ok) {
    host.showError(reset.message);
    finish?.(undefined);
    host.ui.requestRender(true);
    await surface;
    return;
  }
  ready = true;
  host.ui.requestRender(true);
  const result = await surface;
  if (result === undefined) return;

  await persistSetupResult(host, result);
  clearAndRender(host);
}
