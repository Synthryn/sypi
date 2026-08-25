import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentMessage, type AgentTool, Agent } from "@synthryn/sypi-agent-core";

import {
  type FauxModelDefinition,
  type FauxProviderRegistration,
  type FauxResponseStep,
  type Model,
  registerFauxProvider,
  streamSimple,
} from "@synthryn/sypi-ai/compat";

import { AgentSession, type AgentSessionEvent } from "../../src/core/agent-session.ts";
import type { CheckpointLifecycleHost } from "../../src/core/checkpoint-lifecycle.ts";
import type { AskUserToolAdapter } from "../../src/core/tools/ask-user.ts";
import type { SubagentToolAdapter } from "../../src/core/tools/subagent.ts";
import { AuthStorage } from "../../src/core/auth-storage.ts";
import type { ExtensionRunner } from "../../src/core/extensions/index.ts";
import { convertToLlm } from "../../src/core/messages.ts";
import type { ProjectWriteConsentProvider } from "../../src/core/project-write-authority.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { type Settings, SettingsManager } from "../../src/core/settings-manager.ts";

import type { InlineExtension, ResourceLoader } from "../../src/index.ts";
import {
  credentiallessAuthContext,
  createInMemoryModelRegistry,
  createModelRegistry,
  getModelRuntime,
} from "../model-runtime-test-utils.ts";
import {
  type CreateTestExtensionsResultInput,
  createTestExtensionsResult,
  createTestResourceLoader,
} from "../utilities.ts";

type MessageTextPart = { type: "text"; text: string };

export function getMessageText(message: unknown): string {
  if (!message || typeof message !== "object" || !("content" in message)) {
    return "";
  }
  const content = (message as { content?: string | Array<{ type: string; text?: string }> })
    .content;
  if (content === undefined) {
    return "";
  }
  if (typeof content === "string") {
    return content;
  }
  return content
    .filter((part): part is MessageTextPart => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

export function getUserTexts(harness: Harness): string[] {
  return harness.session.messages
    .filter((message) => message.role === "user")
    .map((message) => getMessageText(message));
}

export function getAssistantTexts(harness: Harness): string[] {
  return harness.session.messages
    .filter((message) => message.role === "assistant")
    .map((message) => getMessageText(message));
}

export interface HarnessOptions {
  provider?: string;
  models?: FauxModelDefinition[];
  settings?: Partial<Settings>;
  systemPrompt?: string;
  tools?: AgentTool[];
  initialActiveToolNames?: string[];
  allowedToolNames?: string[];
  excludedToolNames?: string[];
  projectWriteAuthority?: ProjectWriteConsentProvider;
  resourceLoader?: ResourceLoader;
  extensionFactories?: Array<InlineExtension | CreateTestExtensionsResultInput>;
  withConfiguredAuth?: boolean;
  modelsJson?: Record<string, unknown>;
  checkpointHost?: CheckpointLifecycleHost;
  subagentToolAdapter?: SubagentToolAdapter;
  askUserToolAdapter?: AskUserToolAdapter;
}

export interface Harness {
  session: AgentSession;
  sessionManager: SessionManager;
  settingsManager: SettingsManager;
  authStorage: AuthStorage;
  faux: FauxProviderRegistration;
  models: [Model<string>, ...Model<string>[]];
  getModel(): Model<string>;
  getModel(modelId: string): Model<string> | undefined;
  setResponses: (responses: FauxResponseStep[]) => void;
  appendResponses: (responses: FauxResponseStep[]) => void;
  getPendingResponseCount: () => number;
  events: AgentSessionEvent[];
  eventsOfType<T extends AgentSessionEvent["type"]>(
    type: T,
  ): Extract<AgentSessionEvent, { type: T }>[];
  tempDir: string;
  cleanup: () => void;
}

function createTempDir(): string {
  const tempDir = join(tmpdir(), `sypi-suite-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tempDir, { recursive: true });
  return tempDir;
}

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const tempDir = createTempDir();
  const fauxProvider: FauxProviderRegistration = registerFauxProvider({
    ...(options.provider === undefined ? {} : { provider: options.provider }),
    models: options.models,
  });
  fauxProvider.setResponses([]);
  const model = fauxProvider.getModel();
  const toolMap = options.tools
    ? Object.fromEntries(options.tools.map((tool) => [tool.name, tool]))
    : undefined;
  const withConfiguredAuth = options.withConfiguredAuth ?? true;
  const extensionRunnerRef: { current?: ExtensionRunner } = {};

  const sessionManager = SessionManager.inMemory();
  const settingsManager = SettingsManager.inMemory(options.settings);

  const authStorage = AuthStorage.inMemory();
  if (withConfiguredAuth) {
    await authStorage.modify(model.provider, async () => ({ type: "api_key", key: "faux-key" }));
  }
  const modelsPath = options.modelsJson === undefined ? undefined : join(tempDir, "models.json");
  if (modelsPath) writeFileSync(modelsPath, JSON.stringify(options.modelsJson));
  const modelRegistry = modelsPath
    ? await createModelRegistry(authStorage, modelsPath, credentiallessAuthContext)
    : await createInMemoryModelRegistry(authStorage, credentiallessAuthContext);
  if (withConfiguredAuth) {
    modelRegistry.registerProvider(model.provider, {
      baseUrl: model.baseUrl,
      apiKey: "faux-key",
      api: fauxProvider.api,
      models: fauxProvider.models.map((registeredModel) => ({
        id: registeredModel.id,
        name: registeredModel.name,
        api: registeredModel.api,
        reasoning: registeredModel.reasoning,
        input: registeredModel.input,
        cost: registeredModel.cost,
        contextWindow: registeredModel.contextWindow,
        maxTokens: registeredModel.maxTokens,
        baseUrl: registeredModel.baseUrl,
      })),
    });
  }

  const agent = new Agent({
    getApiKey: () => (withConfiguredAuth ? "faux-key" : undefined),
    streamFn: streamSimple,
    initialState: {
      model,
      systemPrompt: options.systemPrompt ?? "You are a test assistant.",
      tools: [],
    },
    convertToLlm,
    onPayload: async (payload) => {
      const runner = extensionRunnerRef.current;
      if (!runner?.hasHandlers("before_provider_request")) {
        return payload;
      }
      return runner.emitBeforeProviderRequest(payload);
    },
    onResponse: async (response) => {
      const runner = extensionRunnerRef.current;
      if (!runner?.hasHandlers("after_provider_response")) {
        return;
      }
      await runner.emit({
        type: "after_provider_response",
        status: response.status,
        headers: response.headers,
      });
    },
    transformContext: async (messages: AgentMessage[]) => {
      const runner = extensionRunnerRef.current;
      if (!runner) return messages;
      return runner.emitContext(messages);
    },
  });
  const extensionsResult = options.extensionFactories
    ? await createTestExtensionsResult(options.extensionFactories, tempDir)
    : undefined;
  const resourceLoader =
    options.resourceLoader ??
    createTestResourceLoader(extensionsResult ? { extensionsResult } : undefined);

  const session = new AgentSession({
    agent,
    sessionManager,
    settingsManager,
    cwd: tempDir,
    modelRuntime: getModelRuntime(modelRegistry),
    resourceLoader,
    agentDir: tempDir,
    baseToolsOverride: toolMap,
    initialActiveToolNames: options.initialActiveToolNames,
    allowedToolNames: options.allowedToolNames,
    excludedToolNames: options.excludedToolNames,
    projectWriteAuthority: options.projectWriteAuthority,
    extensionRunnerRef,
    checkpointHost: options.checkpointHost,
    subagentToolAdapter: options.subagentToolAdapter,
    askUserToolAdapter: options.askUserToolAdapter,
  });

  const events: AgentSessionEvent[] = [];
  session.subscribe((event) => {
    events.push(event);
  });

  return {
    session,
    sessionManager,
    settingsManager,
    authStorage,
    faux: fauxProvider,
    models: fauxProvider.models,
    // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
    getModel: fauxProvider.getModel,
    setResponses: fauxProvider.setResponses,
    appendResponses: fauxProvider.appendResponses,
    getPendingResponseCount: fauxProvider.getPendingResponseCount,
    events,
    eventsOfType<T extends AgentSessionEvent["type"]>(type: T) {
      return events.filter(
        (event): event is Extract<AgentSessionEvent, { type: T }> => event.type === type,
      );
    },
    tempDir,
    cleanup() {
      session.dispose();
      fauxProvider.unregister();
      if (existsSync(tempDir)) {
        rmSync(tempDir, { recursive: true });
      }
    },
  };
}
