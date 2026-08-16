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

export interface ExtensionOAuthConfig {
  name: string;
  /** @deprecated Retained for extension source compatibility; ignored by canonical auth flows. */
  usesCallbackServer?: boolean;
  login(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials>;
  refreshToken(credentials: OAuthCredentials): Promise<OAuthCredentials>;
  getApiKey(credentials: OAuthCredentials): string;
  modifyModels?(models: Model<Api>[], credentials: OAuthCredentials): Model<Api>[];
}

/** Input type for the extension registerProvider API. */
export interface ProviderConfigInput {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  api?: Api;
  textVerbosity?: "low" | "medium" | "high";
  streamSimple?: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
  headers?: Record<string, string>;
  authHeader?: boolean;
  oauth?: ExtensionOAuthConfig;
  models?: Array<{
    id: string;
    name: string;
    api?: Api;
    baseUrl?: string;
    reasoning: boolean;
    thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
    input: ("text" | "image")[];
    cost: Model<Api>["cost"];
    contextWindow: number;
    maxTokens: number;
    textVerbosity?: "low" | "medium" | "high";
    headers?: Record<string, string>;
    compat?: Model<Api>["compat"];
  }>;
  refreshModels?(
    context: RefreshModelsContext,
  ): Promise<NonNullable<ProviderConfigInput["models"]>>;
}
