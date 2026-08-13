import { describe, expect, it, vi } from "vitest";
import {
  routeInteractiveSubmit,
  type InteractiveSubmitPrompt,
} from "../src/modes/interactive/interactive-submit-router.ts";

type SubmitHost = Parameters<typeof routeInteractiveSubmit>[0];

function createHost(): {
  host: SubmitHost;
  state: { editorText: string; queued: InteractiveSubmitPrompt | undefined };
} {
  const state = { editorText: "", queued: undefined as InteractiveSubmitPrompt | undefined };
  const host: SubmitHost = {
    editor: {
      setText: (text) => {
        state.editorText = text;
      },
    },
    commandHandlers: {} as SubmitHost["commandHandlers"],
    isBashRunning: () => false,
    isCompacting: () => false,
    isExtensionCommand: () => false,
    isStreaming: () => false,
    pinFileMentions: async (text) => ({ text, images: [] }),
    queueCompactionMessage: () => {},
    queueInput: (prompt) => {
      state.queued = prompt;
    },
    requestRender: () => {},
    sendPrompt: async () => {},
    setBashMode: () => {},
    showOAuthSelector: () => {},
    flushPendingBashComponents: () => {},
    handleLoginCommand: async () => {},
    handleModelCommand: async () => {},
    handleProfileCommand: async () => {},
    handleReloadCommand: async () => {},
    handleThemeCommand: async () => {},
    handleLocalUsageCommand: async () => {},
    handleProviderUsageCommand: async () => {},
    hasExtensionCommand: () => false,
    recordBuiltinCommand: () => {},
    showPresentationProfileSelector: () => {},
    showSessionSelector: () => {},
    showSettingsSelector: () => {},
    showStatus: () => {},
    showTrustSelector: () => {},
    showUserMessageSelector: () => {},
    showTreeSelector: () => {},
    showWarning: () => {},
    shutdown: async () => {},
    updateEditorBorderColor: () => {},
    updatePendingMessagesDisplay: () => {},
  };
  return { host, state };
}

describe("routeInteractiveSubmit prompt-cache confirmation", () => {
  it("restores the prompt when an idle-cache warning is declined", async () => {
    const { host, state } = createHost();
    const confirm = vi.fn<() => Promise<boolean>>(async () => false);
    host.confirmPromptCacheIdle = confirm;

    await routeInteractiveSubmit(host, "keep this prompt");

    expect(confirm).toHaveBeenCalledOnce();
    expect(state.editorText).toBe("keep this prompt");
    expect(state.queued).toBeUndefined();
  });

  it("queues the prompt after an idle-cache warning is accepted", async () => {
    const { host, state } = createHost();
    const confirm = vi.fn<() => Promise<boolean>>(async () => true);
    host.confirmPromptCacheIdle = confirm;

    await routeInteractiveSubmit(host, "send this prompt");

    expect(confirm).toHaveBeenCalledOnce();
    expect(state.queued?.text).toBe("send this prompt");
  });
});

describe("routeInteractiveSubmit history compatibility routes", () => {
  it("routes /tree through the combined history command when available", async () => {
    const { host, state } = createHost();
    const prompts: string[] = [];
    host.hasExtensionCommand = (name) => name === "history";
    host.sendPrompt = async (text) => {
      prompts.push(text);
    };

    await routeInteractiveSubmit(host, "/tree");

    expect(prompts).toEqual(["/history tree"]);
    expect(state.editorText).toBe("");
  });

  it("routes /fork through the combined history command when available", async () => {
    const { host } = createHost();
    const prompts: string[] = [];
    host.hasExtensionCommand = (name) => name === "history";
    host.sendPrompt = async (text) => {
      prompts.push(text);
    };

    await routeInteractiveSubmit(host, "/fork");

    expect(prompts).toEqual(["/history fork"]);
  });
});

describe("routeInteractiveSubmit session routes", () => {
  it.each(["/session", "/export", "/import"])(
    "routes %s through the same session board",
    async (input) => {
      const { host, state } = createHost();
      const handleSessionCommand = vi.fn<() => Promise<void>>(async () => {});
      host.commandHandlers = { ...host.commandHandlers, handleSessionCommand };

      await routeInteractiveSubmit(host, input);

      expect(handleSessionCommand).toHaveBeenCalledOnce();
      expect(state.editorText).toBe("");
    },
  );

  it.each([
    "/session export archive.html",
    "/session\tinfo",
    "/export archive.html",
    "/session import backup.jsonl",
    "/import backup.jsonl",
  ])("rejects arguments after %s", async (input) => {
    const { host, state } = createHost();
    const handleSessionCommand = vi.fn<() => Promise<void>>(async () => {});
    const showWarning = vi.fn<(message: string) => void>();
    host.commandHandlers = { ...host.commandHandlers, handleSessionCommand };
    host.showWarning = showWarning;

    await routeInteractiveSubmit(host, input);

    expect(handleSessionCommand).not.toHaveBeenCalled();
    expect(showWarning).toHaveBeenCalledWith("session: choose import or export inside /session");
    expect(state.editorText).toBe("");
  });
});

describe("routeInteractiveSubmit shell routes", () => {
  it.each([
    ["!printf hi", "printf hi", false],
    ["!!git status", "git status", true],
  ] as const)("dispatches %s to bash", async (input, command, excluded) => {
    const { host } = createHost();
    const handleBashCommand = vi.fn<(command: string, excluded: boolean) => Promise<void>>(
      async () => {},
    );
    const setBashMode = vi.fn<(enabled: boolean) => void>();
    host.commandHandlers = { ...host.commandHandlers, handleBashCommand };
    host.setBashMode = setBashMode;

    await routeInteractiveSubmit(host, input);

    expect(handleBashCommand).toHaveBeenCalledWith(command, excluded);
    expect(setBashMode).toHaveBeenCalledWith(false);
  });
});
