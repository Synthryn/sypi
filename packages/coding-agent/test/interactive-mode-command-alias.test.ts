import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS, getSlashCommandAliasNames } from "../src/core/slash-commands.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type CommandContext = {
  defaultEditor: { onSubmit?: (text: string) => void | Promise<void> };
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
  isExtensionCommand: (text: string) => boolean;
  handleModelCommand: (searchTerm?: string) => Promise<void>;
  handleProfileCommand: (name: string) => Promise<void>;
  handleThemeCommand: (name: string) => Promise<void>;
  handleUsageCommand: (providerRef: string) => Promise<void>;
  showSettingsSelector: (settingsDeepLink?: string) => void;
  showUserMessageSelector: () => void;
  shutdown: () => Promise<void>;
  onInputCallback?: (input: { text: string; images: unknown[] }) => void;
  pendingUserInputs: Array<{ text: string; images: unknown[] }>;
};

type InteractiveModePrototype = {
  setupEditorSubmitHandler(this: CommandContext): void;
  handleProfileCommand(this: ProfileCommandContext, name: string): Promise<void>;
  handleThemeCommand(this: ThemeCommandContext, name: string): Promise<void>;
  createBaseAutocompleteProvider(this: ProviderBuildContext): {
    getSuggestions(
      lines: readonly string[],
      cursorLine: number,
      cursorCol: number,
      options: { signal: AbortSignal; force?: boolean },
    ): Promise<{
      items: Array<{ value: string; label: string; description?: string }>;
      prefix: string;
    } | null>;
  };
};

type ProviderBuildContext = {
  skillCommands: Map<string, string>;
  session: {
    promptTemplates: unknown[];
    extensionRunner: { getRegisteredCommands: () => unknown[] };
    resourceLoader: { getSkills: () => { skills: unknown[] } };
  };
  settingsManager: { getEnableSkillCommands: () => boolean };
  sessionManager: { getCwd: () => string };
  fdPath: null;
  getAutocompleteSourceTag?: (sourceInfo?: unknown) => string | undefined;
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

function createContext(ownedCommands: readonly string[] = []): CommandContext {
  return {
    defaultEditor: {},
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
    isExtensionCommand: (text: string) => {
      const spaceIndex = text.indexOf(" ");
      const name = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
      return ownedCommands.includes(name);
    },
    handleModelCommand: vi.fn<(searchTerm?: string) => Promise<void>>(async () => {}),
    handleProfileCommand: vi.fn<(name: string) => Promise<void>>(async () => {}),
    handleThemeCommand: vi.fn<(name: string) => Promise<void>>(async () => {}),
    handleUsageCommand: vi.fn<(providerRef: string) => Promise<void>>(async () => {}),
    showSettingsSelector: vi.fn<(settingsDeepLink?: string) => void>(),
    showUserMessageSelector: vi.fn<() => void>(),
    shutdown: vi.fn<() => Promise<void>>(async () => {}),
    pendingUserInputs: [],
  };
}

describe("InteractiveMode canonical command aliases", () => {
  it("routes /exit and hidden /quit through one shutdown handler", async () => {
    const context = createContext();
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/exit");
    await context.defaultEditor.onSubmit?.("/quit");

    expect(context.shutdown).toHaveBeenCalledTimes(2);
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).toContain("exit");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("quit");
  });

  it("routes /models arguments to /model without another palette row", async () => {
    const context = createContext();
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/models anthropic/sonnet");

    expect(context.handleModelCommand).toHaveBeenCalledWith("anthropic/sonnet");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("models");
  });

  it("routes hidden /clone through the canonical fork picker", async () => {
    const context = createContext();
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/clone");

    expect(context.showUserMessageSelector).toHaveBeenCalledOnce();
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).toContain("fork");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("clone");
  });

  it("routes bare and provider usage through the package command handler", async () => {
    const context = createContext();
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/usage");
    await context.defaultEditor.onSubmit?.("/usage anthropic");

    expect(context.handleUsageCommand).toHaveBeenCalledWith("");
    expect(context.handleUsageCommand).toHaveBeenCalledWith("anthropic");
  });

  it("routes retired customization commands to Settings", async () => {
    const context = createContext();
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/config");
    await context.defaultEditor.onSubmit?.("/profile");
    await context.defaultEditor.onSubmit?.("/theme");
    await context.defaultEditor.onSubmit?.("/presentation");
    await context.defaultEditor.onSubmit?.("/provider");

    expect(context.showSettingsSelector).toHaveBeenCalledTimes(5);
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(1, undefined);
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(2, "profiles");
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(3, "appearance/theme");
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(4, "appearance/presentation");
    expect(context.showSettingsSelector).toHaveBeenNthCalledWith(5, "models");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("config");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("profile");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("theme");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("presentation");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("provider");
  });

  it("routes a direct profile selection through the core profile route", async () => {
    const context = createContext();
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/profile work");

    expect(context.handleProfileCommand).toHaveBeenCalledWith("work");
    expect(context.showSettingsSelector).not.toHaveBeenCalled();
  });

  it("routes a direct theme selection through the core theme route", async () => {
    const context = createContext();
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/theme maple");

    expect(context.handleThemeCommand).toHaveBeenCalledWith("maple");
    expect(context.showSettingsSelector).not.toHaveBeenCalled();
  });

  it("defers a direct theme selection to the extension that owns /theme", async () => {
    const context = createContext(["theme"]);
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/theme maple");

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
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/copy");
    await context.defaultEditor.onSubmit?.("/hotkeys");

    expect(context.pendingUserInputs).toEqual([
      { text: "/copy", images: [] },
      { text: "/hotkeys", images: [] },
    ]);
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("copy");
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("hotkeys");
  });

  it("maps each built-in slash alias to its canonical name", () => {
    expect(getSlashCommandAliasNames("exit")).toEqual(["quit"]);
    expect(getSlashCommandAliasNames("model")).toEqual(["models"]);
    expect(getSlashCommandAliasNames("fork")).toEqual(["clone"]);
    expect(getSlashCommandAliasNames("settings")).toEqual([
      "config",
      "profile",
      "theme",
      "presentation",
      "provider",
    ]);
    expect(getSlashCommandAliasNames("session")).toEqual([]);
  });

  it("shows the canonical name in the slash palette while typing an alias", async () => {
    const context: ProviderBuildContext = {
      skillCommands: new Map(),
      session: {
        promptTemplates: [],
        extensionRunner: { getRegisteredCommands: () => [] },
        resourceLoader: { getSkills: () => ({ skills: [] }) },
      },
      settingsManager: { getEnableSkillCommands: () => false },
      sessionManager: { getCwd: () => "/tmp" },
      fdPath: null,
    };

    const provider = interactiveModePrototype.createBaseAutocompleteProvider.call(context);
    const suggestions = await provider.getSuggestions(["/quit"], 0, 5, {
      signal: new AbortController().signal,
      force: false,
    });

    const canonical = suggestions?.items.find((item) => item.value === "exit");
    expect(canonical).toBeDefined();
    expect(canonical?.label).toBe("exit");
    expect(canonical?.description).toContain("via /quit");
  });

  it("does not give a hidden extension-registered alias its own palette row", async () => {
    const sourceInfo = {
      path: "packages/extensions/core/sypi-ext",
      source: "local",
      scope: "user",
      origin: "package",
    };
    const context: ProviderBuildContext = {
      skillCommands: new Map(),
      session: {
        promptTemplates: [],
        extensionRunner: {
          getRegisteredCommands: () => [
            {
              name: "extensions",
              invocationName: "extensions",
              description: "Install or remove optional extensions, by name or by source",
              sourceInfo,
            },
            {
              name: "ext",
              invocationName: "ext",
              description: "Install or remove optional extensions, by name or by source",
              hidden: true,
              sourceInfo,
            },
          ],
        },
        resourceLoader: { getSkills: () => ({ skills: [] }) },
      },
      settingsManager: { getEnableSkillCommands: () => false },
      sessionManager: { getCwd: () => "/tmp" },
      fdPath: null,
      getAutocompleteSourceTag: () => "u",
    };

    const provider = interactiveModePrototype.createBaseAutocompleteProvider.call(context);
    const suggestions = await provider.getSuggestions(["/"], 0, 1, {
      signal: new AbortController().signal,
      force: false,
    });

    const names = suggestions?.items.map((item) => item.value) ?? [];
    expect(names).toContain("extensions");
    expect(names).not.toContain("ext");
  });
});
