import { spawn } from "node:child_process";
import type { AuthInteraction } from "@synthryn/sypi-ai";
import { ProcessTerminal, setKeybindings, type OverlayHandle, TUI } from "@synthryn/sypi-tui";
import { APP_NAME, CONFIG_DIR_NAME, getAgentDir, PACKAGE_NAME } from "../config.ts";
import { KeybindingsManager } from "../core/keybindings.ts";
import { ModelRuntime } from "../core/model-runtime.ts";
import { DefaultPackageManager, type ResolvedResource } from "../core/package-manager.ts";
import { type FirstRunCompletion, SettingsManager } from "../core/settings-manager.ts";
import { preloadSynthrynLogo } from "../modes/interactive/assets/synthryn-logo.ts";
import { ExtensionInputComponent } from "../modes/interactive/components/extension-input.ts";
import { ExtensionSelectorComponent } from "../modes/interactive/components/extension-selector.ts";
import { SynthrynLogoComponent } from "../modes/interactive/components/synthryn-logo.ts";
import {
  FirstTimeSetupComponent,
  type FirstRunAuthorization,
  type FirstRunProviderCatalog,
  type FirstRunProviderRoute,
  type FirstTimeSetupResult,
} from "../modes/interactive/components/first-time-setup.ts";
import { copyToClipboard } from "../utils/clipboard.ts";
import { browserLaunchCommand } from "../utils/open-browser.ts";
import {
  detectTerminalBackgroundFromEnv,
  detectTerminalThemeForAuto,
  initTheme,
  loadThemeFromPath,
  parseAutoThemeSetting,
  resolveThemeSetting,
  setRegisteredThemes,
  setTheme,
  theme,
  type Theme,
} from "../modes/interactive/theme/theme.ts";

const OFFICIAL_PACKAGE_NAME = "@synthryn/sypi-coding-agent";
const OFFICIAL_APP_NAME = "sypi";
const OFFICIAL_CONFIG_DIR_NAME = ".sypi";

type BrowserLauncher = (url: string) => Promise<void>;

function firstRunCatalog(runtime: ModelRuntime): FirstRunProviderCatalog {
  const availableProviders = new Set(runtime.getAvailableSnapshot().map((model) => model.provider));
  return {
    providers: runtime.getProviders().map((provider) => {
      const authorization: FirstRunAuthorization | undefined = provider.auth.oauth
        ? "oauth"
        : provider.auth.apiKey?.login
          ? "api_key"
          : undefined;
      return {
        id: provider.id,
        name: provider.name,
        configured: availableProviders.has(provider.id),
        ...(authorization === undefined ? {} : { authorization }),
        models: runtime
          .getModels(provider.id)
          .map((model) => ({ provider: model.provider, model: model.id })),
      };
    }),
  };
}

function createModelRuntimeFirstRunRoute(runtime: ModelRuntime): FirstRunProviderRoute {
  return {
    async catalog(allowNetwork) {
      const refreshed = await runtime.refresh({ allowNetwork });
      if (allowNetwork && refreshed.errors.size > 0) {
        throw new Error("provider: optional catalog discovery failed");
      }
      return firstRunCatalog(runtime);
    },
    async authorize(provider, interaction: AuthInteraction) {
      const candidate = runtime.getProvider(provider);
      if (candidate === undefined) throw new Error(`provider: ${provider} is unavailable`);
      const type = candidate.auth.oauth
        ? "oauth"
        : candidate.auth.apiKey?.login
          ? "api_key"
          : undefined;
      if (type === undefined)
        throw new Error(`provider: ${candidate.name} has no interactive authorization`);
      await runtime.login(provider, type, interaction);
    },
  };
}

async function createFirstRunProviderRoute(): Promise<FirstRunProviderRoute> {
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  return createModelRuntimeFirstRunRoute(runtime);
}

function launchBrowser(url: string): Promise<void> {
  const launch = browserLaunchCommand(url);
  if (launch === undefined) {
    return Promise.reject(new Error("only http and https targets are opened"));
  }
  const [command, args] = launch;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

function unavailableFirstRunProviderRoute(message: string): FirstRunProviderRoute {
  return {
    catalog: async () => ({ providers: [] }),
    authorize: async () => Promise.reject(new Error(message)),
  };
}

interface DistributionMetadata {
  packageName: string;
  appName: string;
  configDirName: string;
}

function isOfficialDistribution({
  packageName,
  appName,
  configDirName,
}: DistributionMetadata): boolean {
  return (
    packageName === OFFICIAL_PACKAGE_NAME &&
    appName === OFFICIAL_APP_NAME &&
    configDirName === OFFICIAL_CONFIG_DIR_NAME
  );
}

function loadThemes(resources: ResolvedResource[]): Theme[] {
  const themes: Theme[] = [];
  const seen = new Set<string>();
  for (const resource of resources) {
    if (!resource.enabled) continue;
    try {
      const loadedTheme = loadThemeFromPath(resource.path);
      if (loadedTheme.name) {
        if (seen.has(loadedTheme.name)) continue;
        seen.add(loadedTheme.name);
      }
      themes.push(loadedTheme);
    } catch {
      // Startup prompts should not fail because a theme is broken. The normal
      // resource loader reports theme diagnostics later in startup.
    }
  }
  return themes;
}

async function loadStartupThemes(settingsManager: SettingsManager): Promise<Theme[]> {
  const globalSettingsManager = SettingsManager.inMemory(settingsManager.getGlobalSettings(), {
    projectTrusted: false,
  });
  const packageManager = new DefaultPackageManager({
    cwd: process.cwd(),
    agentDir: getAgentDir(),
    settingsManager: globalSettingsManager,
  });
  const resolvedPaths = await packageManager.resolve(async () => "skip");
  return loadThemes(resolvedPaths.themes);
}

export async function createStartupTui(settingsManager: SettingsManager): Promise<TUI> {
  setRegisteredThemes(await loadStartupThemes(settingsManager));
  // The gem mark may ride inside the compiled binary; load it before the
  // first surface renders so the startup selector shows it immediately.
  await preloadSynthrynLogo();
  const terminalTheme = detectTerminalBackgroundFromEnv().theme;
  initTheme(resolveStartupTheme(settingsManager, terminalTheme));
  setKeybindings(KeybindingsManager.create());
  const ui = new TUI(new ProcessTerminal(), settingsManager.getShowHardwareCursor(), getAgentDir());
  ui.setClearOnShrink(settingsManager.getClearOnShrink());
  // Fullscreen startup surfaces (first-run setup) paint the themed canvas
  // background, matching the main TUI host (interactive-mode.ts).
  ui.setLinePainter((line, width) => theme.surface("canvasBg", line, width));
  return ui;
}

/** Resolve startup color before a board mounts; terminal detection only fills an auto setting. */
export function resolveStartupTheme(
  settingsManager: SettingsManager,
  terminalTheme: "dark" | "light",
): string {
  const firstRun = settingsManager.getFirstRunState();
  const profileTheme = firstRun.status === "pending" ? firstRun.defaults.theme : undefined;
  return (
    resolveThemeSetting(settingsManager.getThemeSetting() ?? profileTheme, terminalTheme) ??
    terminalTheme
  );
}

/** Keep a profile's light or dark choice selected when setup opens. */
export function resolveStartupChoiceTheme(
  settingsManager: SettingsManager,
  terminalTheme: "dark" | "light",
): "dark" | "light" {
  const selectedTheme = resolveStartupTheme(settingsManager, terminalTheme);
  return selectedTheme === "dark" || selectedTheme === "light" ? selectedTheme : terminalTheme;
}

export function startStartupTui(ui: TUI, settingsManager: SettingsManager): void {
  ui.start();
  void applyDetectedStartupTheme(ui, settingsManager);
}

async function applyDetectedStartupTheme(ui: TUI, settingsManager: SettingsManager): Promise<void> {
  const themeSetting = settingsManager.getThemeSetting();
  if (themeSetting && !parseAutoThemeSetting(themeSetting)) return;

  const terminalTheme = await detectTerminalThemeForAuto({ ui, timeoutMs: 100 });
  setTheme(resolveStartupTheme(settingsManager, terminalTheme));
  ui.invalidate();
  ui.requestRender();
}

async function clearStartupTui(ui: TUI): Promise<void> {
  ui.clear();
  ui.requestRender();
  await new Promise((resolve) => setTimeout(resolve, 25));
}

export type FirstTimeSetupLaunch = "fresh" | "resume" | "replay";

export interface FirstTimeSetupLaunchOptions {
  readonly replaySetup?: boolean;
  readonly resume?: boolean;
}

/** Explicit setup wins over session resume so users can revise global choices on demand. */
export function resolveFirstTimeSetupLaunch({
  replaySetup = false,
  resume = false,
}: FirstTimeSetupLaunchOptions): FirstTimeSetupLaunch {
  if (replaySetup) return "replay";
  return resume ? "resume" : "fresh";
}

export type FirstRunStartupAction =
  | { readonly kind: "defer" }
  | { readonly kind: "setup" }
  | { readonly kind: "confirm-replay"; readonly completion: FirstRunCompletion }
  | { readonly kind: "repair"; readonly error: Error };

/** Classify first-run startup before any project-scoped resource can load. */
export function firstRunStartupAction(
  settingsManager: SettingsManager,
  launch: FirstTimeSetupLaunch = "fresh",
): FirstRunStartupAction {
  if (
    !isOfficialDistribution({
      packageName: PACKAGE_NAME,
      appName: APP_NAME,
      configDirName: CONFIG_DIR_NAME,
    })
  ) {
    return { kind: "defer" };
  }
  if (launch === "resume") return { kind: "defer" };
  const state = settingsManager.getFirstRunState();
  if (state.status === "repair") return { kind: "repair", error: state.error };
  if (state.status === "pending") return { kind: "setup" };
  return launch === "replay"
    ? { kind: "confirm-replay", completion: state.completion }
    : { kind: "defer" };
}

export function shouldRunFirstTimeSetup(
  settingsManager: SettingsManager,
  launch: FirstTimeSetupLaunch = "fresh",
): boolean {
  return firstRunStartupAction(settingsManager, launch).kind !== "defer";
}

export async function showStartupSelector<T>(
  settingsManager: SettingsManager,
  title: string,
  options: Array<{ label: string; value: T }>,
): Promise<T | undefined> {
  const ui = await createStartupTui(settingsManager);
  return new Promise((resolve) => {
    let settled = false;
    const finish = async (result: T | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      await clearStartupTui(ui);
      ui.stop();
      resolve(result);
    };

    const selector = new ExtensionSelectorComponent(
      title,
      options.map((option) => option.label),
      (option) => void finish(options.find((entry) => entry.label === option)?.value),
      () => void finish(undefined),
      { tui: ui },
    );
    ui.addChild(new SynthrynLogoComponent());
    ui.addChild(selector);
    ui.setFocus(selector);
    startStartupTui(ui, settingsManager);
  });
}

export interface ShowFirstTimeSetupOptions {
  readonly launch?: FirstTimeSetupLaunch;
  readonly providerRoute?: FirstRunProviderRoute;
  readonly copyText?: (text: string) => Promise<void>;
  readonly openUrl?: BrowserLauncher;
  readonly confirmReplay?: (completion: FirstRunCompletion) => Promise<boolean>;
}

export type FirstTimeSetupExit = "continue" | "exit";

async function confirmFirstRunReplay(
  settingsManager: SettingsManager,
  completion: FirstRunCompletion,
): Promise<boolean> {
  const outcome = completion.outcome === "skipped" ? "skip" : "completed setup";
  return (
    (await showStartupSelector(settingsManager, `replay ${outcome}?`, [
      { label: "replay setup", value: true },
      { label: "keep current choices", value: false },
    ])) ?? false
  );
}

async function showFirstRunRepair(
  settingsManager: SettingsManager,
  error: Error,
  options: ShowFirstTimeSetupOptions,
): Promise<FirstTimeSetupExit> {
  const action = await showStartupSelector(settingsManager, `setup repair\n${error.message}`, [
    { label: "repair settings and exit", value: "repair" as const },
    { label: "retry reading settings", value: "retry" as const },
    { label: "exit", value: "exit" as const },
  ]);
  if (action === "repair") {
    await repairFirstRunFromStartup(settingsManager);
    return "exit";
  }
  if (action !== "retry") return "exit";
  return resumeStartupAfterRepairRetry(settingsManager, options);
}

/** Re-evaluate startup after a repair retry so a --setup replay request survives. */
export async function resumeStartupAfterRepairRetry(
  settingsManager: SettingsManager,
  options: ShowFirstTimeSetupOptions,
): Promise<FirstTimeSetupExit> {
  await settingsManager.reload();
  const next = firstRunStartupAction(settingsManager, options.launch ?? "fresh");
  if (next.kind === "repair") return showFirstRunRepair(settingsManager, next.error, options);
  if (next.kind === "defer") return "continue";
  return showFirstTimeSetup(settingsManager, options);
}

/** Apply an explicitly selected receipt repair without reopening the malformed file as settings. */
export async function repairFirstRunFromStartup(
  settingsManager: SettingsManager,
  now: () => number = Date.now,
): Promise<void> {
  const startupTheme = resolveStartupTheme(settingsManager, "dark");
  await settingsManager.repairFirstRun(
    {},
    startupTheme,
    settingsManager.getEnableAnalytics(),
    now(),
  );
}

/** Show first-run setup without mutating settings until a confirmed submission. */
export async function showFirstTimeSetup(
  settingsManager: SettingsManager,
  options: ShowFirstTimeSetupOptions = {},
): Promise<FirstTimeSetupExit> {
  const launch = options.launch ?? "fresh";
  const action = firstRunStartupAction(settingsManager, launch);
  if (action.kind === "defer") return "continue";
  if (action.kind === "repair") return showFirstRunRepair(settingsManager, action.error, options);
  if (action.kind === "confirm-replay") {
    const confirmed = await (options.confirmReplay?.(action.completion) ??
      confirmFirstRunReplay(settingsManager, action.completion));
    if (!confirmed) return "continue";
  }
  const ui = await createStartupTui(settingsManager);
  return new Promise((resolve) => {
    let settled = false;
    let component: FirstTimeSetupComponent | undefined;
    let overlayHandle: OverlayHandle | undefined;
    const finish = async (result: FirstTimeSetupResult | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      if (result) {
        persistFirstTimeSetup(settingsManager, result);
        await settingsManager.flush();
      }
      overlayHandle?.hide();
      component?.dispose();
      await clearStartupTui(ui);
      ui.stop();
      resolve("continue");
    };

    const showSetup = async () => {
      ui.start();
      const detectedTheme = await detectTerminalThemeForAuto({ ui, timeoutMs: 100 });
      setTheme(resolveStartupTheme(settingsManager, detectedTheme));
      let providerRoute = options.providerRoute;
      if (providerRoute === undefined) {
        try {
          providerRoute = await createFirstRunProviderRoute();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          providerRoute = unavailableFirstRunProviderRoute(
            `provider: bundled catalog unavailable: ${message}`,
          );
        }
      }
      component = new FirstTimeSetupComponent({
        detectedTheme: resolveStartupChoiceTheme(settingsManager, detectedTheme),
        motionLevel: settingsManager.getMotionLevel(),
        providerRoute,
        copyText: options.copyText ?? copyToClipboard,
        openUrl: options.openUrl ?? launchBrowser,
        onThemePreview: (themeName) => {
          setTheme(themeName);
          ui.requestRender();
        },
        onRequestRender: () => ui.requestRender(),
        onSubmit: (result) => void finish(result),
        onCancel: () => void finish(undefined),
      });
      // The first-run board is a fullscreen destination, not an anchored
      // box: showOverlay borrows the alternate buffer, auto-focuses the
      // component, and routes input until the handle hides it.
      overlayHandle = ui.showOverlay(component, {
        anchor: "center",
        width: Math.max(1, Math.floor(process.stdout.columns ?? 0)),
        maxHeight: "100%",
        fullscreen: true,
        pointerPolicy: "full",
      });
    };

    void showSetup();
  });
}

export function persistFirstTimeSetup(
  settingsManager: SettingsManager,
  result: FirstTimeSetupResult,
  now: () => number = Date.now,
): void {
  if (result.kind === "skipped") {
    settingsManager.skipFirstRun(now());
    return;
  }
  settingsManager.completeFirstRun(
    result.theme,
    result.shareAnalytics,
    now(),
    result.modelSelection,
  );
}

export async function showStartupInput(
  settingsManager: SettingsManager,
  title: string,
  placeholder?: string,
): Promise<string | undefined> {
  const ui = await createStartupTui(settingsManager);
  return new Promise((resolve) => {
    let settled = false;
    const finish = async (result: string | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      input.dispose();
      await clearStartupTui(ui);
      ui.stop();
      resolve(result);
    };

    const input = new ExtensionInputComponent(
      title,
      placeholder,
      (value) => void finish(value),
      () => void finish(undefined),
      {
        tui: ui,
      },
    );
    ui.addChild(input);
    ui.setFocus(input);
    startStartupTui(ui, settingsManager);
  });
}
