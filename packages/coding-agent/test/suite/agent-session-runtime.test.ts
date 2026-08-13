import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider } from "@synthryn/sypi-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CreateAgentSessionRuntimeFactory,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
} from "../../src/core/agent-session-runtime.ts";
import { AuthStorage } from "../../src/core/auth-storage.ts";
import { profilePermissionDirectory } from "../../src/core/permission-ruleset-store.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionFactory,
  SessionBeforeForkEvent,
  SessionBeforeSwitchEvent,
  SessionShutdownEvent,
  SessionStartEvent,
} from "../../src/index.ts";
import type { ProviderAuthHost } from "../../src/core/extensions/types.ts";

type RecordedSessionEvent =
  | SessionBeforeSwitchEvent
  | SessionBeforeForkEvent
  | SessionShutdownEvent
  | SessionStartEvent;

describe("AgentSessionRuntime characterization", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function createRuntimeForTest(
    extensionFactory: ExtensionFactory,
    options?: {
      cwd?: string;
      bootstrapModel?: boolean;
      bootstrapThinkingLevel?: boolean;
      providerAuth?: ProviderAuthHost;
    },
  ) {
    const tempDir =
      options?.cwd ??
      join(tmpdir(), `sypi-runtime-suite-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });

    const faux = registerFauxProvider({
      models: [
        { id: "faux-1", reasoning: true },
        { id: "faux-2", reasoning: false },
      ],
    });
    faux.setResponses([
      fauxAssistantMessage("one"),
      fauxAssistantMessage("two"),
      fauxAssistantMessage("three"),
    ]);

    const authStorage = AuthStorage.inMemory();
    await authStorage.modify(faux.getModel().provider, async () => ({
      type: "api_key",
      key: "faux-key",
    }));

    const runtimeOptions = {
      agentDir: tempDir,
      authStorage,
      model: options?.bootstrapModel === false ? undefined : faux.getModel(),
      thinkingLevel: options?.bootstrapThinkingLevel === false ? undefined : undefined,
      resourceLoaderOptions: {
        extensionFactories: [
          (api: ExtensionAPI) => {
            api.registerProvider(faux.getModel().provider, {
              baseUrl: faux.getModel().baseUrl,
              apiKey: "faux-key",
              api: faux.api,
              models: faux.models.map((registeredModel) => ({
                id: registeredModel.id,
                name: registeredModel.name,
                api: registeredModel.api,
                reasoning: registeredModel.reasoning,
                input: registeredModel.input,
                cost: registeredModel.cost,
                contextWindow: registeredModel.contextWindow,
                maxTokens: registeredModel.maxTokens,
              })),
            });
            void extensionFactory(api);
          },
        ],
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
      },
    };
    const createRuntime: CreateAgentSessionRuntimeFactory = async ({
      cwd,
      sessionManager,
      sessionStartEvent,
    }) => {
      const services = await createAgentSessionServices({
        ...runtimeOptions,
        cwd,
      });
      return {
        ...(await createAgentSessionFromServices({
          services,
          sessionManager,
          sessionStartEvent,
          model: runtimeOptions.model,
          thinkingLevel: runtimeOptions.thinkingLevel,
          providerAuth: options?.providerAuth,
        })),
        services,
        diagnostics: services.diagnostics,
      };
    };
    const runtime = await createAgentSessionRuntime(createRuntime, {
      cwd: tempDir,
      agentDir: tempDir,
      sessionManager: SessionManager.create(tempDir),
    });
    await runtime.session.bindExtensions({});

    cleanups.push(async () => {
      await runtime.dispose();
      faux.unregister();
      if (existsSync(tempDir)) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });

    return { runtime, faux, tempDir };
  }

  it("forwards provider authentication through the service factory", async () => {
    const observed = { calls: 0 };
    const providerAuth = async () => {
      observed.calls += 1;
      return { op: "catalog" as const, providers: [] };
    };
    const { runtime } = await createRuntimeForTest(
      (api: ExtensionAPI) => {
        api.registerCommand("host-auth", {
          handler: async (_args, context) => {
            await context.providerAuth({ op: "catalog" });
          },
        });
      },
      { providerAuth },
    );

    await runtime.session.prompt("/host-auth");
    expect(observed.calls).toBe(1);
  });

  it("provides the runtime-derived auth catalog when no custom host is supplied", async () => {
    let catalog: readonly { readonly provider: string; readonly risk: string }[] | undefined;
    const { runtime } = await createRuntimeForTest((api: ExtensionAPI) => {
      api.registerCommand("default-auth", {
        handler: async (_args, context) => {
          const result = await context.providerAuth({ op: "catalog" });
          if (result.op !== "catalog") throw new Error("provider auth catalog unavailable");
          catalog = result.providers;
        },
      });
    });

    await runtime.session.prompt("/default-auth");
    expect(catalog).toBeDefined();
    for (const entry of catalog ?? []) {
      expect(entry.provider).not.toBe("");
      expect(entry.risk).toContain("credential");
    }
  });

  it("persists message_end assistant replacements to the session manager", async () => {
    const { runtime } = await createRuntimeForTest((api: ExtensionAPI) => {
      api.on("message_end", (event) => {
        if (event.message.role !== "assistant") return;

        return {
          message: {
            ...event.message,
            usage: {
              ...event.message.usage,
              cost: {
                ...event.message.usage.cost,
                total: 0.123,
              },
            },
          },
        };
      });
    });

    await runtime.session.prompt("hello");

    const sessionAssistant = runtime.session.messages.find(
      (message) => message.role === "assistant",
    );
    expect(sessionAssistant?.role).toBe("assistant");
    if (sessionAssistant?.role !== "assistant") {
      throw new Error("missing assistant message");
    }
    expect(sessionAssistant.usage.cost.total).toBe(0.123);

    const persistedAssistant = runtime.session.sessionManager
      .getEntries()
      .filter((entry) => entry.type === "message")
      .map((entry) => entry.message)
      .find((message) => message.role === "assistant");
    expect(persistedAssistant?.role).toBe("assistant");
    if (persistedAssistant?.role !== "assistant") {
      throw new Error("missing persisted assistant message");
    }
    expect(persistedAssistant.usage.cost.total).toBe(0.123);
  });

  it("settles the active response before session replacement", async () => {
    let toolStarted!: () => void;
    const toolStartedPromise = new Promise<void>((resolve) => {
      toolStarted = resolve;
    });
    const { runtime, faux, tempDir } = await createRuntimeForTest((api: ExtensionAPI) => {
      api.registerTool({
        name: "block",
        label: "Block",
        description: "Blocks until aborted",
        parameters: Type.Object({}),
        execute: (_toolCallId, _params, signal) =>
          new Promise<AgentToolResult<unknown>>((resolve) => {
            toolStarted();
            signal?.addEventListener("abort", () =>
              resolve({ content: [{ type: "text", text: "tool aborted" }], details: {} }),
            );
          }),
      });
    });
    // The SDK session path enforces the approval authority (headless
    // sessions deny unapproved extension tool calls), so approve the block
    // tool through the default "trusted" ruleset to restore the blocking
    // scenario this regression exercises.
    const permissionsDir = profilePermissionDirectory({ agentDir: tempDir, profile: "trusted" });
    mkdirSync(permissionsDir, { recursive: true });
    writeFileSync(
      join(permissionsDir, "trusted.jsonl"),
      '{"action":"allow","tool":"block"}\n',
      "utf8",
    );

    await runtime.session.prompt("hello");
    const firstSessionFile = runtime.session.sessionFile;
    if (!firstSessionFile) {
      throw new Error("expected first session file");
    }
    await runtime.newSession();
    await runtime.session.bindExtensions({});

    faux.setResponses([fauxAssistantMessage(fauxToolCall("block", {}), { stopReason: "toolUse" })]);
    const outgoingSession = runtime.session;
    const promptPromise = outgoingSession.prompt("start blocking tool");
    await toolStartedPromise;

    const switchResult = await runtime.switchSession(firstSessionFile);
    await promptPromise;

    expect(switchResult.cancelled).toBe(false);
    expect(runtime.session.sessionFile).toBe(firstSessionFile);
    // The outgoing session settled before replacement: the interrupted tool
    // call has a persisted tool result instead of dangling forever.
    const outgoingSessionFile = outgoingSession.sessionFile;
    if (!outgoingSessionFile) {
      throw new Error("expected outgoing session file");
    }
    const outgoingEntries = SessionManager.open(outgoingSessionFile)
      .getEntries()
      .filter((entry) => entry.type === "message");
    expect(outgoingEntries.map((entry) => entry.message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "assistant",
    ]);
  });

  it("emits session_before_switch and session_start for new and resume flows", async () => {
    const events: RecordedSessionEvent[] = [];
    const { runtime } = await createRuntimeForTest((api: ExtensionAPI) => {
      api.on("session_before_switch", (event) => {
        events.push(event);
      });
      api.on("session_shutdown", (event) => {
        events.push(event);
      });
      api.on("session_start", (event) => {
        events.push(event);
      });
    });

    expect(events).toEqual([{ type: "session_start", reason: "startup" }]);
    events.length = 0;

    await runtime.session.prompt("hello");
    const originalSessionFile = runtime.session.sessionFile;
    if (!originalSessionFile) {
      throw new Error("expected original session file");
    }
    const originalSession = runtime.session;

    const newSessionResult = await runtime.newSession();
    expect(newSessionResult.cancelled).toBe(false);
    await runtime.session.bindExtensions({});
    expect(runtime.session).not.toBe(originalSession);
    expect(runtime.session.messages).toEqual([]);
    const secondSessionFile = runtime.session.sessionFile;
    expect(events).toEqual([
      { type: "session_before_switch", reason: "new", targetSessionFile: undefined },
      { type: "session_shutdown", reason: "new", targetSessionFile: secondSessionFile },
      { type: "session_start", reason: "new", previousSessionFile: originalSessionFile },
    ]);

    events.length = 0;

    const switchResult = await runtime.switchSession(originalSessionFile);
    expect(switchResult.cancelled).toBe(false);
    await runtime.session.bindExtensions({});
    expect(events).toEqual([
      { type: "session_before_switch", reason: "resume", targetSessionFile: originalSessionFile },
      { type: "session_shutdown", reason: "resume", targetSessionFile: originalSessionFile },
      { type: "session_start", reason: "resume", previousSessionFile: secondSessionFile },
    ]);
  });

  it("starts a fresh unchanged-read cache after a session replacement", async () => {
    const content = "alpha\nbeta\ngamma\n";
    const { runtime, faux, tempDir } = await createRuntimeForTest((api: ExtensionAPI) => {
      api.registerTool({
        name: "read",
        label: "Read",
        description: "Read one file",
        parameters: Type.Object({ path: Type.String() }),
        execute: async () => ({ content: [{ type: "text", text: content }], details: undefined }),
      });
    });
    const resultTexts = (): string[] =>
      runtime.session.messages
        .filter((message) => message.role === "toolResult")
        .map((message) =>
          message.content
            .filter((part): part is { type: "text"; text: string } => part.type === "text")
            .map((part) => part.text)
            .join("\n"),
        );

    // This harness points cwd and the agent dir at one directory, so every read
    // it makes is a read of sypi's own agent directory and keeps its approval
    // prompt. Take the remedy the rejection names, so the cache - not the
    // approval gate - is what this test measures.
    const permissionsDir = profilePermissionDirectory({ agentDir: tempDir, profile: "trusted" });
    mkdirSync(permissionsDir, { recursive: true });
    writeFileSync(
      join(permissionsDir, "trusted.jsonl"),
      '{"action":"allow","tool":"read"}\n',
      "utf8",
    );

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("read", { path: "notes.txt" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxToolCall("read", { path: "notes.txt" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("done"),
    ]);
    await runtime.session.prompt("read twice");
    expect(resultTexts()).toEqual([
      content,
      "(read: notes.txt unchanged since an earlier read this session - reuse that content, or read a line range for a fresh copy)",
    ]);

    await runtime.newSession();
    await runtime.session.bindExtensions({});
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("read", { path: "notes.txt" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("done"),
    ]);
    await runtime.session.prompt("read once");

    expect(resultTexts()).toEqual([content]);
  });

  it("honors session_before_switch cancellation for new and resume", async () => {
    const events: RecordedSessionEvent[] = [];
    let cancelReason: "new" | "resume" | undefined;
    const { runtime } = await createRuntimeForTest((api: ExtensionAPI) => {
      api.on("session_before_switch", (event) => {
        events.push(event);
        if (event.reason === cancelReason) {
          return { cancel: true };
        }
      });
      api.on("session_start", (event) => {
        events.push(event);
      });
    });

    await runtime.session.prompt("hello");
    const originalSessionFile = runtime.session.sessionFile;

    cancelReason = "new";
    const newResult = await runtime.newSession();
    expect(newResult.cancelled).toBe(true);
    expect(runtime.session.sessionFile).toBe(originalSessionFile);

    events.length = 0;
    const otherDir = join(
      tmpdir(),
      `sypi-runtime-other-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(otherDir, { recursive: true });
    const otherSession = SessionManager.create(otherDir);
    otherSession.appendMessage({
      role: "user",
      content: [{ type: "text", text: "other" }],
      timestamp: Date.now(),
    });
    const otherSessionFile = otherSession.getSessionFile();
    if (!otherSessionFile) {
      throw new Error("expected other session file");
    }
    cancelReason = "resume";
    const resumeResult = await runtime.switchSession(otherSessionFile);
    expect(resumeResult.cancelled).toBe(true);
    expect(runtime.session.sessionFile).toBe(originalSessionFile);
  });

  it("emits session_before_fork and session_start and honors cancellation", async () => {
    const events: RecordedSessionEvent[] = [];
    let cancelNextFork = false;
    const { runtime } = await createRuntimeForTest((api: ExtensionAPI) => {
      api.on("session_before_fork", (event) => {
        events.push(event);
        if (cancelNextFork) {
          cancelNextFork = false;
          return { cancel: true };
        }
      });
      api.on("session_shutdown", (event) => {
        events.push(event);
      });
      api.on("session_start", (event) => {
        events.push(event);
      });
    });

    events.length = 0;
    await runtime.session.prompt("hello");
    const userMessages = runtime.session.getUserMessagesForForking();
    const userMessage = userMessages[0];
    if (!userMessage) {
      throw new Error("expected a user message to fork from");
    }
    const previousSessionFile = runtime.session.sessionFile;

    const successResult = await runtime.fork(userMessage.entryId);
    expect(successResult.cancelled).toBe(false);
    expect(successResult.selectedText).toBe("hello");
    await runtime.session.bindExtensions({});
    expect(events).toEqual([
      { type: "session_before_fork", entryId: userMessage.entryId, position: "before" },
      { type: "session_shutdown", reason: "fork", targetSessionFile: runtime.session.sessionFile },
      { type: "session_start", reason: "fork", previousSessionFile },
    ]);
    const sessionFile = runtime.session.sessionFile;
    if (!sessionFile) {
      throw new Error("expected session file");
    }
    const sessionFileName = parse(sessionFile).name;
    expect(sessionFileName.endsWith(`_${runtime.session.sessionId}`)).toBe(true);

    events.length = 0;
    cancelNextFork = true;
    const cancelResult = await runtime.fork(userMessage.entryId);
    expect(cancelResult).toEqual({ cancelled: true });
    expect(events).toEqual([
      { type: "session_before_fork", entryId: userMessage.entryId, position: "before" },
    ]);

    events.length = 0;
    cancelNextFork = true;
    const cancelAtResult = await runtime.fork("missing-entry", { position: "at" });
    expect(cancelAtResult).toEqual({ cancelled: true });
    expect(events).toEqual([
      { type: "session_before_fork", entryId: "missing-entry", position: "at" },
    ]);
  });

  it("reports why an unflushed session cannot be forked", async () => {
    const { runtime } = await createRuntimeForTest(() => {});
    const sessionFile = runtime.session.sessionFile;
    const leafId = runtime.session.sessionManager.getLeafId();
    expect(sessionFile).toBeDefined();
    expect(leafId).toBeTruthy();
    if (!sessionFile || !leafId) {
      throw new Error("expected session file and leaf id");
    }
    expect(existsSync(sessionFile)).toBe(false);

    await expect(runtime.fork(leafId, { position: "at" })).rejects.toThrow(
      "This session has not been saved yet. Wait for the first assistant response before cloning or forking it.",
    );
  });

  it("duplicates the current active branch when forking at the current position", async () => {
    const { runtime } = await createRuntimeForTest(() => {});
    await runtime.session.prompt("hello");
    await runtime.session.prompt("again");

    const beforeMessages = runtime.session.messages.map((message) => ({
      role: message.role,
      text:
        message.role === "user"
          ? typeof message.content === "string"
            ? message.content
            : message.content
                .filter((part): part is { type: "text"; text: string } => part.type === "text")
                .map((part) => part.text)
                .join("")
          : undefined,
    }));
    const previousSessionFile = runtime.session.sessionFile;
    const leafId = runtime.session.sessionManager.getLeafId();
    expect(leafId).toBeTruthy();
    if (!leafId) {
      throw new Error("expected leaf id");
    }

    const result = await runtime.fork(leafId, { position: "at" });
    expect(result).toEqual({ cancelled: false, selectedText: undefined });
    expect(runtime.session.sessionFile).not.toBe(previousSessionFile);
    expect(
      runtime.session.messages.map((message) => ({
        role: message.role,
        text:
          message.role === "user"
            ? typeof message.content === "string"
              ? message.content
              : message.content
                  .filter((part): part is { type: "text"; text: string } => part.type === "text")
                  .map((part) => part.text)
                  .join("")
            : undefined,
      })),
    ).toEqual(beforeMessages);
  });

  it("duplicates the current active branch in-memory when forking at the current position", async () => {
    const tempDir = join(
      tmpdir(),
      `sypi-runtime-suite-in-memory-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tempDir, { recursive: true });

    const faux = registerFauxProvider({
      models: [
        { id: "faux-1", reasoning: true },
        { id: "faux-2", reasoning: false },
      ],
    });
    faux.setResponses([
      fauxAssistantMessage("one"),
      fauxAssistantMessage("two"),
      fauxAssistantMessage("three"),
    ]);

    const authStorage = AuthStorage.inMemory();
    await authStorage.modify(faux.getModel().provider, async () => ({
      type: "api_key",
      key: "faux-key",
    }));

    const runtimeOptions = {
      agentDir: tempDir,
      authStorage,
      model: faux.getModel(),
      resourceLoaderOptions: {
        extensionFactories: [
          (api: ExtensionAPI) => {
            api.registerProvider(faux.getModel().provider, {
              baseUrl: faux.getModel().baseUrl,
              apiKey: "faux-key",
              api: faux.api,
              models: faux.models.map((registeredModel) => ({
                id: registeredModel.id,
                name: registeredModel.name,
                api: registeredModel.api,
                reasoning: registeredModel.reasoning,
                input: registeredModel.input,
                cost: registeredModel.cost,
                contextWindow: registeredModel.contextWindow,
                maxTokens: registeredModel.maxTokens,
              })),
            });
          },
        ],
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
      },
    };
    const createRuntime: CreateAgentSessionRuntimeFactory = async ({
      cwd,
      sessionManager,
      sessionStartEvent,
    }) => {
      const services = await createAgentSessionServices({
        ...runtimeOptions,
        cwd,
      });
      return {
        ...(await createAgentSessionFromServices({
          services,
          sessionManager,
          sessionStartEvent,
          model: runtimeOptions.model,
        })),
        services,
        diagnostics: services.diagnostics,
      };
    };
    const runtime = await createAgentSessionRuntime(createRuntime, {
      cwd: tempDir,
      agentDir: tempDir,
      sessionManager: SessionManager.inMemory(tempDir),
    });
    await runtime.session.bindExtensions({});
    cleanups.push(async () => {
      await runtime.dispose();
      faux.unregister();
      if (existsSync(tempDir)) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });

    await runtime.session.prompt("hello");
    await runtime.session.prompt("again");

    const beforeMessages = runtime.session.messages.map((message) => ({
      role: message.role,
      text:
        message.role === "user"
          ? typeof message.content === "string"
            ? message.content
            : message.content
                .filter((part): part is { type: "text"; text: string } => part.type === "text")
                .map((part) => part.text)
                .join("")
          : undefined,
    }));
    const leafId = runtime.session.sessionManager.getLeafId();
    expect(leafId).toBeTruthy();
    expect(runtime.session.sessionFile).toBeUndefined();
    if (!leafId) {
      throw new Error("expected leaf id");
    }

    const result = await runtime.fork(leafId, { position: "at" });
    expect(result).toEqual({ cancelled: false, selectedText: undefined });
    expect(runtime.session.sessionFile).toBeUndefined();
    expect(
      runtime.session.messages.map((message) => ({
        role: message.role,
        text:
          message.role === "user"
            ? typeof message.content === "string"
              ? message.content
              : message.content
                  .filter((part): part is { type: "text"; text: string } => part.type === "text")
                  .map((part) => part.text)
                  .join("")
            : undefined,
      })),
    ).toEqual(beforeMessages);
  });

  it("throws when forking with an invalid entry id", async () => {
    const { runtime } = await createRuntimeForTest(() => {});
    await expect(runtime.fork("missing-entry")).rejects.toThrow("Invalid entry ID for forking");
  });

  it("updates the runtime session cwd on cross-cwd session replacement", async () => {
    const firstDir = join(
      tmpdir(),
      `sypi-runtime-cwd-a-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    const secondDir = join(
      tmpdir(),
      `sypi-runtime-cwd-b-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(firstDir, { recursive: true });
    mkdirSync(secondDir, { recursive: true });
    const { runtime, faux, tempDir } = await createRuntimeForTest(() => {}, { cwd: firstDir });
    const otherAuthStorage = AuthStorage.inMemory();
    await otherAuthStorage.modify(faux.getModel().provider, async () => ({
      type: "api_key",
      key: "faux-key",
    }));
    const otherRuntimeOptions = {
      agentDir: tempDir,
      authStorage: otherAuthStorage,
      resourceLoaderOptions: {
        extensionFactories: [
          (api: ExtensionAPI) => {
            api.registerProvider(faux.getModel().provider, {
              baseUrl: faux.getModel().baseUrl,
              apiKey: "faux-key",
              api: faux.api,
              models: faux.models.map((registeredModel) => ({
                id: registeredModel.id,
                name: registeredModel.name,
                api: registeredModel.api,
                reasoning: registeredModel.reasoning,
                input: registeredModel.input,
                cost: registeredModel.cost,
                contextWindow: registeredModel.contextWindow,
                maxTokens: registeredModel.maxTokens,
              })),
            });
          },
        ],
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
      },
    };
    const createOtherRuntime: CreateAgentSessionRuntimeFactory = async ({
      cwd,
      sessionManager,
      sessionStartEvent,
    }) => {
      const services = await createAgentSessionServices({
        ...otherRuntimeOptions,
        cwd,
      });
      return {
        ...(await createAgentSessionFromServices({
          services,
          sessionManager,
          sessionStartEvent,
        })),
        services,
        diagnostics: services.diagnostics,
      };
    };
    const otherRuntime = await createAgentSessionRuntime(createOtherRuntime, {
      cwd: secondDir,
      agentDir: tempDir,
      sessionManager: SessionManager.create(secondDir),
    });
    cleanups.push(async () => {
      await otherRuntime.dispose();
    });
    await otherRuntime.session.prompt("other");
    const otherSessionFile = otherRuntime.session.sessionFile;
    if (!otherSessionFile) {
      throw new Error("expected other session file");
    }

    await runtime.switchSession(otherSessionFile);

    expect(realpathSync(runtime.session.sessionManager.getCwd())).toBe(realpathSync(secondDir));
    expect(realpathSync(runtime.cwd)).toBe(realpathSync(secondDir));
  });

  it("restores model and thinking state from the destination session", async () => {
    const { runtime, faux, tempDir } = await createRuntimeForTest(() => {}, {
      bootstrapModel: false,
      bootstrapThinkingLevel: false,
    });
    const otherDir = join(tempDir, "other");
    mkdirSync(otherDir, { recursive: true });
    const otherAuthStorage = AuthStorage.inMemory();
    await otherAuthStorage.modify(faux.getModel().provider, async () => ({
      type: "api_key",
      key: "faux-key",
    }));
    const otherRuntimeOptions = {
      agentDir: tempDir,
      authStorage: otherAuthStorage,
      resourceLoaderOptions: {
        extensionFactories: [
          (api: ExtensionAPI) => {
            api.registerProvider(faux.getModel().provider, {
              baseUrl: faux.getModel().baseUrl,
              apiKey: "faux-key",
              api: faux.api,
              models: faux.models.map((registeredModel) => ({
                id: registeredModel.id,
                name: registeredModel.name,
                api: registeredModel.api,
                reasoning: registeredModel.reasoning,
                input: registeredModel.input,
                cost: registeredModel.cost,
                contextWindow: registeredModel.contextWindow,
                maxTokens: registeredModel.maxTokens,
              })),
            });
          },
        ],
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
      },
    };
    const createOtherRuntime: CreateAgentSessionRuntimeFactory = async ({
      cwd,
      sessionManager,
      sessionStartEvent,
    }) => {
      const services = await createAgentSessionServices({
        ...otherRuntimeOptions,
        cwd,
      });
      return {
        ...(await createAgentSessionFromServices({
          services,
          sessionManager,
          sessionStartEvent,
        })),
        services,
        diagnostics: services.diagnostics,
      };
    };
    const otherRuntime = await createAgentSessionRuntime(createOtherRuntime, {
      cwd: otherDir,
      agentDir: tempDir,
      sessionManager: SessionManager.create(otherDir),
    });
    cleanups.push(async () => {
      await otherRuntime.dispose();
    });
    const targetModel = faux.getModel("faux-2");
    if (!targetModel) {
      throw new Error("expected faux-2 model");
    }
    await otherRuntime.session.setModel(targetModel);
    otherRuntime.session.setThinkingLevel("off");
    await otherRuntime.session.prompt("hello");
    const targetSessionFile = otherRuntime.session.sessionFile;
    if (!targetSessionFile) {
      throw new Error("expected target session file");
    }

    await runtime.switchSession(targetSessionFile);

    expect(runtime.session.model?.id).toBe("faux-2");
    expect(runtime.session.thinkingLevel).toBe("off");
  });
});
