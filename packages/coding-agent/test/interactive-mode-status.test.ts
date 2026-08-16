import {
  type AutocompleteProvider,
  type CancelClaim,
  CombinedAutocompleteProvider,
} from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { type Component, Container, type Focusable, TUI } from "../../tui/src/tui.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type {
  AutocompleteProviderFactory,
  ExtensionUIContext,
} from "../src/core/extensions/types.ts";
import type { EffectiveProfileOptions } from "../src/core/profile.ts";
import type { ResourceDiagnostic } from "../src/core/resource-loader.ts";
import {
  createInteractiveAutocompleteProvider,
  type InteractiveAutocompleteProviderOptions,
} from "../src/modes/interactive/autocomplete-provider.ts";
import { HomeSurfaceComponent } from "../src/modes/interactive/components/home-surface.ts";
import { SESSION_HINTS } from "../src/modes/interactive/components/session-hints.ts";
import {
  StartupDiagnosticsInboxComponent,
  type StartupDiagnostic,
} from "../src/modes/interactive/components/startup-diagnostics-inbox.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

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

type ShowLoadedResourcesOptions = {
  extensions?: Array<{ path: string; sourceInfo?: unknown }>;
  force?: boolean;
  showDiagnosticsWhenQuiet?: boolean;
};

type StartupSurfaceThis = {
  version: string;
  loadedResourcesContainer: Container;
  homeSurface: HomeSurfaceComponent;
  startupDiagnosticsInbox: StartupDiagnosticsInboxComponent;
  startupDiagnostics: Map<string, StartupDiagnostic>;
  updateNotice: { readonly value: string | undefined; start(): void };
  starInvite: { readonly value: { readonly text: string; readonly url: string } | undefined };
  ui: { requestRender(): void };
  sessionManager: { getSessionId(): string };
  session: {
    model: { id: string } | undefined;
    getActiveProfileName(): string;
    resourceLoader: {
      getSkills(): {
        skills: Array<{ filePath: string; name: string }>;
        diagnostics: ResourceDiagnostic[];
      };
      getPrompts(): { prompts: unknown[]; diagnostics: ResourceDiagnostic[] };
      getThemes(): { themes: unknown[]; diagnostics: ResourceDiagnostic[] };
      getExtensions(): { extensions: unknown[]; errors: Array<{ error: string; path: string }> };
    };
    extensionRunner: {
      getShortcutDiagnostics(): ResourceDiagnostic[];
      getRegisteredCommands(): ResourceDiagnostic[];
    };
  };
  getBuiltInCommandConflictDiagnostics(extensionRunner: unknown): ResourceDiagnostic[];
  formatDisplayPath(value: string): string;
  collectResourceDiagnostics(): StartupDiagnostic[];
  replaceResourceDiagnostics(diagnostics: readonly StartupDiagnostic[]): void;
  renderStartupSurface(): void;
};

type SetToolsExpandedThis = {
  toolOutputExpanded: boolean;
  customHeader: { setExpanded(expanded: boolean): void } | undefined;
  builtInHeader: { setExpanded(expanded: boolean): void };
  loadedResourcesContainer: { children: Array<{ setExpanded(expanded: boolean): void }> };
  chatContainer: { children: Array<{ setExpanded(expanded: boolean): void }> };
  ui: { requestRender(): void };
  showStatus(message: string): void;
};

type SetWorkingVisibleThis = {
  workingVisible: boolean;
  session: { isStreaming: boolean };
  activeStatusIndicator: { kind: string } | undefined;
  clearStatusIndicator(kind?: string): void;
  ui: { requestRender(): void };
};

type CreateExtensionUIContextThis = {
  runtimeHost: typeof usageRuntimeHost;
  session: { settingsManager: { getTheme(): string | undefined; setTheme(theme: string): void } };
  settingsManager: { getTheme(): string | undefined; setTheme(theme: string): void };
  themeController: {
    setThemeInstance(theme: unknown): { success: boolean; error?: string };
    setThemeName(name: string): { success: boolean; error?: string };
  };
  ui: { requestRender(): void };
  profileOptions(): EffectiveProfileOptions;
};

const fakeProfileOptions = (): EffectiveProfileOptions => ({
  cwd: "/tmp/sypi-test",
  agentDir: "/tmp/sypi-test",
  projectTrusted: false,
});

type ShowExtensionCustomThis = {
  editor: TestFocusableComponent;
  editorContainer: Container;
  keybindings: Record<string, never>;
  ui: TUI;
};

type SetupAutocompleteThis = {
  createBaseAutocompleteProvider(): AutocompleteProvider;
  defaultEditor: { setAutocompleteProvider(provider: AutocompleteProvider): void };
  editor: { setAutocompleteProvider?(provider: AutocompleteProvider): void };
  autocompleteProviderWrappers: AutocompleteProviderFactory[];
  autocompleteProvider?: AutocompleteProvider;
};

const interactivePrototype = InteractiveMode.prototype as unknown as {
  showLoadedResources(this: StartupSurfaceThis, options?: ShowLoadedResourcesOptions): void;
  collectResourceDiagnostics(this: StartupSurfaceThis): StartupDiagnostic[];
  replaceResourceDiagnostics(
    this: StartupSurfaceThis,
    diagnostics: readonly StartupDiagnostic[],
  ): void;
  renderStartupSurface(this: StartupSurfaceThis): void;
  setToolsExpanded(this: SetToolsExpandedThis, expanded: boolean): void;
  setWorkingVisible(this: SetWorkingVisibleThis, visible: boolean): void;
  createExtensionUIContext(this: CreateExtensionUIContextThis): ExtensionUIContext;
  showExtensionCustom<T>(
    this: ShowExtensionCustomThis,
    factory: (
      tui: TUI,
      theme: unknown,
      keybindings: unknown,
      done: (result: T) => void,
    ) => Component,
    options?: { overlay?: boolean },
  ): Promise<T>;
  setupAutocompleteProvider(this: SetupAutocompleteThis): void;
};

describe("InteractiveMode startup surface", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  function createStartupSurfaceThis(options?: {
    skills?: Array<{ filePath: string; name: string }>;
    diagnostics?: Array<{ type: "warning" | "error" | "collision"; message: string }>;
  }): StartupSurfaceThis {
    const loadedResourcesContainer = new Container();
    const fakeThis: StartupSurfaceThis = {
      version: "0.2.0",
      loadedResourcesContainer,
      homeSurface: new HomeSurfaceComponent({
        version: "0.2.0",
        profile: "personal",
        model: "choose model",
        skillCount: 0,
        hint: SESSION_HINTS[0],
      }),
      startupDiagnosticsInbox: new StartupDiagnosticsInboxComponent([]),
      startupDiagnostics: new Map(),
      updateNotice: { value: undefined, start: () => {} },
      starInvite: { value: undefined },
      ui: { requestRender: vi.fn<() => void>() },
      sessionManager: { getSessionId: () => "startup-test-session" },
      session: {
        model: { id: "test-model" },
        getActiveProfileName: () => "personal",
        resourceLoader: {
          getSkills: () => ({
            skills: options?.skills ?? [],
            diagnostics: options?.diagnostics ?? [],
          }),
          getPrompts: () => ({ prompts: [], diagnostics: [] }),
          getThemes: () => ({ themes: [], diagnostics: [] }),
          getExtensions: () => ({ extensions: [], errors: [] }),
        },
        extensionRunner: {
          getShortcutDiagnostics: () => [],
          getRegisteredCommands: () => [],
        },
      },
      getBuiltInCommandConflictDiagnostics: () => [],
      formatDisplayPath: (value: string) => value,
      collectResourceDiagnostics: () =>
        interactivePrototype.collectResourceDiagnostics.call(fakeThis),
      replaceResourceDiagnostics: (diagnostics: readonly StartupDiagnostic[]) =>
        interactivePrototype.replaceResourceDiagnostics.call(fakeThis, diagnostics),
      renderStartupSurface: () => interactivePrototype.renderStartupSurface.call(fakeThis),
    };
    return fakeThis;
  }

  test("shows focused home facts instead of loaded-resource transcript", () => {
    const fakeThis = createStartupSurfaceThis({
      skills: [{ filePath: "/tmp/skill/SKILL.md", name: "commit" }],
    });

    interactivePrototype.showLoadedResources.call(fakeThis);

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

    interactivePrototype.showLoadedResources.call(fakeThis);

    const output = renderAll(fakeThis.loadedResourcesContainer);
    expect(fakeThis.startupDiagnostics).toHaveLength(1);
    expect(output).toContain("1 needs review");
    expect(output).toContain("1 warning");
    expect(output).toContain("/doctor");
    expect(output).not.toContain("duplicate skill name");
  });

  test("omits diagnostics inbox when startup facts are healthy", () => {
    const fakeThis = createStartupSurfaceThis({
      skills: [
        { filePath: "/tmp/skill/SKILL.md", name: "commit" },
        { filePath: "/tmp/skill/review/SKILL.md", name: "review" },
      ],
    });

    interactivePrototype.showLoadedResources.call(fakeThis);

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

    interactivePrototype.showLoadedResources.call(fakeThis);
    fakeThis.session.resourceLoader.getSkills = () => ({ skills: [], diagnostics: [] });
    interactivePrototype.showLoadedResources.call(fakeThis);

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

    interactivePrototype.showLoadedResources.call(fakeThis);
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
      readonly chatContainer: { readonly cancelClaim: CancelClaim };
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
    const onEscape = vi.fn<() => void>();
    const session = {
      isStreaming: false,
      isBashRunning: false,
      isCompacting: false,
      abortBash: vi.fn<() => void>(),
      abortCompaction: vi.fn<() => void>(),
      abortRetry: vi.fn<() => void>(),
    };
    const privatePrototype = InteractiveMode.prototype as unknown as CancellationPrivate;
    const restoreQueuedMessagesToEditor = vi.fn<() => number>(() => 0);
    const context: CancellationContext = {
      session,
      chatContainer: {
        cancelClaim: {
          rung: "request",
          isActive: () => false,
          settle: () => {},
        },
      },
      ui: {
        setCancelKeyMatcher: (next: (data: string) => boolean) => {
          matcher = next;
        },
        registerCancelClaim: (claim: CancelClaim) => {
          claims.push(claim);
          return () => {};
        },
      },
      keybindings: {
        matches: (data: string, action: string) => action === "app.interrupt" && data === "cancel",
      },
      defaultEditor: { onEscape },
      restoreQueuedMessagesToEditor,
      abortLiveOperation: () => privatePrototype.abortLiveOperation.call(context),
      isBashMode: false,
      retryEscapeHandler: undefined,
    };

    privatePrototype.configureCancellation.call(context);
    expect(matcher?.("cancel")).toBe(true);
    expect(claims.map((claim) => claim.rung)).toEqual(["request", "live-operation", "shell-mode"]);

    const live = claims[1];
    const shell = claims[2];
    expect(live?.isActive()).toBe(false);
    session.isStreaming = true;
    expect(live?.isActive()).toBe(true);
    live?.settle({ kind: "keyboard", data: "cancel" });
    context.isBashMode = true;
    expect(shell?.isActive()).toBe(true);
    expect(restoreQueuedMessagesToEditor).toHaveBeenCalledWith({ abort: true });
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
      abortBash: vi.fn<() => void>(),
      abortCompaction: vi.fn<() => void>(),
      abortRetry: vi.fn<() => void>(),
    };
    const restoreQueuedMessagesToEditor = vi.fn<() => number>(() => 0);
    const context: CancellationContext = {
      session,
      restoreQueuedMessagesToEditor,
      retryEscapeHandler: () => {},
    };
    const privatePrototype = InteractiveMode.prototype as unknown as {
      abortLiveOperation(this: CancellationContext): void;
    };

    privatePrototype.abortLiveOperation.call(context);

    expect(restoreQueuedMessagesToEditor).toHaveBeenCalledWith({ abort: true });
    expect(session.abortBash).toHaveBeenCalledOnce();
    expect(session.abortCompaction).toHaveBeenCalledOnce();
    expect(session.abortRetry).toHaveBeenCalledOnce();
  });
});

describe("InteractiveMode.setToolsExpanded", () => {
  test("applies expansion state to the active header and chat entries", () => {
    const header = { setExpanded: vi.fn<(expanded: boolean) => void>() };
    const loadedResourcesChild = { setExpanded: vi.fn<(expanded: boolean) => void>() };
    const chatChild = { setExpanded: vi.fn<(expanded: boolean) => void>() };
    const showStatus = vi.fn<(message: string) => void>();
    const fakeThis: SetToolsExpandedThis = {
      toolOutputExpanded: false,
      customHeader: undefined,
      builtInHeader: header,
      loadedResourcesContainer: { children: [loadedResourcesChild] },
      chatContainer: { children: [chatChild] },
      ui: { requestRender: vi.fn<() => void>() },
      showStatus,
    };

    interactivePrototype.setToolsExpanded.call(fakeThis, true);

    expect(fakeThis.toolOutputExpanded).toBe(true);
    expect(header.setExpanded).toHaveBeenCalledWith(true);
    expect(loadedResourcesChild.setExpanded).toHaveBeenCalledWith(true);
    expect(chatChild.setExpanded).toHaveBeenCalledWith(true);
    expect(showStatus).toHaveBeenCalledWith("tool output: expanded");
  });
});

describe("InteractiveMode.setWorkingVisible", () => {
  test("hides an active working indicator immediately", () => {
    const clearStatusIndicator = vi.fn<(kind?: string) => void>();
    const requestRender = vi.fn<() => void>();
    const fakeThis: SetWorkingVisibleThis = {
      workingVisible: true,
      session: { isStreaming: true },
      activeStatusIndicator: { kind: "working" },
      clearStatusIndicator,
      ui: { requestRender },
    };

    interactivePrototype.setWorkingVisible.call(fakeThis, false);

    expect(fakeThis.workingVisible).toBe(false);
    expect(clearStatusIndicator).toHaveBeenCalledWith("working");
    expect(requestRender).toHaveBeenCalledOnce();
  });
});

describe("InteractiveMode.createExtensionUIContext setTheme", () => {
  test("persists theme changes to settings manager", () => {
    initTheme("dark");

    let currentTheme = "dark";
    const settingsManager = {
      getTheme: vi.fn<() => string | undefined>(() => currentTheme),
      setTheme: vi.fn<(theme: string) => void>((theme: string) => {
        currentTheme = theme;
      }),
    };
    const requestRender = vi.fn<() => void>();
    const setThemeName = vi.fn<(name: string) => { success: boolean; error?: string }>(() => {
      requestRender();
      return { success: true };
    });
    const fakeThis: CreateExtensionUIContextThis = {
      runtimeHost: usageRuntimeHost,
      session: { settingsManager },
      settingsManager,
      themeController: {
        setThemeInstance: vi.fn<(theme: unknown) => { success: boolean; error?: string }>(() => ({
          success: true,
        })),
        setThemeName,
      },
      ui: { requestRender },
      profileOptions: fakeProfileOptions,
    };

    const uiContext = interactivePrototype.createExtensionUIContext.call(fakeThis);
    const result = uiContext.setTheme("light");

    expect(result.success).toBe(true);
    expect(setThemeName).toHaveBeenCalledWith("light");
    expect(settingsManager.setTheme).toHaveBeenCalledWith("light");
    expect(currentTheme).toBe("light");
    expect(requestRender).toHaveBeenCalledTimes(1);
  });

  test("does not persist invalid theme names", () => {
    initTheme("dark");

    const settingsManager = {
      getTheme: vi.fn<() => string | undefined>(() => "dark"),
      setTheme: vi.fn<(theme: string) => void>(),
    };
    const requestRender = vi.fn<() => void>();
    const setThemeName = vi.fn<(name: string) => { success: boolean; error?: string }>(() => ({
      success: false,
      error: "Theme not found",
    }));
    const fakeThis: CreateExtensionUIContextThis = {
      runtimeHost: usageRuntimeHost,
      session: { settingsManager },
      settingsManager,
      themeController: {
        setThemeInstance: vi.fn<(theme: unknown) => { success: boolean; error?: string }>(() => ({
          success: true,
        })),
        setThemeName,
      },
      ui: { requestRender },
      profileOptions: fakeProfileOptions,
    };

    const uiContext = interactivePrototype.createExtensionUIContext.call(fakeThis);
    const result = uiContext.setTheme("__missing_theme__");

    expect(result.success).toBe(false);
    expect(setThemeName).toHaveBeenCalledWith("__missing_theme__");
    expect(settingsManager.setTheme).not.toHaveBeenCalled();
    expect(requestRender).not.toHaveBeenCalled();
  });
});

function uninitializedClose(name: string): (value: string) => void {
  return () => {
    throw new Error(`${name} was not initialized`);
  };
}

const identityWrapper: AutocompleteProviderFactory = (current) => current;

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
    let closeOverlay: (value: string) => void = uninitializedClose("closeOverlay");
    let closeReplacement: (value: string) => void = uninitializedClose("closeReplacement");
    const fakeThis: ShowExtensionCustomThis = {
      editor,
      editorContainer,
      keybindings: {},
      ui,
    };
    const showExtensionCustom = <T>(
      factory: (
        tui: TUI,
        theme: unknown,
        keybindings: unknown,
        done: (result: T) => void,
      ) => Component,
      options?: { overlay?: boolean },
    ): Promise<T> =>
      interactivePrototype.showExtensionCustom.call(fakeThis, factory, options) as Promise<T>;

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
    const setupAutocompleteProvider = vi.fn<() => void>();
    const fakeThis: CreateExtensionUIContextThis & {
      autocompleteProviderWrappers: AutocompleteProviderFactory[];
      setupAutocompleteProvider(): void;
    } = {
      runtimeHost: usageRuntimeHost,
      session: { settingsManager: { getTheme: () => undefined, setTheme: () => {} } },
      settingsManager: { getTheme: () => undefined, setTheme: () => {} },
      themeController: {
        setThemeInstance: () => ({ success: true }),
        setThemeName: () => ({ success: true }),
      },
      ui: { requestRender: vi.fn<() => void>() },
      profileOptions: fakeProfileOptions,
      autocompleteProviderWrappers: [],
      setupAutocompleteProvider,
    };

    const uiContext = interactivePrototype.createExtensionUIContext.call(fakeThis);
    uiContext.addAutocompleteProvider(identityWrapper);

    expect(fakeThis.autocompleteProviderWrappers).toEqual([identityWrapper]);
    expect(setupAutocompleteProvider).toHaveBeenCalledTimes(1);
  });
});

function withTriggerCharacters(triggerCharacters: string[]): AutocompleteProviderFactory {
  return (current) => ({
    triggerCharacters,
    getSuggestions: (lines, cursorLine, cursorCol, options) =>
      current.getSuggestions(lines, cursorLine, cursorCol, options),
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) =>
      current.applyCompletion(lines, cursorLine, cursorCol, item, prefix),
  });
}

describe("InteractiveMode.setupAutocompleteProvider", () => {
  test("stacks wrapper factories over a fresh base provider", () => {
    const defaultEditor = {
      setAutocompleteProvider: vi.fn<(provider: AutocompleteProvider) => void>(),
    };
    const customEditor = {
      setAutocompleteProvider: vi.fn<(provider: AutocompleteProvider) => void>(),
    };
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

    const fakeThis: SetupAutocompleteThis = {
      createBaseAutocompleteProvider: () =>
        new CombinedAutocompleteProvider([], "/tmp/project", undefined),
      defaultEditor,
      editor: customEditor,
      autocompleteProviderWrappers: [wrap1, wrap2],
    };

    interactivePrototype.setupAutocompleteProvider.call(fakeThis);

    expect(defaultEditor.setAutocompleteProvider).toHaveBeenCalledTimes(1);
    expect(customEditor.setAutocompleteProvider).toHaveBeenCalledTimes(1);
    const provider = defaultEditor.setAutocompleteProvider.mock
      .calls[0]?.[0] as AutocompleteProvider;
    expect(provider).toBe(customEditor.setAutocompleteProvider.mock.calls[0]?.[0]);
    expect(provider.shouldTriggerFileCompletion?.(["foo"], 0, 3)).toBe(true);
    expect(calls).toEqual(["shouldTrigger:wrap2", "shouldTrigger:wrap1"]);
  });

  test("merges triggerCharacters from wrapper factories", () => {
    const defaultEditor = {
      setAutocompleteProvider: vi.fn<(provider: AutocompleteProvider) => void>(),
    };
    const customEditor = {
      setAutocompleteProvider: vi.fn<(provider: AutocompleteProvider) => void>(),
    };
    const fakeThis: SetupAutocompleteThis = {
      createBaseAutocompleteProvider: () =>
        new CombinedAutocompleteProvider([], "/tmp/project", undefined),
      defaultEditor,
      editor: customEditor,
      autocompleteProviderWrappers: [withTriggerCharacters(["$"]), withTriggerCharacters(["!"])],
    };

    interactivePrototype.setupAutocompleteProvider.call(fakeThis);

    const provider = defaultEditor.setAutocompleteProvider.mock
      .calls[0]?.[0] as AutocompleteProvider;
    expect(provider.triggerCharacters).toEqual(["$", "!"]);
  });

  test("preserves base launcher triggerCharacters when wrappers are installed", () => {
    const defaultEditor = {
      setAutocompleteProvider: vi.fn<(provider: AutocompleteProvider) => void>(),
    };
    const customEditor = {
      setAutocompleteProvider: vi.fn<(provider: AutocompleteProvider) => void>(),
    };
    const base = new CombinedAutocompleteProvider([], "/tmp/project", undefined);
    const baseProvider: AutocompleteProvider = {
      triggerCharacters: ["!", ":", ">", "$"],
      getSuggestions: (lines, cursorLine, cursorCol, options) =>
        base.getSuggestions(lines, cursorLine, cursorCol, options),
      applyCompletion: (lines, cursorLine, cursorCol, item, prefix) =>
        base.applyCompletion(lines, cursorLine, cursorCol, item, prefix),
    };
    const fakeThis: SetupAutocompleteThis = {
      createBaseAutocompleteProvider: () => baseProvider,
      defaultEditor,
      editor: customEditor,
      autocompleteProviderWrappers: [withTriggerCharacters(["@"])],
    };

    interactivePrototype.setupAutocompleteProvider.call(fakeThis);

    const provider = defaultEditor.setAutocompleteProvider.mock
      .calls[0]?.[0] as AutocompleteProvider;
    expect(provider.triggerCharacters).toEqual(["!", ":", ">", "$", "@"]);
  });
});

function createAutocompleteProviderOptions(
  overrides: Partial<InteractiveAutocompleteProviderOptions> = {},
): InteractiveAutocompleteProviderOptions {
  return {
    getModels: async () => [],
    getLoginProviderOptions: () => [],
    getProfileNames: () => [],
    promptTemplates: [],
    extensionCommands: [],
    skills: [],
    enableSkillCommands: false,
    skillCommands: new Map(),
    getComposerHistory: () => [],
    getShellCommands: () => [],
    getSettingValue: () => undefined,
    cwd: "/tmp",
    fdPath: undefined,
    ...overrides,
  };
}

describe("createInteractiveAutocompleteProvider", () => {
  test("matches model command arguments across provider/model order", async () => {
    const models = [
      { id: "gpt-5.2-codex", provider: "github-copilot", name: "GPT-5.2 Codex" },
      { id: "gpt-5.5", provider: "openai-codex", name: "GPT-5.5" },
    ];
    const provider = createInteractiveAutocompleteProvider(
      createAutocompleteProviderOptions({ getModels: async () => models }),
    );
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
    const provider = createInteractiveAutocompleteProvider(
      createAutocompleteProviderOptions({
        getLoginProviderOptions: () => [
          { id: "anthropic", name: "Anthropic", authType: "oauth" },
          { id: "anthropic", name: "Anthropic", authType: "api_key" },
          { id: "openai", name: "OpenAI", authType: "api_key" },
        ],
      }),
    );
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

  test("keeps skills out of the slash palette and routes them through $", async () => {
    const provider = createInteractiveAutocompleteProvider(
      createAutocompleteProviderOptions({
        enableSkillCommands: true,
        skills: [
          {
            name: "review-code",
            description: "review code changes",
            filePath: "/tmp/review-code/SKILL.md",
            sourceInfo: {
              path: "/tmp/review-code/SKILL.md",
              source: "npm:@sypi/review@1.0.0",
              scope: "project",
              origin: "package",
            },
          },
        ],
      }),
    );
    const signal = new AbortController().signal;

    expect(provider.triggerCharacters).toEqual(["@", "$", ":", "!"]);
    const slash = await provider.getSuggestions(["/skill"], 0, 6, { signal });
    expect(slash?.items.some((item) => item.value === "skill:review-code") ?? false).toBe(false);
    const slashArgument = "/model $review";
    const slashArgumentSuggestions = await provider.getSuggestions(
      [slashArgument],
      0,
      slashArgument.length,
      { signal },
    );
    expect(
      slashArgumentSuggestions?.items.some((item) => item.value === "review-code") ?? false,
    ).toBe(false);

    const launcher = await provider.getSuggestions(["$review"], 0, 7, { signal });
    expect(launcher?.items[0]).toMatchObject({
      value: "review-code",
      label: "review-code",
      description: "review code changes",
      candidate: {
        source: "p:npm:@sypi/review@1.0.0",
      },
    });
    const item = launcher?.items[0];
    if (item === undefined || launcher === null)
      throw new Error("skill launcher suggestion missing");
    expect(provider.applyCompletion(["$review"], 0, 7, item, launcher.prefix).lines[0]).toBe(
      "$review-code",
    );
  });

  test("searches settings rows from the colon palette and shows current values", async () => {
    const provider = createInteractiveAutocompleteProvider(
      createAutocompleteProviderOptions({
        getSettingValue: (id) => (id === "cache-miss-notices" ? "on" : undefined),
      }),
    );
    const line = ":cache";
    const suggestions = await provider.getSuggestions([line], 0, line.length, {
      signal: new AbortController().signal,
    });
    const item = suggestions?.items.find(
      (candidate) => candidate.candidate?.id === "settings:cache-miss-notices",
    );

    expect(item).toMatchObject({
      value: "interaction/cache-miss-notices",
      description: expect.stringContaining("current on"),
    });
    if (suggestions === null || item === undefined) throw new Error("settings row missing");
    expect(provider.applyCompletion([line], 0, line.length, item, suggestions.prefix)).toEqual({
      lines: ["/settings interaction/cache-miss-notices"],
      cursorLine: 0,
      cursorCol: "/settings interaction/cache-miss-notices".length,
    });

    const slash = await provider.getSuggestions(["/cache"], 0, 6, {
      signal: new AbortController().signal,
    });
    expect(
      slash?.items.some((candidate) => candidate.candidate?.id.startsWith("settings:")) ?? false,
    ).toBe(false);
  });

  test("merges virtual context references with @file completion", async () => {
    const provider = createInteractiveAutocompleteProvider(createAutocompleteProviderOptions());
    const line = "review @diag";
    const suggestions = await provider.getSuggestions([line], 0, line.length, {
      signal: new AbortController().signal,
    });

    expect(suggestions?.items).toContainEqual(
      expect.objectContaining({ value: "@diagnostics", label: "diagnostics" }),
    );
  });

  test("offers recent and project shell commands while preserving !!", async () => {
    const provider = createInteractiveAutocompleteProvider(
      createAutocompleteProviderOptions({
        getComposerHistory: () => ["!npm test", "!!git status"],
        getShellCommands: () => [
          { command: "npm run check", label: "check", description: "project script" },
        ],
      }),
    );
    const line = "!!check";
    const suggestions = await provider.getSuggestions([line], 0, line.length, {
      signal: new AbortController().signal,
    });
    const item = suggestions?.items.find((candidate) => candidate.value === "npm run check");

    expect(suggestions?.prefix).toBe("!!check");
    expect(item).toMatchObject({
      label: "check",
      description: "project script",
      candidate: {
        kind: "shell",
        invocationText: "!!npm run check",
      },
    });
    if (suggestions === null || item === undefined) throw new Error("shell command missing");
    expect(
      provider.applyCompletion([line], 0, line.length, item, suggestions.prefix).lines,
    ).toEqual(["!!npm run check"]);

    const shellText = "!!echo $HOME";
    expect(
      await provider.getSuggestions([shellText], 0, shellText.length, {
        signal: new AbortController().signal,
      }),
    ).toBeNull();
  });
});
