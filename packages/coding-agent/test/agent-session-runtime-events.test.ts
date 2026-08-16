import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, registerFauxProvider } from "@synthryn/sypi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CreateAgentSessionRuntimeFactory,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
} from "../src/core/agent-session-runtime.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import type { CheckpointLifecycleHost } from "../src/core/checkpoint-lifecycle.ts";
import type {
  ExtensionFactory,
  SessionBeforeForkEvent,
  SessionBeforeSwitchEvent,
  SessionShutdownEvent,
  SessionStartEvent,
} from "../src/index.ts";

type RecordedSessionEvent =
  | SessionBeforeSwitchEvent
  | SessionBeforeForkEvent
  | SessionShutdownEvent
  | SessionStartEvent;

describe("AgentSessionRuntime session lifecycle events", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function createRuntimeHost(
    extensionFactory: ExtensionFactory,
    checkpointHost?: CheckpointLifecycleHost,
  ) {
    const tempDir = join(
      tmpdir(),
      `sypi-runtime-events-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tempDir, { recursive: true });

    const faux = registerFauxProvider();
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
    const modelRuntime = await ModelRuntime.create({
      credentials: authStorage,
      modelsPath: join(tempDir, "models.json"),
    });
    const model = faux.getModel();
    modelRuntime.registerProvider(model.provider, {
      baseUrl: model.baseUrl,
      api: model.api,
      models: [
        {
          id: model.id,
          name: model.name,
          api: model.api,
          reasoning: model.reasoning,
          input: model.input,
          cost: model.cost,
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
          baseUrl: model.baseUrl,
        },
      ],
    });

    const runtimeOptions = {
      agentDir: tempDir,
      modelRuntime,
      model: faux.getModel(),
      checkpointHost,
      resourceLoaderOptions: {
        extensionFactories: [extensionFactory],
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
      },
    };
    const createRuntime: CreateAgentSessionRuntimeFactory = async ({
      cwd,
      sessionManager,
      runtimeGeneration,
      sessionStartEvent,
    }) => {
      const services = await createAgentSessionServices({
        ...runtimeOptions,
        cwd,
        ...(runtimeGeneration === undefined ? {} : { runtimeGeneration }),
      });
      return {
        ...(await createAgentSessionFromServices({
          services,
          sessionManager,
          sessionStartEvent,
          model: faux.getModel(),
          checkpointHost: runtimeOptions.checkpointHost,
        })),
        services,
        diagnostics: services.diagnostics,
      };
    };
    const runtimeHost = await createAgentSessionRuntime(createRuntime, {
      cwd: tempDir,
      agentDir: tempDir,
      sessionManager: SessionManager.create(tempDir),
    });
    await runtimeHost.session.bindExtensions({});

    cleanups.push(async () => {
      await runtimeHost.dispose();
      faux.unregister();
      if (existsSync(tempDir)) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });

    return { runtimeHost, faux };
  }

  it("emits session_before_switch and session_start for new and resume flows", async () => {
    const events: RecordedSessionEvent[] = [];
    const { runtimeHost } = await createRuntimeHost((api) => {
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

    await runtimeHost.session.prompt("hello");
    const originalSessionFile = runtimeHost.session.sessionFile;
    expect(originalSessionFile).toBeTruthy();
    runtimeHost.runtimeLog.record({ level: "info", source: "test", message: "first session" });

    const newSessionResult = await runtimeHost.newSession();
    expect(newSessionResult.cancelled).toBe(false);
    expect(runtimeHost.runtimeLog.snapshot()).toEqual([]);
    await runtimeHost.session.bindExtensions({});
    const secondSessionFile = runtimeHost.session.sessionFile;
    expect(events).toEqual([
      { type: "session_before_switch", reason: "new", targetSessionFile: undefined },
      { type: "session_shutdown", reason: "new", targetSessionFile: secondSessionFile },
      { type: "session_start", reason: "new", previousSessionFile: originalSessionFile },
    ]);

    events.length = 0;
    expect(secondSessionFile).toBeTruthy();
    runtimeHost.runtimeLog.record({ level: "warning", source: "test", message: "second session" });

    if (!originalSessionFile) {
      throw new Error("expected original session file");
    }
    const switchResult = await runtimeHost.switchSession(originalSessionFile);
    expect(switchResult.cancelled).toBe(false);
    expect(runtimeHost.runtimeLog.snapshot()).toEqual([]);
    await runtimeHost.session.bindExtensions({});
    expect(events).toEqual([
      { type: "session_before_switch", reason: "resume", targetSessionFile: originalSessionFile },
      { type: "session_shutdown", reason: "resume", targetSessionFile: originalSessionFile },
      { type: "session_start", reason: "resume", previousSessionFile: secondSessionFile },
    ]);
  });

  it("hot-switches the session namespace and increments profile runtime identity", async () => {
    const { runtimeHost } = await createRuntimeHost(() => {});
    mkdirSync(join(runtimeHost.services.agentDir, "profiles"), { recursive: true });
    writeFileSync(join(runtimeHost.services.agentDir, "profiles", "focused.json"), "{}\n");
    const initialGeneration = runtimeHost.profileContext.runtimeGeneration;

    await runtimeHost.session.prompt("/profile focused");

    expect(runtimeHost.profileContext.profileName).toBe("focused");
    expect(runtimeHost.profileContext.runtimeGeneration).toBeGreaterThan(initialGeneration);
    expect(runtimeHost.session.sessionManager.getSessionDir()).toContain(
      "/profiles/focused/sessions/",
    );
  });

  it("rebinds the active session and cwd-scoped runtime in place", async () => {
    const events: RecordedSessionEvent[] = [];
    const { runtimeHost } = await createRuntimeHost((api) => {
      api.on("session_shutdown", (event) => {
        events.push(event);
      });
      api.on("session_start", (event) => {
        events.push(event);
      });
    });
    const targetCwd = join(runtimeHost.services.agentDir, "next-project");
    mkdirSync(targetCwd);
    await runtimeHost.session.prompt("keep this history");
    const sessionManager = runtimeHost.session.sessionManager;
    const sessionFile = runtimeHost.session.sessionFile;
    const storedCwd = sessionManager.getHeader()?.cwd;
    const oldContext = runtimeHost.session.extensionRunner.createCommandContext();
    let reboundCwd: string | undefined;
    runtimeHost.setRebindSession(async (session) => {
      await session.bindExtensions({});
    });

    await runtimeHost.changeDirectory(targetCwd, {
      withSession: async (ctx) => {
        reboundCwd = ctx.cwd;
      },
    });

    expect(runtimeHost.cwd).toBe(targetCwd);
    expect(runtimeHost.session.sessionManager).toBe(sessionManager);
    expect(sessionManager.getCwd()).toBe(targetCwd);
    expect(sessionManager.getHeader()?.cwd).toBe(storedCwd);
    expect(runtimeHost.session.sessionFile).toBe(sessionFile);
    expect(runtimeHost.session.state.messages).toContainEqual(
      expect.objectContaining({
        role: "user",
        content: [{ type: "text", text: "keep this history" }],
      }),
    );
    expect(reboundCwd).toBe(targetCwd);
    expect(runtimeHost.session.systemPrompt).toContain(`Current working directory: ${targetCwd}`);
    expect(events.slice(-2)).toEqual([
      { type: "session_shutdown", reason: "reload" },
      { type: "session_start", reason: "reload" },
    ]);
    expect(() => oldContext.cwd).toThrow("ctx.changeDirectory()");
  });

  it("honors session_before_switch cancellation", async () => {
    const events: RecordedSessionEvent[] = [];
    const { runtimeHost } = await createRuntimeHost((api) => {
      api.on("session_before_switch", (event) => {
        events.push(event);
        return { cancel: true };
      });
      api.on("session_start", (event) => {
        events.push(event);
      });
    });

    expect(events).toEqual([{ type: "session_start", reason: "startup" }]);
    events.length = 0;

    await runtimeHost.session.prompt("hello");
    const originalSessionFile = runtimeHost.session.sessionFile;

    const result = await runtimeHost.newSession();
    expect(result.cancelled).toBe(true);
    expect(runtimeHost.session.sessionFile).toBe(originalSessionFile);
    expect(events).toEqual([
      { type: "session_before_switch", reason: "new", targetSessionFile: undefined },
    ]);
  });

  it("emits one shutdown when disposal is requested more than once", async () => {
    const events: RecordedSessionEvent[] = [];
    const { runtimeHost } = await createRuntimeHost((api) => {
      api.on("session_shutdown", (event) => {
        events.push(event);
      });
    });

    await Promise.all([runtimeHost.dispose(), runtimeHost.dispose()]);

    expect(events).toEqual([{ type: "session_shutdown", reason: "quit" }]);
  });

  it("runs beforeSessionInvalidate after session_shutdown and before rebindSession", async () => {
    const phases: string[] = [];
    const { runtimeHost } = await createRuntimeHost((api) => {
      api.on("session_shutdown", () => {
        phases.push("session_shutdown");
      });
    });
    const oldSession = runtimeHost.session;
    runtimeHost.setBeforeSessionInvalidate(() => {
      phases.push("beforeSessionInvalidate");
      expect(oldSession.extensionRunner.createContext().cwd).toBe(
        oldSession.sessionManager.getCwd(),
      );
    });
    runtimeHost.setRebindSession(async () => {
      phases.push("rebindSession");
    });

    await runtimeHost.newSession();

    expect(phases).toEqual(["session_shutdown", "beforeSessionInvalidate", "rebindSession"]);
    expect(() => oldSession.extensionRunner.createContext().cwd).toThrow(
      "This extension ctx is stale after session replacement or reload. Do not use a captured extension API or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), ctx.changeDirectory(), or ctx.reload(). For newSession, fork, switchSession, and changeDirectory, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().",
    );
    runtimeHost.setBeforeSessionInvalidate(undefined);
    runtimeHost.setRebindSession(undefined);
  });

  it("emits session_before_fork and session_start and honors cancellation", async () => {
    const events: RecordedSessionEvent[] = [];
    const checkpoints: string[] = [];
    let cancelNextFork = false;
    const { runtimeHost } = await createRuntimeHost(
      (api) => {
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
      },
      {
        run: async () => ({ code: 0, stdout: "", stderr: "" }),
        config: () => ({ listLimit: 20, execOutputClamp: 500 }),
        createStore: () => ({
          snapshot: async (trigger) => {
            checkpoints.push(trigger);
            return { kind: "unchanged" };
          },
          head: async () => "head",
          label: async () => undefined,
          list: async () => [],
          resolveRef: async () => undefined,
          restoreFiles: async () => 0,
          restoreFile: async () => ({ kind: "missing" }),
        }),
      },
    );

    expect(events).toEqual([{ type: "session_start", reason: "startup" }]);
    events.length = 0;

    await runtimeHost.session.prompt("hello");
    const userMessage = runtimeHost.session.getUserMessagesForForking()[0];
    const previousSessionFile = runtimeHost.session.sessionFile;

    const successResult = await runtimeHost.fork(userMessage.entryId);
    expect(successResult.cancelled).toBe(false);
    expect(checkpoints).toEqual(["turn start", "fork"]);
    expect(successResult.selectedText).toBe("hello");
    await runtimeHost.session.bindExtensions({});
    expect(events).toEqual([
      { type: "session_before_fork", entryId: userMessage.entryId, position: "before" },
      {
        type: "session_shutdown",
        reason: "fork",
        targetSessionFile: runtimeHost.session.sessionFile,
      },
      { type: "session_start", reason: "fork", previousSessionFile },
    ]);

    events.length = 0;
    cancelNextFork = true;
    const cancelResult = await runtimeHost.fork(userMessage.entryId);
    expect(cancelResult).toEqual({ cancelled: true });
    expect(checkpoints).toEqual(["turn start", "fork"]);
    expect(events).toEqual([
      { type: "session_before_fork", entryId: userMessage.entryId, position: "before" },
    ]);

    events.length = 0;
    cancelNextFork = true;
    const cancelAtResult = await runtimeHost.fork("missing-entry", { position: "at" });
    expect(cancelAtResult).toEqual({ cancelled: true });
    expect(events).toEqual([
      { type: "session_before_fork", entryId: "missing-entry", position: "at" },
    ]);
  });
});
