import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS, getSlashCommandAliasNames } from "../src/core/slash-commands.ts";
import type { SourceInfo } from "../src/core/source-info.ts";
import {
  createInteractiveAutocompleteProvider,
  type InteractiveAutocompleteProviderOptions,
} from "../src/modes/interactive/autocomplete-provider.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type CommandContext = {
  options: {};
  editor: {
    addToHistory?: (text: string) => void;
    setText: (text: string) => void;
  };
  session: {
    isCompacting: boolean;
    isStreaming: boolean;
    isBashRunning: boolean;
    prompt: (text: string, options?: unknown) => Promise<void>;
    extensionRunner: { getCommand: (name: string) => unknown };
  };
  flushPendingBashComponents: () => void;
  confirmPromptCacheIdle: () => Promise<boolean>;
  isExtensionCommand: (text: string) => boolean;
  handleModelCommand: (searchTerm?: string) => Promise<void>;
  handleProfileCommand: (name: string) => Promise<void>;
  handleThemeCommand: (name: string) => Promise<void>;
  handleLocalUsageCommand: () => Promise<void>;
  handleProviderUsageCommand: (providerRef: string) => Promise<void>;
  showSettingsSelector: (settingsDeepLink?: string) => void;
  showUserMessageSelector: () => void;
  shutdown: () => Promise<void>;
  onInputCallback?: (input: { text: string; images: unknown[] }) => void;
  pendingUserInputs: Array<{ text: string; images: unknown[] }>;
};

type InteractiveModePrototype = {
  routeEditorSubmit(this: CommandContext, text: string): Promise<void>;
  handleProfileCommand(this: ProfileCommandContext, name: string): Promise<void>;
  handleThemeCommand(this: ThemeCommandContext, name: string): Promise<void>;
};

type ProfileCommandContext = {
  runtimeHost: { services: { agentDir: string } };
  session: { reload: () => Promise<void> };
  themeController: { applyFromSettings: () => Promise<void> };
  showStatus: (message: string) => void;
  showError: (message: string) => void;
};

type ThemeCommandContext = {
  themeController: { setThemeName: (name: string, showError: boolean) => { success: boolean } };
  settingsManager: { setTheme: (name: string) => void; flush: () => Promise<void> };
  showStatus: (message: string) => void;
  showError: (message: string) => void;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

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

function createContext(ownedCommands: readonly string[] = []): CommandContext {
  return {
    options: {},
    editor: {
      addToHistory: vi.fn<(text: string) => void>(),
      setText: vi.fn<(text: string) => void>(),
    },
    session: {
      isCompacting: false,
      isStreaming: false,
      isBashRunning: false,
      prompt: vi.fn<(text: string, options?: unknown) => Promise<void>>(async () => {}),
      extensionRunner: {
        getCommand: (name: string) => (ownedCommands.includes(name) ? { name } : undefined),
      },
    },
    flushPendingBashComponents: vi.fn<() => void>(),
    confirmPromptCacheIdle: vi.fn<() => Promise<boolean>>(async () => true),
    isExtensionCommand: (text: string) => {
      const spaceIndex = text.indexOf(" ");
      const name = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
      return ownedCommands.includes(name);
    },
    handleModelCommand: vi.fn<(searchTerm?: string) => Promise<void>>(async () => {}),
    handleProfileCommand: vi.fn<(name: string) => Promise<void>>(async () => {}),
    handleThemeCommand: vi.fn<(name: string) => Promise<void>>(async () => {}),
    handleLocalUsageCommand: vi.fn<() => Promise<void>>(async () => {}),
    handleProviderUsageCommand: vi.fn<(providerRef: string) => Promise<void>>(async () => {}),
    showSettingsSelector: vi.fn<(settingsDeepLink?: string) => void>(),
    showUserMessageSelector: vi.fn<() => void>(),
    shutdown: vi.fn<() => Promise<void>>(async () => {}),
    pendingUserInputs: [],
  };
}

describe("InteractiveMode canonical command aliases", () => {
  it("routes exit aliases through one shutdown handler", async () => {
    const context = createContext();

    await interactiveModePrototype.routeEditorSubmit.call(context, "/exit");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/quit");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/q");

    expect(context.shutdown).toHaveBeenCalledTimes(3);
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).toContain("exit");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("quit");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("q");
  });

  it("routes /models arguments to /model without another palette row", async () => {
    const context = createContext();

    await interactiveModePrototype.routeEditorSubmit.call(context, "/models anthropic/sonnet");

    expect(context.handleModelCommand).toHaveBeenCalledWith("anthropic/sonnet");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("models");
  });

  it("routes hidden /clone through the canonical fork picker", async () => {
    const context = createContext();

    await interactiveModePrototype.routeEditorSubmit.call(context, "/clone");

    expect(context.showUserMessageSelector).toHaveBeenCalledOnce();
    expect(getSlashCommandAliasNames("fork")).toContain("clone");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("clone");
  });

  it("keeps local history separate from provider subscription usage", async () => {
    const context = createContext();

    await interactiveModePrototype.routeEditorSubmit.call(context, "/usage");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/usage provider");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/usage provider anthropic");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/usage anthropic");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/cost");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/cost anthropic");

    expect(context.handleLocalUsageCommand).toHaveBeenCalledOnce();
    expect(context.handleProviderUsageCommand).toHaveBeenNthCalledWith(1, "");
    expect(context.handleProviderUsageCommand).toHaveBeenNthCalledWith(2, "anthropic");
    expect(context.handleProviderUsageCommand).toHaveBeenNthCalledWith(3, "anthropic");
    expect(context.handleProviderUsageCommand).toHaveBeenNthCalledWith(4, "");
    expect(context.handleProviderUsageCommand).toHaveBeenNthCalledWith(5, "anthropic");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).toContain("usage");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("cost");
  });

  it("routes retired customization commands to Settings", async () => {
    const context = createContext();

    await interactiveModePrototype.routeEditorSubmit.call(context, "/config");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/profile");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/theme");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/presentation");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/provider");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/providers");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/setup");

    expect(context.showSettingsSelector).toHaveBeenCalledTimes(7);
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(1, undefined);
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(2, "profiles");
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(3, "appearance/theme");
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(4, "appearance/presentation");
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(5, "models");
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(6, "models");
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(7, "models");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("config");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("profile");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("theme");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("presentation");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("provider");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("providers");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("setup");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("permissions");
  });

  it("routes colon settings deep links without sending them as prompts", async () => {
    const context = createContext();

    await interactiveModePrototype.routeEditorSubmit.call(context, ":appearance/theme");
    await interactiveModePrototype.routeEditorSubmit.call(context, ":");

    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(1, "appearance/theme");
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(2, undefined);
    expect(context.pendingUserInputs).toEqual([]);
  });

  it("routes a direct profile selection through the core profile route", async () => {
    const context = createContext();

    await interactiveModePrototype.routeEditorSubmit.call(context, "/profile work");

    expect(context.handleProfileCommand).toHaveBeenCalledWith("work");
    expect(context.showSettingsSelector).not.toHaveBeenCalled();
  });

  it("routes a direct theme selection through the core theme route", async () => {
    const context = createContext();

    await interactiveModePrototype.routeEditorSubmit.call(context, "/theme maple");

    expect(context.handleThemeCommand).toHaveBeenCalledWith("maple");
    expect(context.showSettingsSelector).not.toHaveBeenCalled();
  });

  it("passes /doctor through to its registered SyPi command", async () => {
    const context = createContext(["doctor"]);

    await interactiveModePrototype.routeEditorSubmit.call(context, "/doctor");

    expect(context.pendingUserInputs).toEqual([{ text: "/doctor", images: [] }]);
    expect(context.showSettingsSelector).not.toHaveBeenCalled();
  });

  it("defers a direct theme selection to the extension that owns /theme", async () => {
    const context = createContext(["theme"]);

    await interactiveModePrototype.routeEditorSubmit.call(context, "/theme maple");

    expect(context.handleThemeCommand).not.toHaveBeenCalled();
    expect(context.pendingUserInputs).toEqual([{ text: "/theme maple", images: [] }]);
  });

  it("persists, reloads, and reapplies theme through the package profile route", async () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-profile-command-"));
    try {
      mkdirSync(join(agentDir, "profiles"));
      writeFileSync(join(agentDir, "profiles", "work.json"), "{}");
      const context: ProfileCommandContext = {
        runtimeHost: { services: { agentDir } },
        session: { reload: vi.fn<() => Promise<void>>(async () => {}) },
        themeController: { applyFromSettings: vi.fn<() => Promise<void>>(async () => {}) },
        showStatus: vi.fn<(message: string) => void>(),
        showError: vi.fn<(message: string) => void>(),
      };

      await interactiveModePrototype.handleProfileCommand.call(context, "work");

      expect(JSON.parse(readFileSync(join(agentDir, "state.json"), "utf8"))).toEqual({
        activeProfile: "work",
      });
      expect(context.session.reload).toHaveBeenCalledOnce();
      expect(context.themeController.applyFromSettings).toHaveBeenCalledOnce();
      expect(context.showStatus).toHaveBeenCalledWith("profile: work");
      expect(context.showError).not.toHaveBeenCalled();
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("persists a direct core theme selection", async () => {
    const context: ThemeCommandContext = {
      themeController: {
        setThemeName: vi.fn<(name: string, showError: boolean) => { success: boolean }>(() => ({
          success: true,
        })),
      },
      settingsManager: {
        setTheme: vi.fn<(name: string) => void>(),
        flush: vi.fn<() => Promise<void>>(async () => {}),
      },
      showStatus: vi.fn<(message: string) => void>(),
      showError: vi.fn<(message: string) => void>(),
    };

    await interactiveModePrototype.handleThemeCommand.call(context, "maple");

    expect(context.themeController.setThemeName).toHaveBeenCalledWith("maple", true);
    expect(context.settingsManager.setTheme).toHaveBeenCalledWith("maple");
    expect(context.settingsManager.flush).toHaveBeenCalledOnce();
    expect(context.showStatus).toHaveBeenCalledWith("theme: applied maple");
  });

  it("does not intercept removed /copy and /hotkeys commands", async () => {
    const context = createContext();

    await interactiveModePrototype.routeEditorSubmit.call(context, "/copy");
    await interactiveModePrototype.routeEditorSubmit.call(context, "/hotkeys");

    expect(context.pendingUserInputs).toEqual([
      { text: "/copy", images: [] },
      { text: "/hotkeys", images: [] },
    ]);
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("copy");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("hotkeys");
  });

  it("maps each built-in slash alias to its canonical name", () => {
    expect(getSlashCommandAliasNames("exit")).toEqual(["quit", "q"]);
    expect(getSlashCommandAliasNames("model")).toEqual(["models"]);
    expect(getSlashCommandAliasNames("fork")).toEqual(["clone"]);
    expect(getSlashCommandAliasNames("resume")).toEqual(["continue"]);
    expect(getSlashCommandAliasNames("name")).toEqual(["rename"]);
    expect(getSlashCommandAliasNames("settings")).toEqual([
      "config",
      "profile",
      "theme",
      "presentation",
      "provider",
      "providers",
      "setup",
    ]);
    expect(getSlashCommandAliasNames("review")).toEqual(["code-review"]);
    expect(getSlashCommandAliasNames("usage")).toEqual(["cost"]);
    expect(getSlashCommandAliasNames("session")).toEqual(["export", "import"]);
  });

  it("shows the canonical name in the slash palette while typing an alias", async () => {
    const provider = createInteractiveAutocompleteProvider(createAutocompleteProviderOptions());
    const suggestions = await provider.getSuggestions(["/quit"], 0, 5, {
      signal: new AbortController().signal,
      force: false,
    });

    const canonical = suggestions?.items.find((item) => item.value === "exit");
    expect(canonical).toBeDefined();
    expect(canonical?.label).toBe("exit");
    expect(canonical?.description).toContain("via /quit");
  });

  it("routes SyPi commands through slash and inherited commands through greater-than", async () => {
    const sypiSourceInfo = {
      path: "packages/extensions/core/sypi-doctor",
      source: "local",
      scope: "user",
      origin: "package",
    } satisfies SourceInfo;
    const inheritedSourceInfo = {
      path: "/tmp/.claude/commands/plannanator.md",
      source: "claude",
      scope: "project",
      origin: "top-level",
    } satisfies SourceInfo;
    const thirdPartySourceInfo = {
      path: "/tmp/node_modules/@acme/sypi-sync/index.js",
      source: "npm:@acme/sypi-sync@1.0.0",
      scope: "user",
      origin: "package",
    } satisfies SourceInfo;
    const provider = createInteractiveAutocompleteProvider(
      createAutocompleteProviderOptions({
        extensionCommands: [
          {
            name: "doctor",
            invocationName: "doctor",
            description: "Run health diagnostics",
            sourceInfo: sypiSourceInfo,
          },
          {
            name: "atlassian",
            invocationName: "atlassian",
            description: "Open Atlassian accounts",
            sourceInfo: sypiSourceInfo,
          },
          {
            name: "plannanator",
            invocationName: "plannanator",
            commandPalette: "inherited",
            description: "Inherited planning command",
            sourceInfo: inheritedSourceInfo,
          },
          {
            name: "third-party-sync",
            invocationName: "third-party-sync",
            description: "Third-party SyPi command",
            sourceInfo: thirdPartySourceInfo,
          },
          {
            name: "ext",
            invocationName: "ext",
            description: "Hidden compatibility command",
            hidden: true,
            sourceInfo: sypiSourceInfo,
          },
        ],
        promptTemplates: [
          {
            name: "markdown-review",
            description: "Native SyPi prompt template",
            sourceInfo: sypiSourceInfo,
          },
        ],
      }),
    );
    const suggestions = await provider.getSuggestions(["/"], 0, 1, {
      signal: new AbortController().signal,
      force: false,
    });

    const names = suggestions?.items.map((item) => item.value) ?? [];
    expect(names).toContain("doctor");
    expect(names).toContain("atlassian");
    expect(names).toContain("markdown-review");
    expect(names).toContain("third-party-sync");
    expect(names).not.toContain("plannanator");
    expect(names).not.toContain("ast-edit");
    expect(names).not.toContain("ext");

    const inheritedPalette = await provider.getSuggestions([">plan"], 0, 5, {
      signal: new AbortController().signal,
      force: false,
    });
    expect(inheritedPalette?.prefix).toBe(">plan");
    expect(provider.triggerCharacters).toContain(">");
    expect(inheritedPalette?.items.map((item) => item.value)).toEqual(["plannanator"]);
    const inheritedItem = inheritedPalette?.items[0];
    if (inheritedPalette === null || inheritedItem === undefined) {
      throw new Error("inherited palette suggestion missing");
    }
    expect(
      provider.applyCompletion([">plan"], 0, 5, inheritedItem, inheritedPalette.prefix).lines,
    ).toEqual(["/plannanator"]);
  });
});
