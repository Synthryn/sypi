import { spawn } from "node:child_process";
import type { AuthInteraction } from "@synthryn/sypi-ai";
import { ProcessTerminal, setKeybindings, TUI } from "@synthryn/sypi-tui";
import { APP_NAME, CONFIG_DIR_NAME, getAgentDir, PACKAGE_NAME } from "../config.ts";
import { KeybindingsManager } from "../core/keybindings.ts";
import { ModelRuntime } from "../core/model-runtime.ts";
import { DefaultPackageManager, type ResolvedResource } from "../core/package-manager.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import { ExtensionInputComponent } from "../modes/interactive/components/extension-input.ts";
import { ExtensionSelectorComponent } from "../modes/interactive/components/extension-selector.ts";
import {
	FirstTimeSetupComponent,
	type FirstRunAuthorization,
	type FirstRunProviderCatalog,
	type FirstRunProviderRoute,
	type FirstTimeSetupResult,
} from "../modes/interactive/components/first-time-setup.ts";
import { copyToClipboard } from "../utils/clipboard.ts";
import {
	detectTerminalBackgroundFromEnv,
	detectTerminalThemeForAuto,
	initTheme,
	loadThemeFromPath,
	parseAutoThemeSetting,
	resolveThemeSetting,
	setRegisteredThemes,
	setTheme,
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
				authorization,
				models: runtime.getModels(provider.id).map((model) => ({ provider: model.provider, model: model.id })),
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
	const [command, args]: readonly [string, readonly string[]] =
		process.platform === "darwin"
			? ["open", [url]]
			: process.platform === "win32"
				? ["rundll32", ["url.dll,FileProtocolHandler", url]]
				: ["xdg-open", [url]];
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
	const terminalTheme = detectTerminalBackgroundFromEnv().theme;
	initTheme(resolveStartupTheme(settingsManager, terminalTheme));
	setKeybindings(KeybindingsManager.create());
	const ui = new TUI(new ProcessTerminal(), settingsManager.getShowHardwareCursor(), getAgentDir());
	ui.setClearOnShrink(settingsManager.getClearOnShrink());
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

/**
 * Resume defers pending setup; replay reopens a completed or skipped flow.
 * Malformed receipts remain owned by the explicit repair path.
 */
export type FirstTimeSetupLaunch = "fresh" | "resume" | "replay";

export function shouldRunFirstTimeSetup(
	settingsManager: SettingsManager,
	launch: FirstTimeSetupLaunch = "fresh",
): boolean {
	if (
		!isOfficialDistribution({
			packageName: PACKAGE_NAME,
			appName: APP_NAME,
			configDirName: CONFIG_DIR_NAME,
		})
	) {
		return false;
	}
	const state = settingsManager.getFirstRunState();
	if (state.status === "repair" || launch === "resume") return false;
	return launch === "replay" || state.status === "pending";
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
		ui.addChild(selector);
		ui.setFocus(selector);
		startStartupTui(ui, settingsManager);
	});
}

export interface ShowFirstTimeSetupOptions {
	readonly providerRoute?: FirstRunProviderRoute;
	readonly copyText?: (text: string) => Promise<void>;
	readonly openUrl?: BrowserLauncher;
}

/** Show the first-time setup dialog and persist the result. */
export async function showFirstTimeSetup(
	settingsManager: SettingsManager,
	options: ShowFirstTimeSetupOptions = {},
): Promise<void> {
	const ui = await createStartupTui(settingsManager);
	return new Promise((resolve) => {
		let settled = false;
		let component: FirstTimeSetupComponent | undefined;
		const finish = async (result: FirstTimeSetupResult | undefined) => {
			if (settled) {
				return;
			}
			settled = true;
			if (result) {
				persistFirstTimeSetup(settingsManager, result);
				await settingsManager.flush();
			}
			component?.dispose();
			await clearStartupTui(ui);
			ui.stop();
			resolve();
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
			ui.addChild(component);
			ui.setFocus(component);
			ui.requestRender();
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
