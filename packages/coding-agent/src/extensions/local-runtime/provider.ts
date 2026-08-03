import type {
  ApiKeyCredential,
  AuthContext,
  AuthResult,
  Model,
  OpenAICompletionsCompat,
  Provider,
  ProviderStreamOptions,
  RefreshModelsContext,
} from "@synthryn/sypi-ai";
import { stream, streamSimple } from "@synthryn/sypi-ai/compat";

const LOCAL_RUNTIME_OPENAI_COMPAT = {
  supportsStore: false,
  supportsDeveloperRole: false,
  supportsReasoningEffort: false,
  supportsUsageInStreaming: false,
  supportsStrictMode: false,
  maxTokensField: "max_tokens",
} as const satisfies OpenAICompletionsCompat;

interface LocalRuntimeProviderDeclaration {
  readonly id: string;
  readonly name: string;
  readonly defaultServerUrl: string;
  readonly envName: string;
  readonly compat: OpenAICompletionsCompat;
}

export const LOCAL_RUNTIME_PROVIDERS = [
  {
    id: "ollama",
    name: "Ollama",
    defaultServerUrl: "http://127.0.0.1:11434",
    envName: "OLLAMA_BASE_URL",
    compat: LOCAL_RUNTIME_OPENAI_COMPAT,
  },
  {
    id: "lm-studio",
    name: "LM Studio",
    defaultServerUrl: "http://127.0.0.1:1234",
    envName: "LM_STUDIO_BASE_URL",
    compat: LOCAL_RUNTIME_OPENAI_COMPAT,
  },
  {
    id: "vllm",
    name: "vLLM",
    defaultServerUrl: "http://127.0.0.1:8000",
    envName: "VLLM_BASE_URL",
    compat: LOCAL_RUNTIME_OPENAI_COMPAT,
  },
] as const satisfies readonly LocalRuntimeProviderDeclaration[];

type LocalRuntimeProvider = (typeof LOCAL_RUNTIME_PROVIDERS)[number];

function normalizeServerUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Server URL must use http or https");
  }
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/u, "").replace(/\/v1$/u, "") || "/";
  return url.toString().replace(/\/$/u, "");
}

function inferenceUrl(serverUrl: string): string {
  return `${normalizeServerUrl(serverUrl)}/v1`;
}

function credentialServerUrl(
  descriptor: LocalRuntimeProvider,
  credential: ApiKeyCredential | undefined,
): string | undefined {
  const value = credential?.env?.[descriptor.envName];
  return typeof value === "string" && value.trim() ? normalizeServerUrl(value) : undefined;
}

async function resolveServerUrl(
  descriptor: LocalRuntimeProvider,
  ctx: AuthContext,
  credential: ApiKeyCredential | undefined,
): Promise<string | undefined> {
  const configured =
    credentialServerUrl(descriptor, credential) ?? (await ctx.env(descriptor.envName))?.trim();
  return configured ? normalizeServerUrl(configured) : undefined;
}

function unavailableMessage(descriptor: LocalRuntimeProvider, serverUrl: string): string {
  return `${descriptor.name} unavailable at ${serverUrl}; start it, then retry /login ${descriptor.id}`;
}

function localModel(
  id: string,
  descriptor: LocalRuntimeProvider,
  serverUrl: string,
): Model<"openai-completions"> {
  return {
    id,
    name: id,
    api: "openai-completions",
    provider: descriptor.id,
    baseUrl: inferenceUrl(serverUrl),
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 16384,
    compat: descriptor.compat,
  };
}

async function listModels(
  descriptor: LocalRuntimeProvider,
  serverUrl: string,
  apiKey: string | undefined,
  signal?: AbortSignal,
): Promise<string[]> {
  const headers = new Headers();
  if (apiKey) headers.set("Authorization", `Bearer ${apiKey}`);
  let response: Response;
  try {
    response = await fetch(`${inferenceUrl(serverUrl)}/models`, { headers, signal });
  } catch {
    throw new Error(unavailableMessage(descriptor, serverUrl));
  }
  if (!response.ok) throw new Error(unavailableMessage(descriptor, serverUrl));
  const payload: unknown = await response.json().catch(() => undefined);
  if (
    typeof payload !== "object" ||
    payload === null ||
    !Array.isArray((payload as { data?: unknown }).data)
  ) {
    throw new Error(`${descriptor.name} returned an invalid model catalog`);
  }
  const data = (payload as { data: unknown[] }).data;
  if (
    !data.every(
      (entry): entry is { id: string } =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as { id?: unknown }).id === "string",
    )
  ) {
    throw new Error(`${descriptor.name} returned an invalid model catalog`);
  }
  return data.map((entry) => entry.id);
}

export function createLocalRuntimeProvider(
  descriptor: LocalRuntimeProvider,
): Provider<"openai-completions"> {
  let models: readonly Model<"openai-completions">[] = [];
  return {
    id: descriptor.id,
    name: descriptor.name,
    baseUrl: inferenceUrl(descriptor.defaultServerUrl),
    auth: {
      apiKey: {
        name: `${descriptor.name} server`,
        login: async (interaction): Promise<ApiKeyCredential> => {
          const enteredUrl = await interaction.prompt({
            type: "text",
            message: `${descriptor.name} server URL`,
            placeholder: descriptor.defaultServerUrl,
          });
          const serverUrl = normalizeServerUrl(enteredUrl.trim() || descriptor.defaultServerUrl);
          const apiKey = (
            await interaction.prompt({ type: "secret", message: "API key (optional)" })
          ).trim();
          await listModels(descriptor, serverUrl, apiKey || undefined, interaction.signal);
          return {
            type: "api_key",
            key: apiKey || undefined,
            env: { [descriptor.envName]: serverUrl },
          };
        },
        check: async ({ ctx, credential }) => {
          const serverUrl = await resolveServerUrl(descriptor, ctx, credential);
          return serverUrl
            ? { type: "api_key", source: credential ? "stored credential" : descriptor.envName }
            : undefined;
        },
        resolve: async ({ ctx, credential }): Promise<AuthResult | undefined> => {
          const serverUrl = await resolveServerUrl(descriptor, ctx, credential);
          if (!serverUrl) return undefined;
          return {
            auth: { apiKey: credential?.key ?? "local", baseUrl: inferenceUrl(serverUrl) },
            env: { ...credential?.env, [descriptor.envName]: serverUrl },
            source: credential ? "stored credential" : descriptor.envName,
          };
        },
      },
    },
    getModels: () => models,
    refreshModels: async (context: RefreshModelsContext): Promise<void> => {
      const stored = await context.store.read();
      if (stored) {
        models = stored.models.filter(
          (model): model is Model<"openai-completions"> =>
            model.provider === descriptor.id && model.api === "openai-completions",
        );
      }
      if (
        !context.allowNetwork ||
        context.signal?.aborted ||
        context.credential?.type !== "api_key"
      )
        return;
      const serverUrl = credentialServerUrl(descriptor, context.credential);
      if (!serverUrl) return;
      models = (
        await listModels(descriptor, serverUrl, context.credential.key, context.signal)
      ).map((id) => localModel(id, descriptor, serverUrl));
      if (!context.signal?.aborted) await context.store.write({ models, checkedAt: Date.now() });
    },
    stream: (model, context, options) =>
      stream(model, context, options as ProviderStreamOptions | undefined),
    streamSimple: (model, context, options) => streamSimple(model, context, options),
  };
}
