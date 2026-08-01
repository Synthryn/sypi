import { type AutocompleteProvider, type CancelClaim, CombinedAutocompleteProvider } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { type Component, Container, type Focusable, TUI } from "../../tui/src/tui.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { AutocompleteProviderFactory } from "../src/core/extensions/types.ts";
import type { AuthSelectorProvider } from "../src/modes/interactive/components/oauth-selector.ts";
import { HomeSurfaceComponent } from "../src/modes/interactive/components/home-surface.ts";
import { StartupDiagnosticsInboxComponent } from "../src/modes/interactive/components/startup-diagnostics-inbox.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

function renderLastLine(container: Container, width = 120): string {
	const last = container.children[container.children.length - 1];
	if (!last) return "";
	return last.render(width).join("\n");
}

function renderAll(container: Container, width = 120): string {
	return container.children.flatMap((child) => child.render(width)).join("\n");
}

class TestFocusableComponent implements Component, Focusable {
	focused = false;
	inputs: string[] = [];
	private readonly label: string;
	private text = "";

	constructor(label: string) {
		this.label = label;
	}

	handleInput(data: string): void {
		this.inputs.push(data);
	}

	getText(): string {
		return this.text;
	}

	setText(text: string): void {
		this.text = text;
	}

	render(): string[] {
		return [this.label];
	}

	invalidate(): void {}
}

async function flushTui(tui: TUI, terminal: VirtualTerminal): Promise<void> {
	tui.requestRender(true);
	await Promise.resolve();
	await terminal.waitForRender();
}

const usageRuntimeHost = {
	services: {
		agentDir: "/tmp/sypi-test",
		modelRuntime: { getAuth: async () => undefined },
	},
};

describe("InteractiveMode.showStatus", () => {
	beforeAll(() => {
		// showStatus uses the global theme instance
		initTheme("dark");
	});

	test("coalesces immediately-sequential status messages", () => {
		const fakeThis: any = {
			chatContainer: new Container(),
			ui: { requestRender: vi.fn() },
			lastStatusSpacer: undefined,
			lastStatusText: undefined,
		};

		(InteractiveMode as any).prototype.showStatus.call(fakeThis, "STATUS_ONE");
		expect(fakeThis.chatContainer.children).toHaveLength(2);
		expect(renderLastLine(fakeThis.chatContainer)).toContain("STATUS_ONE");

		(InteractiveMode as any).prototype.showStatus.call(fakeThis, "STATUS_TWO");
		// second status updates the previous line instead of appending
		expect(fakeThis.chatContainer.children).toHaveLength(2);
		expect(renderLastLine(fakeThis.chatContainer)).toContain("STATUS_TWO");
		expect(renderLastLine(fakeThis.chatContainer)).not.toContain("STATUS_ONE");
	});

	test("appends a new status line if something else was added in between", () => {
		const fakeThis: any = {
			chatContainer: new Container(),
			ui: { requestRender: vi.fn() },
			lastStatusSpacer: undefined,
			lastStatusText: undefined,
		};

		(InteractiveMode as any).prototype.showStatus.call(fakeThis, "STATUS_ONE");
		expect(fakeThis.chatContainer.children).toHaveLength(2);

		// Something else gets added to the chat in between status updates
		fakeThis.chatContainer.addChild({ render: () => ["OTHER"], invalidate: () => {} });
		expect(fakeThis.chatContainer.children).toHaveLength(3);

		(InteractiveMode as any).prototype.showStatus.call(fakeThis, "STATUS_TWO");
		// adds spacer + text
		expect(fakeThis.chatContainer.children).toHaveLength(5);
		expect(renderLastLine(fakeThis.chatContainer)).toContain("STATUS_TWO");
	});
});

describe("InteractiveMode startup surface", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	function createStartupSurfaceThis(options?: {
		skills?: Array<{ filePath: string; name: string }>;
		diagnostics?: Array<{ type: "warning" | "error" | "collision"; message: string }>;
	}): any {
		const loadedResourcesContainer = new Container();
		const fakeThis: any = {
			version: "0.2.0",
			loadedResourcesContainer,
			homeSurface: new HomeSurfaceComponent({
				version: "0.2.0",
				profile: "personal",
				model: "choose model",
				skillCount: 0,
			}),
			startupDiagnosticsInbox: new StartupDiagnosticsInboxComponent([]),
			startupDiagnostics: new Map(),
			ui: { requestRender: vi.fn() },
			session: {
				model: { id: "test-model" },
				getActiveProfileName: () => "personal",
				resourceLoader: {
					getSkills: () => ({ skills: options?.skills ?? [], diagnostics: options?.diagnostics ?? [] }),
					getPrompts: () => ({ prompts: [], diagnostics: [] }),
					getThemes: () => ({ themes: [], diagnostics: [] }),
					getExtensions: () => ({ extensions: [], errors: [] }),
				},
				extensionRunner: {
					getCommandDiagnostics: () => [],
					getShortcutDiagnostics: () => [],
				},
			},
			getBuiltInCommandConflictDiagnostics: () => [],
			formatDisplayPath: (value: string) => value,
		};
		fakeThis.collectResourceDiagnostics = () =>
			(InteractiveMode as any).prototype.collectResourceDiagnostics.call(fakeThis);
		fakeThis.replaceResourceDiagnostics = (diagnostics: unknown[]) =>
			(InteractiveMode as any).prototype.replaceResourceDiagnostics.call(fakeThis, diagnostics);
		fakeThis.renderStartupSurface = () =>
			(InteractiveMode as any).prototype.renderStartupSurface.call(fakeThis);
		return fakeThis;
	}

	test("shows focused home facts instead of loaded-resource transcript", () => {
		const fakeThis = createStartupSurfaceThis({
			skills: [{ filePath: "/tmp/skill/SKILL.md", name: "commit" }],
		});

		(InteractiveMode as any).prototype.showLoadedResources.call(fakeThis);

		const output = renderAll(fakeThis.loadedResourcesContainer);
		expect(output).toContain("sypi");
		expect(output).toContain("personal");
		expect(output).toContain("test-model");
		expect(output).toContain("1 skill");
		expect(output).not.toContain("[Skills]");
		expect(output).not.toContain("commit");
	});

	test("puts resource faults in actionable diagnostics inbox", () => {
		const fakeThis = createStartupSurfaceThis({
			diagnostics: [{ type: "warning", message: "duplicate skill name" }],
		});

		(InteractiveMode as any).prototype.showLoadedResources.call(fakeThis);

		const output = renderAll(fakeThis.loadedResourcesContainer);
		expect(fakeThis.startupDiagnostics).toHaveLength(1);
		expect(output).toContain("1 needs review");
		expect(output).toContain("1 warning");
		expect(output).toContain("enter review");
		expect(output).not.toContain("duplicate skill name");
	});

	test("omits diagnostics inbox when startup facts are healthy", () => {
		const fakeThis = createStartupSurfaceThis({
			skills: [
				{ filePath: "/tmp/skill/SKILL.md", name: "commit" },
				{ filePath: "/tmp/skill/review/SKILL.md", name: "review" },
			],
		});

		(InteractiveMode as any).prototype.showLoadedResources.call(fakeThis);

		expect(fakeThis.startupDiagnostics).toHaveLength(0);
		expect(fakeThis.loadedResourcesContainer.children).toHaveLength(1);
		const output = renderAll(fakeThis.loadedResourcesContainer);
		expect(output).toContain("2 skills");
		expect(output).not.toContain("needs review");
	});

	test("replaces only resource diagnostics on refresh", () => {
		const fakeThis = createStartupSurfaceThis({
			diagnostics: [{ type: "warning", message: "duplicate skill name" }],
		});
		fakeThis.startupDiagnostics.set("runtime:network", {
			id: "runtime:network",
			severity: "error",
			summary: "network needs review",
			detail: "retry later",
			action: { id: "command:/doctor", label: "run doctor" },
		});

		(InteractiveMode as any).prototype.showLoadedResources.call(fakeThis);
		fakeThis.session.resourceLoader.getSkills = () => ({ skills: [], diagnostics: [] });
		(InteractiveMode as any).prototype.showLoadedResources.call(fakeThis);

		expect(fakeThis.startupDiagnostics.has("runtime:network")).toBe(true);
		expect(Array.from(fakeThis.startupDiagnostics.keys())).toEqual(["runtime:network"]);
		const output = renderAll(fakeThis.loadedResourcesContainer);
		expect(output).toContain("1 needs review");
		expect(output).not.toContain("duplicate skill name");
	});

	test("keeps startup detail out of idle surface until diagnostics opens", () => {
		const fakeThis = createStartupSurfaceThis({
			diagnostics: [{ type: "error", message: "provider catalog could not load" }],
		});

		(InteractiveMode as any).prototype.showLoadedResources.call(fakeThis);
		const collapsed = renderAll(fakeThis.loadedResourcesContainer);
		expect(collapsed).toContain("1 error");
		expect(collapsed).not.toContain("provider catalog could not load");

		fakeThis.startupDiagnosticsInbox.handleInput("\n");
		const expanded = renderAll(fakeThis.loadedResourcesContainer);
		expect(expanded).toContain("provider catalog could not load");
		expect(expanded).toContain("run doctor");
	});
});

describe("InteractiveMode cancellation claims", () => {
	test("registers live work and shell mode behind one matcher", () => {
		type CancellationContext = {
			readonly session: {
				isStreaming: boolean;
				isBashRunning: boolean;
				isCompacting: boolean;
				abortBash(): void;
				abortCompaction(): void;
				abortRetry(): void;
			};
			readonly ui: {
				setCancelKeyMatcher(next: (data: string) => boolean): void;
				registerCancelClaim(claim: CancelClaim): () => void;
			};
			readonly keybindings: { matches(data: string, action: string): boolean };
			readonly defaultEditor: { onEscape(): void };
			restoreQueuedMessagesToEditor(options: { abort: true }): number;
			abortLiveOperation(): void;
			isBashMode: boolean;
			readonly retryEscapeHandler: (() => void) | undefined;
		};
		type CancellationPrivate = {
			configureCancellation(this: CancellationContext): void;
			abortLiveOperation(this: CancellationContext): void;
		};
		const claims: CancelClaim[] = [];
		let matcher: ((data: string) => boolean) | undefined;
		const onEscape = vi.fn();
		const session = {
			isStreaming: false,
			isBashRunning: false,
			isCompacting: false,
			abortBash: vi.fn(),
			abortCompaction: vi.fn(),
			abortRetry: vi.fn(),
		};
		const privatePrototype = InteractiveMode.prototype as unknown as CancellationPrivate;
		const context: CancellationContext = {
			session,
			ui: {
				setCancelKeyMatcher: (next: (data: string) => boolean) => {
					matcher = next;
				},
				registerCancelClaim: (claim: CancelClaim) => {
					claims.push(claim);
					return () => {};
				},
			},
			keybindings: { matches: (data: string, action: string) => action === "app.interrupt" && data === "cancel" },
			defaultEditor: { onEscape },
			restoreQueuedMessagesToEditor: vi.fn(() => 0),
			abortLiveOperation: () => privatePrototype.abortLiveOperation.call(context),
			isBashMode: false,
			retryEscapeHandler: undefined,
		};

		privatePrototype.configureCancellation.call(context);
		expect(matcher?.("cancel")).toBe(true);
		expect(claims.map((claim) => claim.rung)).toEqual(["live-operation", "shell-mode"]);

		const live = claims[0];
		const shell = claims[1];
		expect(live?.isActive()).toBe(false);
		session.isStreaming = true;
		expect(live?.isActive()).toBe(true);
		live?.settle({ kind: "keyboard", data: "cancel" });
		context.isBashMode = true;
		expect(shell?.isActive()).toBe(true);
		expect(context.restoreQueuedMessagesToEditor).toHaveBeenCalledWith({ abort: true });
		expect(onEscape).not.toHaveBeenCalled();
	});

	test("one live-operation settlement aborts every concurrently active owner", () => {
		type CancellationContext = {
			readonly session: {
				isStreaming: boolean;
				isBashRunning: boolean;
				isCompacting: boolean;
				abortBash(): void;
				abortCompaction(): void;
				abortRetry(): void;
			};
			restoreQueuedMessagesToEditor(options: { abort: true }): number;
			readonly retryEscapeHandler: () => void;
		};
		const session = {
			isStreaming: true,
			isBashRunning: true,
			isCompacting: true,
			abortBash: vi.fn(),
			abortCompaction: vi.fn(),
			abortRetry: vi.fn(),
		};
		const context: CancellationContext = {
			session,
			restoreQueuedMessagesToEditor: vi.fn(() => 0),
			retryEscapeHandler: () => {},
		};
		const privatePrototype = InteractiveMode.prototype as unknown as {
			abortLiveOperation(this: CancellationContext): void;
		};

		privatePrototype.abortLiveOperation.call(context);

		expect(context.restoreQueuedMessagesToEditor).toHaveBeenCalledWith({ abort: true });
		expect(session.abortBash).toHaveBeenCalledOnce();
		expect(session.abortCompaction).toHaveBeenCalledOnce();
		expect(session.abortRetry).toHaveBeenCalledOnce();
	});
});

describe("InteractiveMode.setToolsExpanded", () => {
	test("applies expansion state to the active header and chat entries", () => {
		const header = { setExpanded: vi.fn() };
		const loadedResourcesChild = { setExpanded: vi.fn() };
		const chatChild = { setExpanded: vi.fn() };
		const fakeThis: any = {
			toolOutputExpanded: false,
			customHeader: undefined,
			builtInHeader: header,
			loadedResourcesContainer: { children: [loadedResourcesChild] },
			chatContainer: { children: [chatChild] },
			ui: { requestRender: vi.fn() },
			showStatus: vi.fn(),
		};

		(InteractiveMode as any).prototype.setToolsExpanded.call(fakeThis, true);

		expect(fakeThis.toolOutputExpanded).toBe(true);
		expect(header.setExpanded).toHaveBeenCalledWith(true);
		expect(loadedResourcesChild.setExpanded).toHaveBeenCalledWith(true);
		expect(chatChild.setExpanded).toHaveBeenCalledWith(true);
		expect(fakeThis.showStatus).toHaveBeenCalledWith("Tool output: expanded");
	});
});

describe("InteractiveMode.createExtensionUIContext setTheme", () => {
	test("persists theme changes to settings manager", () => {
		initTheme("dark");

		let currentTheme = "dark";
		const settingsManager = {
			getTheme: vi.fn(() => currentTheme),
			setTheme: vi.fn((theme: string) => {
				currentTheme = theme;
			}),
		};
		const fakeThis: any = {
			runtimeHost: usageRuntimeHost,
			session: { settingsManager },
			settingsManager,
			themeController: {
				setThemeInstance: vi.fn(() => ({ success: true })),
				setThemeName: vi.fn(() => {
					fakeThis.ui.requestRender();
					return { success: true };
				}),
			},
			ui: { requestRender: vi.fn() },
		};

		const uiContext = (InteractiveMode as any).prototype.createExtensionUIContext.call(fakeThis);
		const result = uiContext.setTheme("light");

		expect(result.success).toBe(true);
		expect(fakeThis.themeController.setThemeName).toHaveBeenCalledWith("light");
		expect(settingsManager.setTheme).toHaveBeenCalledWith("light");
		expect(currentTheme).toBe("light");
		expect(fakeThis.ui.requestRender).toHaveBeenCalledTimes(1);
	});

	test("does not persist invalid theme names", () => {
		initTheme("dark");

		const settingsManager = {
			getTheme: vi.fn(() => "dark"),
			setTheme: vi.fn(),
		};
		const fakeThis: any = {
			runtimeHost: usageRuntimeHost,
			session: { settingsManager },
			settingsManager,
			themeController: {
				setThemeInstance: vi.fn(() => ({ success: true })),
				setThemeName: vi.fn(() => ({ success: false, error: "Theme not found" })),
			},
			ui: { requestRender: vi.fn() },
		};

		const uiContext = (InteractiveMode as any).prototype.createExtensionUIContext.call(fakeThis);
		const result = uiContext.setTheme("__missing_theme__");

		expect(result.success).toBe(false);
		expect(fakeThis.themeController.setThemeName).toHaveBeenCalledWith("__missing_theme__");
		expect(settingsManager.setTheme).not.toHaveBeenCalled();
		expect(fakeThis.ui.requestRender).not.toHaveBeenCalled();
	});
});

describe("InteractiveMode.showExtensionCustom", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	test("overlay custom UI reclaims input after non-overlay custom UI closes", async () => {
		const terminal = new VirtualTerminal(80, 24);
		const ui = new TUI(terminal);
		const editorContainer = new Container();
		const editor = new TestFocusableComponent("EDITOR");
		const palette = new TestFocusableComponent("PALETTE");
		const overlay = new TestFocusableComponent("OVERLAY");
		const replacement = new TestFocusableComponent("REPLACEMENT");
		let closeOverlay: (value: string) => void = () => {
			throw new Error("closeOverlay was not initialized");
		};
		let closeReplacement: (value: string) => void = () => {
			throw new Error("closeReplacement was not initialized");
		};
		const fakeThis = {
			editor,
			editorContainer,
			keybindings: {},
			ui,
		};
		const showExtensionCustom = <T>(
			factory: (tui: TUI, theme: unknown, keybindings: unknown, done: (result: T) => void) => Component,
			options?: { overlay?: boolean },
		): Promise<T> =>
			(InteractiveMode as any).prototype.showExtensionCustom.call(fakeThis, factory, options) as Promise<T>;

		editorContainer.addChild(editor);
		ui.addChild(editorContainer);
		ui.addChild(palette);
		ui.setFocus(palette);
		ui.start();
		try {
			const overlayPromise = showExtensionCustom<string>(
				(_tui, _theme, _keybindings, done) => {
					closeOverlay = done;
					return overlay;
				},
				{ overlay: true },
			);
			await flushTui(ui, terminal);
			expect(overlay.focused).toBe(true);

			const replacementPromise = showExtensionCustom<string>((_tui, _theme, _keybindings, done) => {
				closeReplacement = done;
				return replacement;
			});
			await flushTui(ui, terminal);
			expect(replacement.focused).toBe(true);

			closeReplacement("done");
			await replacementPromise;
			await flushTui(ui, terminal);
			terminal.sendInput("x");
			await flushTui(ui, terminal);

			expect(overlay.inputs).toEqual(["x"]);
			expect(editor.inputs).toEqual([]);
			expect(overlay.focused).toBe(true);

			closeOverlay("closed");
			await overlayPromise;
		} finally {
			ui.stop();
		}
	});
});

describe("InteractiveMode.createExtensionUIContext addAutocompleteProvider", () => {
	test("stores wrapper factories and rebuilds autocomplete immediately", () => {
		const wrapper: AutocompleteProviderFactory = (current) => current;
		const fakeThis = {
			runtimeHost: usageRuntimeHost,
			autocompleteProviderWrappers: [] as AutocompleteProviderFactory[],
			setupAutocompleteProvider: vi.fn(),
		};

		const uiContext = (InteractiveMode as any).prototype.createExtensionUIContext.call(fakeThis);
		uiContext.addAutocompleteProvider(wrapper);

		expect(fakeThis.autocompleteProviderWrappers).toEqual([wrapper]);
		expect(fakeThis.setupAutocompleteProvider).toHaveBeenCalledTimes(1);
	});
});

describe("InteractiveMode.setupAutocompleteProvider", () => {
	test("stacks wrapper factories over a fresh base provider", () => {
		const defaultEditor = { setAutocompleteProvider: vi.fn() };
		const customEditor = { setAutocompleteProvider: vi.fn() };
		const calls: string[] = [];

		const wrap1: AutocompleteProviderFactory = (current): AutocompleteProvider => ({
			async getSuggestions(lines, cursorLine, cursorCol, options) {
				calls.push("getSuggestions:wrap1");
				return current.getSuggestions(lines, cursorLine, cursorCol, options);
			},
			applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
				calls.push("applyCompletion:wrap1");
				return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
			},
			shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
				calls.push("shouldTrigger:wrap1");
				return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
			},
		});
		const wrap2: AutocompleteProviderFactory = (current): AutocompleteProvider => ({
			async getSuggestions(lines, cursorLine, cursorCol, options) {
				calls.push("getSuggestions:wrap2");
				return current.getSuggestions(lines, cursorLine, cursorCol, options);
			},
			applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
				calls.push("applyCompletion:wrap2");
				return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
			},
			shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
				calls.push("shouldTrigger:wrap2");
				return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
			},
		});

		const fakeThis = {
			createBaseAutocompleteProvider: () => new CombinedAutocompleteProvider([], "/tmp/project", undefined),
			defaultEditor,
			editor: customEditor,
			autocompleteProviderWrappers: [wrap1, wrap2],
		};

		(InteractiveMode as any).prototype.setupAutocompleteProvider.call(fakeThis);

		expect(defaultEditor.setAutocompleteProvider).toHaveBeenCalledTimes(1);
		expect(customEditor.setAutocompleteProvider).toHaveBeenCalledTimes(1);
		const provider = defaultEditor.setAutocompleteProvider.mock.calls[0]?.[0] as AutocompleteProvider;
		expect(provider).toBe(customEditor.setAutocompleteProvider.mock.calls[0]?.[0]);
		expect(provider.shouldTriggerFileCompletion?.(["foo"], 0, 3)).toBe(true);
		expect(calls).toEqual(["shouldTrigger:wrap2", "shouldTrigger:wrap1"]);
	});

	test("merges triggerCharacters from wrapper factories", () => {
		const defaultEditor = { setAutocompleteProvider: vi.fn() };
		const customEditor = { setAutocompleteProvider: vi.fn() };
		const passThrough =
			(triggerCharacters: string[]): AutocompleteProviderFactory =>
			(current) => ({
				triggerCharacters,
				getSuggestions: (lines, cursorLine, cursorCol, options) =>
					current.getSuggestions(lines, cursorLine, cursorCol, options),
				applyCompletion: (lines, cursorLine, cursorCol, item, prefix) =>
					current.applyCompletion(lines, cursorLine, cursorCol, item, prefix),
			});

		const fakeThis = {
			createBaseAutocompleteProvider: () => new CombinedAutocompleteProvider([], "/tmp/project", undefined),
			defaultEditor,
			editor: customEditor,
			autocompleteProviderWrappers: [passThrough(["$"]), passThrough(["!"])],
		};

		(
			InteractiveMode as unknown as {
				prototype: { setupAutocompleteProvider: (this: typeof fakeThis) => void };
			}
		).prototype.setupAutocompleteProvider.call(fakeThis);

		const provider = defaultEditor.setAutocompleteProvider.mock.calls[0]?.[0] as AutocompleteProvider;
		expect(provider.triggerCharacters).toEqual(["$", "!"]);
	});
});

describe("InteractiveMode.createBaseAutocompleteProvider", () => {
	test("matches model command arguments across provider/model order", async () => {
		type TestModel = { id: string; provider: string; name: string };
		type FakeInteractiveMode = {
			session: {
				modelRuntime: { getAvailable: () => TestModel[] };
				promptTemplates: [];
				extensionRunner: { getRegisteredCommands: () => [] };
				resourceLoader: { getSkills: () => { skills: [] } };
			};
			settingsManager: { getEnableSkillCommands: () => boolean };
			skillCommands: Map<string, string>;
			sessionManager: { getCwd: () => string };
			fdPath: null;
		};

		const createBaseAutocompleteProvider = (
			InteractiveMode as unknown as {
				prototype: { createBaseAutocompleteProvider(this: FakeInteractiveMode): AutocompleteProvider };
			}
		).prototype.createBaseAutocompleteProvider;
		const models = [
			{ id: "gpt-5.2-codex", provider: "github-copilot", name: "GPT-5.2 Codex" },
			{ id: "gpt-5.5", provider: "openai-codex", name: "GPT-5.5" },
		];
		const fakeThis: FakeInteractiveMode = {
			session: {
				modelRuntime: { getAvailable: () => models },
				promptTemplates: [],
				extensionRunner: { getRegisteredCommands: () => [] },
				resourceLoader: { getSkills: () => ({ skills: [] }) },
			},
			settingsManager: { getEnableSkillCommands: () => false },
			skillCommands: new Map(),
			sessionManager: { getCwd: () => "/tmp" },
			fdPath: null,
		};

		const provider = createBaseAutocompleteProvider.call(fakeThis);
		const line = "/model codexgpt";
		const suggestions = await provider.getSuggestions([line], 0, line.length, {
			signal: new AbortController().signal,
		});

		expect(suggestions?.items.map((item) => item.value)).toEqual([
			"openai-codex/gpt-5.5",
			"github-copilot/gpt-5.2-codex",
		]);
	});

	test("matches login command arguments by provider id and name", async () => {
		type FakeInteractiveMode = {
			session: {
				modelRuntime: { getAvailable: () => [] };
				promptTemplates: [];
				extensionRunner: { getRegisteredCommands: () => [] };
				resourceLoader: { getSkills: () => { skills: [] } };
			};
			settingsManager: { getEnableSkillCommands: () => boolean };
			skillCommands: Map<string, string>;
			sessionManager: { getCwd: () => string };
			fdPath: null;
			getLoginProviderOptions: () => AuthSelectorProvider[];
		};

		const createBaseAutocompleteProvider = (
			InteractiveMode as unknown as {
				prototype: { createBaseAutocompleteProvider(this: FakeInteractiveMode): AutocompleteProvider };
			}
		).prototype.createBaseAutocompleteProvider;
		const fakeThis: FakeInteractiveMode = {
			session: {
				modelRuntime: { getAvailable: () => [] },
				promptTemplates: [],
				extensionRunner: { getRegisteredCommands: () => [] },
				resourceLoader: { getSkills: () => ({ skills: [] }) },
			},
			settingsManager: { getEnableSkillCommands: () => false },
			skillCommands: new Map(),
			sessionManager: { getCwd: () => "/tmp" },
			fdPath: null,
			getLoginProviderOptions: () => [
				{ id: "anthropic", name: "Anthropic", authType: "oauth" },
				{ id: "anthropic", name: "Anthropic", authType: "api_key" },
				{ id: "openai", name: "OpenAI", authType: "api_key" },
			],
		};

		const provider = createBaseAutocompleteProvider.call(fakeThis);
		const line = "/login subscription anthrop";
		const suggestions = await provider.getSuggestions([line], 0, line.length, {
			signal: new AbortController().signal,
		});

		expect(suggestions?.items).toEqual([
			{
				value: "anthropic",
				label: "anthropic",
				description: "Anthropic · subscription/API key",
				candidate: {
					kind: "argument",
					id: "argument:login:anthropic",
					displayLabel: "anthropic",
					invocationText: "anthropic",
					source: "core",
				},
			},
		]);
	});
});
