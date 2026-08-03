import { createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
/**
 * Shared test utilities for coding-agent tests.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Agent } from "@synthryn/sypi-agent-core";
import type { OAuthCredentials } from "@synthryn/sypi-ai";
import { getModel, streamSimple } from "@synthryn/sypi-ai/compat";
import { builtinProviders } from "@synthryn/sypi-ai/providers/all";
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

/**
 * API key for authenticated tests. Tests using this should be wrapped in
 * describe.skipIf(!API_KEY)
 */
export const API_KEY = process.env.ANTHROPIC_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY;

// ============================================================================
// OAuth API key resolution from a configured agent home
// ============================================================================

/**
 * Honours the product's agent-home override, and otherwise names a per-process
 * path under the system temp directory — never the user's home. An expired
 * token is refreshed and written back to whatever this resolves to, so pointing
 * a run at real credentials has to be a deliberate act. The fallback is not
 * created here: a missing file reads as no credentials.
 */
function agentDir(): string {
  const override = process.env.SYPI_CODING_AGENT_DIR;
  if (override !== undefined && override !== "") return override;
  return join(tmpdir(), `sypi-live-auth-${process.pid}`);
}

function authPath(): string {
  return join(agentDir(), "auth.json");
}

type ApiKeyCredential = {
  type: "api_key";
  key: string;
};

type OAuthCredentialEntry = {
  type: "oauth";
} & OAuthCredentials;

type AuthCredential = ApiKeyCredential | OAuthCredentialEntry;

type AuthStorageData = Record<string, AuthCredential>;

function loadAuthStorage(): AuthStorageData {
  const path = authPath();
  if (!existsSync(path)) {
    return {};
  }
  try {
    const content = readFileSync(path, "utf-8");
    return JSON.parse(content);
  } catch {
    return {};
  }
}

function saveAuthStorage(storage: AuthStorageData): void {
  const path = authPath();
  const configDir = dirname(path);
  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
  }
  writeFileSync(path, JSON.stringify(storage, null, 2), "utf-8");
  chmodSync(path, 0o600);
}

/**
 * Resolve API key for a provider from the configured agent home.
 *
 * For API key credentials, returns the key directly.
 * For OAuth credentials, returns the access token (refreshing if expired and saving back).
 *
 */
export async function resolveApiKey(provider: string): Promise<string | undefined> {
  const storage = loadAuthStorage();
  const entry = storage[provider];

  if (!entry) return undefined;

  if (entry.type === "api_key") {
    return entry.key;
  }

  if (entry.type === "oauth") {
    const oauth = builtinProviders().find((candidate) => candidate.id === provider)?.auth.oauth;
    if (!oauth) return undefined;
    let credential = entry;
    if (Date.now() >= credential.expires) {
      credential = await oauth.refresh(credential);
      storage[provider] = credential;
      saveAuthStorage(storage);
    }
    return (await oauth.toAuth(credential)).apiKey;
  }

  return undefined;
}

/**
 * Check if a provider has credentials in the configured agent home
 */
export function hasAuthForProvider(provider: string): boolean {
  const storage = loadAuthStorage();
  return provider in storage;
}

/** Agent config directory these helpers read, real only when one is configured. */
export const PI_AGENT_DIR = agentDir();

/**
 * Get an AuthStorage instance backed by the configured agent home.
 * Use this for tests that need real OAuth credentials.
 */
export function getRealAuthStorage(): AuthStorage {
  return AuthStorage.create(authPath());
}

/**
 * Create a minimal user message for testing.
 */
export function userMsg(text: string) {
  return { role: "user" as const, content: text, timestamp: Date.now() };
}

/**
 * Create a minimal assistant message for testing.
 */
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

/**
 * Options for creating a test session.
 */
export interface TestSessionOptions {
  /** Use in-memory session (no file persistence) */
  inMemory?: boolean;
  /** Custom system prompt */
  systemPrompt?: string;
  /** Custom settings overrides */
  settingsOverrides?: Record<string, unknown>;
}

/**
 * Resources returned by createTestSession that need cleanup.
 */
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
  const tempDir = join(tmpdir(), `pi-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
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

/**
 * Build a session tree for testing using SessionManager.
 * Returns the IDs of all created entries.
 *
 * Example tree structure:
 * ```
 * u1 -> a1 -> u2 -> a2
 *          -> u3 -> a3  (branch from a1)
 * u4 -> a4              (another root)
 * ```
 */
export function buildTestTree(
  session: SessionManager,
  structure: {
    messages: Array<{ role: "user" | "assistant"; text: string; branchFrom?: string }>;
  },
): Map<string, string> {
  const ids = new Map<string, string>();

  for (const msg of structure.messages) {
    if (msg.branchFrom) {
      const branchFromId = ids.get(msg.branchFrom);
      if (!branchFromId) {
        throw new Error(`Cannot branch from unknown entry: ${msg.branchFrom}`);
      }
      session.branch(branchFromId);
    }

    const id =
      msg.role === "user"
        ? session.appendMessage(userMsg(msg.text))
        : session.appendMessage(assistantMsg(msg.text));

    ids.set(msg.text, id);
  }

  return ids;
}
