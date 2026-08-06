import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@synthryn/sypi-agent-core";
import { getModel, streamSimple } from "@synthryn/sypi-ai/compat";
import { AgentSession } from "../src/core/agent-session.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { createEventBus } from "../src/core/event-bus.ts";
import type {
  Extension,
  ExtensionFactory,
  InlineExtension,
  LoadExtensionsResult,
} from "../src/core/extensions/index.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../src/core/extensions/loader.ts";
import type { ResourceLoader } from "../src/core/resource-loader.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createCodingTools } from "../src/index.ts";
import { createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";

/**
 * API key for authenticated tests. Tests using this should be wrapped in
 * describe.skipIf(!API_KEY)
 */
export const API_KEY = process.env.ANTHROPIC_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY;

export function userMsg(text: string) {
  return { role: "user" as const, content: text, timestamp: Date.now() };
}

export function assistantMsg(text: string) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: "anthropic-messages" as const,
    provider: "anthropic",
    model: "test",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop" as const,
    timestamp: Date.now(),
  };
}

export interface TestSessionOptions {
  /** Use in-memory session (no file persistence) */
  inMemory?: boolean;
  /** Custom system prompt */
  systemPrompt?: string;
  /** Custom settings overrides */
  settingsOverrides?: Record<string, unknown>;
}

export interface TestSessionContext {
  session: AgentSession;
  sessionManager: SessionManager;
  tempDir: string;
  cleanup: () => void;
}

export interface CreateTestExtensionsResultInput {
  factory: ExtensionFactory;
  path?: string;
}

type TestExtensionInput = InlineExtension | CreateTestExtensionsResultInput;

export async function createTestExtensionsResult(
  inputs: TestExtensionInput[],
  cwd = process.cwd(),
): Promise<LoadExtensionsResult> {
  const runtime = createExtensionRuntime();
  const eventBus = createEventBus();
  const extensions: Extension[] = [];

  for (const [index, input] of inputs.entries()) {
    const isObject = typeof input !== "function";
    const hasName = isObject && "name" in input;
    const hasPath =
      isObject && "path" in input && typeof input.path === "string" && input.path !== "";
    const factory = isObject ? input.factory : input;
    const extensionPath = hasName
      ? `<inline:${input.name}>`
      : hasPath
        ? input.path
        : `<inline:${index + 1}>`;

    extensions.push(await loadExtensionFromFactory(factory, cwd, eventBus, runtime, extensionPath));
  }

  return {
    extensions,
    errors: [],
    runtime,
  };
}

export interface CreateTestResourceLoaderOptions {
  extensionsResult?: LoadExtensionsResult;
}

export function createTestResourceLoader(
  options: CreateTestResourceLoaderOptions = {},
): ResourceLoader {
  const extensionsResult = options.extensionsResult ?? {
    extensions: [],
    errors: [],
    runtime: createExtensionRuntime(),
  };

  return {
    getExtensions: () => extensionsResult,
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => undefined,
    getAppendSystemPrompt: () => [],
    extendResources: () => {},
    materializeOptionalPackage: async () => {},
    reload: async () => {},
  };
}

/**
 * Create an AgentSession for testing with proper setup and cleanup.
 * Use this for e2e tests that need real LLM calls.
 */
export async function createTestSession(
  options: TestSessionOptions = {},
): Promise<TestSessionContext> {
  const tempDir = join(tmpdir(), `sypi-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tempDir, { recursive: true });

  const model = getModel("anthropic", "claude-sonnet-4-5");
  if (model === undefined) throw new Error("test model claude-sonnet-4-5 not registered");
  const agent = new Agent({
    getApiKey: () => API_KEY,
    initialState: {
      model,
      systemPrompt: options.systemPrompt ?? "You are a helpful assistant. Be extremely concise.",
      tools: createCodingTools(process.cwd()),
    },
    streamFn: streamSimple,
  });

  const sessionManager = options.inMemory
    ? SessionManager.inMemory()
    : SessionManager.create(tempDir);
  const settingsManager = SettingsManager.create(tempDir, tempDir);

  if (options.settingsOverrides) {
    settingsManager.applyOverrides(options.settingsOverrides);
  }

  const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
  const modelRegistry = await createModelRegistry(authStorage, tempDir);

  const session = new AgentSession({
    agent,
    sessionManager,
    settingsManager,
    cwd: tempDir,
    modelRuntime: getModelRuntime(modelRegistry),
    resourceLoader: createTestResourceLoader(),
  });

  // Must subscribe to enable session persistence
  session.subscribe(() => {});

  const cleanup = () => {
    session.dispose();
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true });
    }
  };

  return { session, sessionManager, tempDir, cleanup };
}
