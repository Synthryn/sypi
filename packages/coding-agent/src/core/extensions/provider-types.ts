/**
 * The declarative provider and model shapes an extension passes to
 * `api.registerProvider()`, before the host resolves them into live models.
 */

import type {
  Api,
  AssistantMessageEventStream,
  Context,
  Model,
  OAuthCredentials,
  OAuthLoginCallbacks,
  RefreshModelsContext,
  SimpleStreamOptions,
} from "@synthryn/sypi-ai";

/** Configuration for registering a provider via api.registerProvider(). */
export interface ProviderConfig {
  /** Display name for the provider in UI. */
  name?: string;
  /** Base URL for the API endpoint. Required when defining models. */
  baseUrl?: string;
  /** API key literal, env interpolation ($ENV_VAR or ${ENV_VAR}), or leading !command. Required when defining models (unless oauth provided). */
  apiKey?: string;
  /** API type. Required at provider or model level when defining models. */
  api?: Api;
  /** OpenAI Responses visible-text length preference. */
  textVerbosity?: "low" | "medium" | "high";
  /** Optional streamSimple handler for custom APIs. */
  streamSimple?: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
  /** Custom headers to include in requests. */
  headers?: Record<string, string>;
  /** If true, adds Authorization: Bearer header with the resolved API key. */
  authHeader?: boolean;
  /** Models to register. If provided, replaces all existing models for this provider. */
  models?: ProviderModelConfig[];
  /**
   * Refresh this provider's model list. The returned list replaces extension-provided models.
   * Use context.store explicitly when the catalog should persist across sessions.
   */
  refreshModels?(context: RefreshModelsContext): Promise<ProviderModelConfig[]>;
  /** OAuth provider for /login support. The `id` is set automatically from the provider name. */
  oauth?: {
    /** Display name for the provider in login UI. */
    name: string;
    /** @deprecated Retained for source compatibility; canonical auth flows ignore it. */
    usesCallbackServer?: boolean;
    /** Run the login flow, return credentials to persist. */
    login(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials>;
    /** Refresh expired credentials, return updated credentials to persist. */
    refreshToken(credentials: OAuthCredentials): Promise<OAuthCredentials>;
    /** Convert credentials to API key string for the provider. */
    getApiKey(credentials: OAuthCredentials): string;
    /** Legacy synchronous credential-dependent model projection. */
    modifyModels?(models: Model<Api>[], credentials: OAuthCredentials): Model<Api>[];
  };
}

/** Configuration for a model within a provider. */
export interface ProviderModelConfig {
  /** Model ID (e.g., "claude-sonnet-4-20250514"). */
  id: string;
  /** Display name (e.g., "Claude 4 Sonnet"). */
  name: string;
  /** API type override for this model. */
  api?: Api;
  /** API endpoint URL override for this model. */
  baseUrl?: string;
  /** Whether the model supports extended thinking. */
  reasoning: boolean;
  /** Maps api thinking levels to provider/model-specific values; null marks a level unsupported. */
  thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
  /** Supported input types. */
  input: ("text" | "image")[];
  /** Per-million-token cost rates and optional request-wide input pricing tiers. */
  cost: Model<Api>["cost"];
  /** Maximum context window size in tokens. */
  contextWindow: number;
  /** Maximum output tokens. */
  maxTokens: number;
  /** OpenAI Responses visible-text length preference. */
  textVerbosity?: "low" | "medium" | "high";
  /** Custom headers for this model. */
  headers?: Record<string, string>;
  /** OpenAI compatibility settings. */
  compat?: Model<Api>["compat"];
}
