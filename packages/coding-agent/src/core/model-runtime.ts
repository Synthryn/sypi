import { dirname, join } from "node:path";
import {
  type Api,
  type ApiStreamOptions,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type AuthCheck,
  type AuthInteraction,
  type AuthResult,
  type AuthType,
  type Context,
  type Credential,
  type CredentialInfo,
  type CredentialStore,
  createModels,
  lazyStream,
  type Model,
  type Models,
  type ModelsApiStreamOptions,
  ModelsError,
  type ModelsRefreshOptions,
  type ModelsRefreshResult,
  type ModelsSimpleStreamOptions,
  type ModelsStore,
  type ModelsStreamTransforms,
  type MutableModels,
  type Provider,
  type ProviderHeaders,
  type SimpleStreamOptions,
  type StreamOptions,
} from "@synthryn/sypi-ai";
import * as builtinProviderCatalog from "@synthryn/sypi-ai/providers/all";
import { getAgentDir } from "../config.ts";
import type {
  ProviderAuthCatalogEntry,
  ProviderAuthHost,
  ProviderAuthMethod,
  ProviderAuthStatus,
} from "../extension-api.ts";
import { ModelConfig } from "./model-config.ts";
import { FileModelsStore, InMemoryCodingAgentModelsStore } from "./models-store.ts";
import { RADIUS_PROVIDER_ID } from "./radius.ts";
import {
  type AuthStatus,
  type CompatibilityRequestConfig,
  composeModelProvider,
  configuredRequestAuthStatus,
  type ProviderConfigInput,
  resolveCompatibilityRequestConfig,
  resolveConfiguredModelHeaders,
  validateExtensionProvider,
} from "./provider-composer.ts";
import { createProtectedAuthStore } from "./protected-auth-store.ts";
import { RuntimeCredentials } from "./runtime-credentials.ts";

interface ModelRuntimeSnapshot {
  all: readonly Model<Api>[];
  available: readonly Model<Api>[];
  configuredProviders: ReadonlySet<string>;
  storedProviders: ReadonlySet<string>;
  auth: ReadonlyMap<string, AuthCheck | undefined>;
}

export interface CreateModelRuntimeOptions {
  /** Credential storage. Defaults to SyPi's protected local store. */
  credentials?: CredentialStore;
  authPath?: string;
  modelsPath?: string | null;
  modelsStore?: ModelsStore;
  modelsStorePath?: string;
  /** Allow create() to refresh model catalogs over the network. Defaults to false. */
  allowModelNetwork?: boolean;
  /** Timeout for the create-time network model refresh. */
  modelRefreshTimeoutMs?: number;
}

export interface ModelRuntimeAuthOverrides {
  apiKey?: string;
  env?: Record<string, string>;
  /** Require this much remaining OAuth-token validity; defaults to five minutes. */
  minOAuthValidityMs?: number;
}

export interface ModelProviderAuthHostOptions {
  readonly catalog: readonly ProviderAuthCatalogEntry[];
  readonly interaction: (
    provider: string,
    method: ProviderAuthMethod,
  ) => AuthInteraction | Promise<AuthInteraction>;
}

/** The narrow interactive UI contract needed to complete a provider login. */
export interface ProviderAuthInteractionUI {
  select(
    title: string,
    options: string[],
    dialogOptions?: { signal?: AbortSignal },
  ): Promise<string | undefined>;
  input(
    title: string,
    placeholder?: string,
    dialogOptions?: { signal?: AbortSignal },
  ): Promise<string | undefined>;
  notify(message: string, type?: "info" | "warning" | "error"): void;
}

/** Map provider-auth prompts onto the host UI without exposing credentials to extensions. */
export function createProviderAuthInteraction(
  ui: ProviderAuthInteractionUI,
  provider: string,
  method: ProviderAuthMethod,
): AuthInteraction {
  const title = `${provider} ${method}`;
  const cancelled = (): Error => new Error(`provider auth: ${provider} authentication cancelled`);
  return {
    prompt: async (prompt) => {
      if (prompt.type === "select") {
        const labels = prompt.options.map((option) => option.label);
        const choice = await ui.select(
          prompt.message,
          labels,
          prompt.signal === undefined ? {} : { signal: prompt.signal },
        );
        if (choice === undefined) throw cancelled();
        const option = prompt.options.find((candidate) => candidate.label === choice);
        if (option === undefined) throw cancelled();
        return option.id;
      }
      const value = await ui.input(
        title,
        prompt.placeholder ?? prompt.message,
        prompt.signal === undefined ? {} : { signal: prompt.signal },
      );
      if (value === undefined) throw cancelled();
      return value;
    },
    notify: (event) => {
      const message =
        event.type === "auth_url"
          ? (event.instructions ?? event.url)
          : event.type === "device_code"
            ? `${event.verificationUri} ${event.userCode}`
            : event.message;
      ui.notify(message, event.type === "info" ? "info" : "warning");
    },
  };
}

/**
 * Project registered provider authentication metadata into the public,
 * credential-free catalog. Registration remains the single identity source.
 */
export function providerAuthCatalogFromRuntime(
  runtime: Models,
): readonly ProviderAuthCatalogEntry[] {
  const entries: ProviderAuthCatalogEntry[] = runtime.getProviders().flatMap((provider) => {
    const methods: ProviderAuthMethod[] = [
      ...(provider.auth.oauth === undefined ? [] : ["oauth" as const]),
      ...(provider.auth.apiKey === undefined ? [] : ["api-key" as const]),
    ];
    const preferredMethod = methods[0];
    if (preferredMethod === undefined) return [];
    return [
      Object.freeze({
        provider: provider.id,
        name: provider.name,
        preferredMethod,
        fallbackMethods: Object.freeze(methods.slice(1)),
        risk: `provider credential grants model access to ${provider.name}`,
      }),
    ];
  });
  entries.sort((left, right) => left.provider.localeCompare(right.provider));
  return Object.freeze(entries);
}

function declaredAuthMethods(entry: ProviderAuthCatalogEntry): readonly ProviderAuthMethod[] {
  return [entry.preferredMethod, ...entry.fallbackMethods];
}

function statusMethod(
  entry: ProviderAuthCatalogEntry,
  check: AuthCheck,
): ProviderAuthMethod | undefined {
  if (check.type === "oauth")
    return declaredAuthMethods(entry).includes("oauth") ? "oauth" : undefined;
  if (declaredAuthMethods(entry).includes("api-key")) return "api-key";
  return declaredAuthMethods(entry).includes("enterprise") ? "enterprise" : undefined;
}

/** Bind credential-free extension auth operations to the model runtime's owned store. */
export function createModelProviderAuthHost(
  runtime: Models,
  options: ModelProviderAuthHostOptions,
): ProviderAuthHost {
  const catalog = Object.freeze(
    options.catalog.map((entry) =>
      Object.freeze({ ...entry, fallbackMethods: Object.freeze([...entry.fallbackMethods]) }),
    ),
  );
  const entries = new Map(catalog.map((entry) => [entry.provider, entry]));
  if (entries.size !== catalog.length) throw new Error("provider auth: duplicate catalog provider");

  const entryFor = (provider: string): ProviderAuthCatalogEntry => {
    const entry = entries.get(provider);
    if (entry === undefined) throw new Error(`provider auth: unknown provider ${provider}`);
    return entry;
  };

  const readStatus = async (provider: string): Promise<ProviderAuthStatus> => {
    const entry = entryFor(provider);
    const check = await runtime.checkAuth(provider);
    if (check === undefined) return { provider, configured: false };
    const method = statusMethod(entry, check);
    return method === undefined
      ? { provider, configured: true }
      : { provider, configured: true, method };
  };

  return async (request) => {
    switch (request.op) {
      case "catalog":
        return { op: "catalog", providers: catalog };
      case "status":
        return { op: "status", status: await readStatus(request.provider) };
      case "authenticate": {
        const entry = entryFor(request.provider);
        const method = request.method ?? entry.preferredMethod;
        if (!declaredAuthMethods(entry).includes(method)) {
          throw new Error(`provider auth: ${request.provider} does not declare ${method}`);
        }
        const interaction = await options.interaction(request.provider, method);
        try {
          await runtime.login(
            request.provider,
            method === "oauth" ? "oauth" : "api_key",
            interaction,
          );
        } catch (error) {
          const alternatives = declaredAuthMethods(entry).filter(
            (candidate) => candidate !== method,
          );
          const fallback =
            alternatives.length === 0 ? "no declared fallback" : `try ${alternatives.join(" or ")}`;
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error(
            `provider auth: ${request.provider} authentication failed; existing credentials remain unchanged; ${fallback}: ${detail}`,
            { cause: error },
          );
        }
        return {
          op: "authenticate",
          status: { provider: request.provider, configured: true, method },
        };
      }
      case "remove":
        entryFor(request.provider);
        await runtime.logout(request.provider);
        return { op: "remove", status: { provider: request.provider, configured: false } };
    }
  };
}

/** Bind the runtime-derived declarative catalog to one host-owned interactive UI. */
export function createInteractiveModelProviderAuthHost(
  runtime: Models,
  ui: ProviderAuthInteractionUI,
): ProviderAuthHost {
  return createModelProviderAuthHost(runtime, {
    catalog: providerAuthCatalogFromRuntime(runtime),
    interaction: (provider, method) => createProviderAuthInteraction(ui, provider, method),
  });
}

function mergeHeaders(
  base: ProviderHeaders | undefined,
  override: ProviderHeaders | undefined,
): ProviderHeaders | undefined {
  if (!base && !override) return undefined;
  const merged = { ...base };
  for (const [name, value] of Object.entries(override ?? {})) {
    const lowerName = name.toLowerCase();
    for (const existingName of Object.keys(merged)) {
      if (existingName.toLowerCase() === lowerName) Reflect.deleteProperty(merged, existingName);
    }
    merged[name] = value;
  }
  return merged;
}

/** Configured sypi-ai Models collection used by coding-agent and SDK consumers. */
export class ModelRuntime implements Models {
  private readonly models: MutableModels;
  private readonly credentials: RuntimeCredentials;
  private readonly defaultBuiltins: ReadonlyMap<string, Provider>;
  private readonly builtins = new Map<string, Provider>();
  private readonly nativeExtensionProviders = new Map<string, Provider>();
  private readonly extensionProviders = new Map<string, ProviderConfigInput>();
  private readonly compositionErrors = new Map<string, string>();
  private readonly modelsPath: string | undefined;
  private readonly modelNetworkEnabled: boolean;
  private config: ModelConfig;
  private snapshot: ModelRuntimeSnapshot = {
    all: [],
    available: [],
    configuredProviders: new Set(),
    storedProviders: new Set(),
    auth: new Map(),
  };
  private availabilityRefresh: Promise<void> | undefined;
  private availabilityError: string | undefined;
  private modelRefreshError: string | undefined;

  private constructor(
    credentials: RuntimeCredentials,
    config: ModelConfig,
    modelsPath: string | undefined,
    modelsStore: ModelsStore,
    providers: readonly Provider[],
    modelNetworkEnabled: boolean,
  ) {
    this.credentials = credentials;
    this.config = config;
    this.modelsPath = modelsPath;
    this.modelNetworkEnabled = modelNetworkEnabled;
    this.defaultBuiltins = new Map(providers.map((provider) => [provider.id, provider]));
    for (const [providerId, provider] of this.defaultBuiltins)
      this.builtins.set(providerId, provider);
    this.models = createModels({ credentials, modelsStore });
    this.rebuildProviders();
  }

  static async create(options: CreateModelRuntimeOptions = {}): Promise<ModelRuntime> {
    const credentials = new RuntimeCredentials(
      options.credentials ?? (await createProtectedAuthStore(options.authPath)),
    );
    const modelsPath =
      options.modelsPath === null
        ? undefined
        : (options.modelsPath ?? join(getAgentDir(), "models.json"));
    const config = await ModelConfig.load(modelsPath);
    const modelsStore =
      options.modelsStore ??
      (modelsPath
        ? new FileModelsStore(
            options.modelsStorePath ?? join(dirname(modelsPath), "models-store.json"),
          )
        : new InMemoryCodingAgentModelsStore());
    const providers = builtinProviderCatalog.builtinProviders();
    const runtime = new ModelRuntime(
      credentials,
      config,
      modelsPath,
      modelsStore,
      providers,
      process.env["SYPI_OFFLINE"] === undefined,
    );
    runtime.configureRadiusProviders();
    runtime.rebuildProviders();
    const refreshFromNetwork = runtime.modelNetworkEnabled && options.allowModelNetwork === true;
    const controller = refreshFromNetwork ? new AbortController() : undefined;
    const timeout = controller
      ? setTimeout(() => controller.abort(), options.modelRefreshTimeoutMs ?? 15_000)
      : undefined;
    try {
      const refreshOptions: ModelsRefreshOptions = { allowNetwork: refreshFromNetwork };
      if (controller !== undefined) refreshOptions.signal = controller.signal;
      await runtime.refresh(refreshOptions);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    return runtime;
  }

  private configureRadiusProviders(): void {
    this.builtins.clear();
    for (const [providerId, provider] of this.defaultBuiltins)
      this.builtins.set(providerId, provider);
    for (const providerId of this.config.getProviderIds()) {
      const config = this.config.getProvider(providerId);
      if (config?.oauth !== RADIUS_PROVIDER_ID || !config.baseUrl) continue;
      this.builtins.set(
        providerId,
        builtinProviderCatalog.radiusProvider({
          id: providerId,
          name: config.name ?? providerId,
          gateway: config.baseUrl.replace(/\/v1\/?$/u, ""),
        }),
      );
    }
  }

  private providerIds(): Set<string> {
    return new Set([
      ...this.builtins.keys(),
      ...this.nativeExtensionProviders.keys(),
      ...this.config.getProviderIds(),
      ...this.extensionProviders.keys(),
    ]);
  }

  private recomposeProvider(providerId: string): void {
    const base = this.nativeExtensionProviders.get(providerId) ?? this.builtins.get(providerId);
    const extension = this.extensionProviders.get(providerId);
    if (!base && !this.config.getProvider(providerId) && !extension) {
      this.models.deleteProvider(providerId);
      this.compositionErrors.delete(providerId);
      return;
    }
    if (base && !this.config.getProvider(providerId) && !extension) {
      // No overlays: use the builtin untouched so its auth/login/stream behavior is exact.
      this.models.setProvider(base);
      this.compositionErrors.delete(providerId);
      return;
    }
    try {
      this.models.setProvider(composeModelProvider(providerId, base, this.config, extension));
      this.compositionErrors.delete(providerId);
    } catch (error) {
      this.compositionErrors.set(
        providerId,
        error instanceof Error ? error.message : String(error),
      );
      if (base) this.models.setProvider(base);
      else this.models.deleteProvider(providerId);
    }
  }

  private rebuildProviders(): void {
    this.models.clearProviders();
    this.compositionErrors.clear();
    for (const providerId of this.providerIds()) this.recomposeProvider(providerId);
    this.updateModelSnapshot();
  }

  private updateModelSnapshot(): void {
    const all = [...this.models.getModels()];
    this.snapshot = {
      ...this.snapshot,
      all,
      available: all.filter((model) => this.snapshot.configuredProviders.has(model.provider)),
    };
  }

  private async runAvailabilityRefresh(): Promise<void> {
    const providers = this.models.getProviders();
    const [available, checks, credentials] = await Promise.all([
      this.models.getAvailable(),
      Promise.all(
        providers.map(
          async (provider): Promise<[string, AuthCheck | undefined]> => [
            provider.id,
            await this.models.checkAuth(provider.id),
          ],
        ),
      ),
      this.credentials.list(),
    ]);
    const auth = new Map(checks);
    const configuredProviders = new Set(
      checks
        .filter((entry): entry is [string, AuthCheck] => entry[1] !== undefined)
        .map(([providerId]) => providerId),
    );
    this.snapshot = {
      all: [...this.models.getModels()],
      available: [...available],
      configuredProviders,
      storedProviders: new Set(credentials.map((entry) => entry.providerId)),
      auth,
    };
    this.availabilityError = undefined;
  }

  private queueAvailabilityRefresh(after: Promise<void> | undefined): Promise<void> {
    const refresh = (after ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.runAvailabilityRefresh());
    const recorded = refresh.catch((error) => {
      this.availabilityError = error instanceof Error ? error.message : String(error);
      throw error;
    });
    const tracked = recorded.finally(() => {
      if (this.availabilityRefresh === tracked) this.availabilityRefresh = undefined;
    });
    this.availabilityRefresh = tracked;
    return tracked;
  }

  /** Coalesce concurrent readers onto the pending refresh. */
  private refreshAvailability(): Promise<void> {
    return this.availabilityRefresh ?? this.queueAvailabilityRefresh(undefined);
  }

  /** Mutations must not observe an in-flight refresh started before them. */
  private forceRefreshAvailability(): Promise<void> {
    return this.queueAvailabilityRefresh(this.availabilityRefresh);
  }

  getProviders(): readonly Provider[] {
    return this.models.getProviders();
  }

  getProvider(providerId: string): Provider | undefined {
    return this.models.getProvider(providerId);
  }

  getModels(providerId?: string): readonly Model<Api>[] {
    return this.models.getModels(providerId);
  }

  getModel(providerId: string, modelId: string): Model<Api> | undefined {
    return this.models.getModel(providerId, modelId);
  }

  async checkAuth(providerId: string): Promise<AuthCheck | undefined> {
    return this.models.checkAuth(providerId);
  }

  async getAvailable(providerId?: string): Promise<readonly Model<Api>[]> {
    if (providerId) {
      if (this.availabilityRefresh) {
        await this.availabilityRefresh;
        return this.snapshot.available.filter((model) => model.provider === providerId);
      }
      try {
        return await this.models.getAvailable(providerId);
      } catch (error) {
        this.availabilityError = error instanceof Error ? error.message : String(error);
        throw error;
      }
    }
    await this.refreshAvailability();
    return this.snapshot.available;
  }

  getAvailableSnapshot(): readonly Model<Api>[] {
    return this.snapshot.available;
  }

  getError(): string | undefined {
    const errors: string[] = [];
    const configError = this.config.getError();
    if (configError) errors.push(configError);
    // Every composition failure already names its provider.
    for (const error of this.compositionErrors.values()) errors.push(`models: ${error}`);
    if (this.availabilityError) errors.push(`models: availability - ${this.availabilityError}`);
    if (this.modelRefreshError) errors.push(`models: catalog refresh - ${this.modelRefreshError}`);
    return errors.length > 0 ? errors.join("\n\n") : undefined;
  }

  getRegisteredProviderConfig(providerId: string): ProviderConfigInput | undefined {
    return this.extensionProviders.get(providerId);
  }

  getRegisteredProviderIds(): readonly string[] {
    return [
      ...new Set([...this.extensionProviders.keys(), ...this.nativeExtensionProviders.keys()]),
    ];
  }

  getRegisteredNativeProvider(providerId: string): Provider | undefined {
    return this.nativeExtensionProviders.get(providerId);
  }

  /** @internal Compatibility fallback for ModelRegistry when provider auth is unconfigured. */
  getCompatibilityRequestConfig(model: Model<Api>): CompatibilityRequestConfig {
    return resolveCompatibilityRequestConfig(
      model,
      this.config.getProvider(model.provider),
      this.extensionProviders.get(model.provider),
    );
  }

  isUsingOAuth(providerId: string): boolean {
    return this.snapshot.auth.get(providerId)?.type === "oauth";
  }

  hasConfiguredAuth(providerId: string): boolean {
    return this.snapshot.configuredProviders.has(providerId);
  }

  getAuth(
    providerId: string,
    overrides?: ModelRuntimeAuthOverrides,
  ): Promise<AuthResult | undefined>;
  getAuth(
    model: Model<Api>,
    overrides?: ModelRuntimeAuthOverrides,
  ): Promise<AuthResult | undefined>;
  async getAuth(
    providerOrModel: string | Model<Api>,
    overrides: ModelRuntimeAuthOverrides = {},
  ): Promise<AuthResult | undefined> {
    if (typeof providerOrModel === "string") return this.models.getAuth(providerOrModel, overrides);
    const resolution = await this.models.getAuth(providerOrModel, overrides);
    if (!resolution) return undefined;
    const configuredHeaders = resolveConfiguredModelHeaders(
      providerOrModel,
      this.config.getProvider(providerOrModel.provider),
      this.extensionProviders.get(providerOrModel.provider),
      { ...resolution.env, ...overrides.env },
    );
    const headers = mergeHeaders(resolution.auth.headers, configuredHeaders);
    const auth = { ...resolution.auth };
    if (headers !== undefined) auth.headers = headers;
    return {
      ...resolution,
      auth,
    };
  }

  async setRuntimeApiKey(
    providerId: string,
    apiKey: string,
    refreshOptions: ModelsRefreshOptions = {},
  ): Promise<void> {
    this.credentials.setRuntimeApiKey(providerId, apiKey);
    const auth = new Map(this.snapshot.auth).set(providerId, {
      type: "api_key",
      source: "runtime API key",
    });
    const configuredProviders = new Set(this.snapshot.configuredProviders).add(providerId);
    const storedProviders = new Set(this.snapshot.storedProviders).add(providerId);
    this.snapshot = {
      ...this.snapshot,
      auth,
      configuredProviders,
      storedProviders,
      available: this.snapshot.all.filter((model) => configuredProviders.has(model.provider)),
    };
    await this.refresh(refreshOptions);
  }

  async removeRuntimeApiKey(providerId: string): Promise<void> {
    this.credentials.removeRuntimeApiKey(providerId);
    await this.refresh({ allowNetwork: this.modelNetworkEnabled });
  }

  listCredentials(): Promise<readonly CredentialInfo[]> {
    return this.credentials.list();
  }

  getProviderAuthStatus(providerId: string): AuthStatus {
    if (this.credentials.hasRuntimeApiKey(providerId))
      return { configured: true, source: "runtime" };
    if (this.snapshot.storedProviders.has(providerId))
      return { configured: true, source: "stored" };
    const configured = configuredRequestAuthStatus(
      this.config.getProvider(providerId),
      this.extensionProviders.get(providerId),
    );
    if (configured) return configured;
    const check = this.snapshot.auth.get(providerId);
    if (!check) return { configured: false };
    const status: AuthStatus = { configured: true, source: "environment" };
    if (check.source !== undefined) status.label = check.source;
    return status;
  }

  private async prepareRequest(
    model: Model<Api>,
    options: (StreamOptions & ModelsStreamTransforms) | undefined,
  ): Promise<{ provider: Provider; model: Model<Api>; options: StreamOptions }> {
    const provider = this.models.getProvider(model.provider);
    if (!provider) throw new ModelsError("provider", `Unknown provider: ${model.provider}`);
    const authOverrides: ModelRuntimeAuthOverrides = {};
    if (options?.apiKey !== undefined) authOverrides.apiKey = options.apiKey;
    if (options?.env !== undefined) authOverrides.env = options.env;
    const resolution = await this.getAuth(model, authOverrides);
    if (!resolution) throw new ModelsError("auth", `Provider is not configured: ${model.provider}`);

    const { transformHeaders, ...providerOptions } = options ?? {};
    let headers = mergeHeaders(resolution.auth.headers, providerOptions.headers);
    if (transformHeaders) headers = await transformHeaders(headers ?? {});
    const env =
      resolution.env || providerOptions.env
        ? { ...resolution.env, ...providerOptions.env }
        : undefined;
    const requestOptions: StreamOptions = { ...providerOptions };
    const apiKey = providerOptions.apiKey ?? resolution.auth.apiKey;
    if (apiKey !== undefined) requestOptions.apiKey = apiKey;
    if (headers !== undefined) requestOptions.headers = headers;
    if (env !== undefined) requestOptions.env = env;
    return {
      provider,
      model: resolution.auth.baseUrl ? { ...model, baseUrl: resolution.auth.baseUrl } : model,
      options: requestOptions,
    };
  }

  stream<TApi extends Api>(
    model: Model<TApi>,
    context: Context,
    options?: ModelsApiStreamOptions<TApi>,
  ): AssistantMessageEventStream {
    return lazyStream(model, async () => {
      const prepared = await this.prepareRequest(
        model,
        options as (StreamOptions & ModelsStreamTransforms) | undefined,
      );
      return prepared.provider.stream(
        prepared.model as Model<TApi>,
        context,
        prepared.options as ApiStreamOptions<TApi>,
      );
    });
  }

  complete<TApi extends Api>(
    model: Model<TApi>,
    context: Context,
    options?: ModelsApiStreamOptions<TApi>,
  ): Promise<AssistantMessage> {
    return this.stream(model, context, options).result();
  }

  streamSimple(
    model: Model<Api>,
    context: Context,
    options?: ModelsSimpleStreamOptions,
  ): AssistantMessageEventStream {
    return lazyStream(model, async () => {
      const prepared = await this.prepareRequest(model, options);
      return prepared.provider.streamSimple(
        prepared.model,
        context,
        prepared.options as SimpleStreamOptions,
      );
    });
  }

  completeSimple(
    model: Model<Api>,
    context: Context,
    options?: ModelsSimpleStreamOptions,
  ): Promise<AssistantMessage> {
    return this.streamSimple(model, context, options).result();
  }

  async login(
    providerId: string,
    type: AuthType,
    interaction: AuthInteraction,
  ): Promise<Credential> {
    const credential = await this.models.login(providerId, type, interaction);
    await this.refresh({ allowNetwork: this.modelNetworkEnabled });
    return credential;
  }

  async logout(providerId: string): Promise<void> {
    await this.models.logout(providerId);
    // Reset credential-dependent compatibility projections before the unconfigured provider is skipped by refresh.
    this.recomposeProvider(providerId);
    await this.refresh({ allowNetwork: this.modelNetworkEnabled });
  }

  async refresh(options: ModelsRefreshOptions = {}): Promise<ModelsRefreshResult> {
    this.config = await ModelConfig.load(this.modelsPath);
    this.configureRadiusProviders();
    this.rebuildProviders();
    const refreshOptions = {
      ...options,
      allowNetwork: options.allowNetwork ?? this.modelNetworkEnabled,
    };
    // Published sypi-ai builds before ModelsStore returned void and accepted a provider ID.
    // The fallback keeps source-mode CLI tests working without rebuilding workspace dependencies.
    const result = ((await this.models.refresh(refreshOptions)) as
      | ModelsRefreshResult
      | undefined) ?? {
      aborted: refreshOptions.signal?.aborted ?? false,
      errors: new Map(),
    };
    this.modelRefreshError =
      result.errors.size === 0
        ? undefined
        : [...result.errors]
            .map(
              ([providerId, error]) =>
                `${providerId}: ${error instanceof Error ? error.message : String(error)}`,
            )
            .join("; ");
    this.updateModelSnapshot();
    try {
      await this.forceRefreshAvailability();
    } catch {
      // Availability errors are recorded by forceRefreshAvailability; refreshed models remain usable.
    }
    return result;
  }

  registerNativeProvider(provider: Provider): void {
    if (!provider.id.trim()) throw new Error("Provider id must not be empty.");
    this.extensionProviders.delete(provider.id);
    this.nativeExtensionProviders.set(provider.id, provider);
    this.recomposeProvider(provider.id);
    this.updateModelSnapshot();
    void this.refresh({ allowNetwork: false });
  }

  registerProvider(providerId: string, config: ProviderConfigInput): void {
    // Validate the incoming registration on its own, like the legacy registry:
    // a broken re-registration must throw without touching the stored config.
    validateExtensionProvider(
      providerId,
      this.builtins.get(providerId),
      this.config.getProvider(providerId),
      config,
    );
    this.nativeExtensionProviders.delete(providerId);
    // Re-registration merges defined values over the previous registration and
    // preserves undefined ones, matching the legacy ModelRegistry contract.
    const previous = this.extensionProviders.get(providerId);
    const effective: ProviderConfigInput = { ...previous };
    for (const [key, value] of Object.entries(config)) {
      if (value !== undefined) (effective as Record<string, unknown>)[key] = value;
    }
    this.extensionProviders.set(providerId, effective);
    this.recomposeProvider(providerId);
    this.updateModelSnapshot();
    if (
      this.snapshot.storedProviders.has(providerId) ||
      configuredRequestAuthStatus(this.config.getProvider(providerId), effective)?.configured
    ) {
      const configuredProviders = new Set(this.snapshot.configuredProviders).add(providerId);
      const auth = new Map(this.snapshot.auth);
      // Provisional entry until the async refresh lands; never clobber a real check result.
      if (!auth.get(providerId)) {
        auth.set(providerId, {
          type: effective.oauth && !effective.apiKey ? "oauth" : "api_key",
          source: "configured provider",
        });
      }
      this.snapshot = {
        ...this.snapshot,
        auth,
        configuredProviders,
        available: this.snapshot.all.filter((model) => configuredProviders.has(model.provider)),
      };
    }
    void this.refresh({ allowNetwork: false });
  }

  unregisterProvider(providerId: string): void {
    this.extensionProviders.delete(providerId);
    this.nativeExtensionProviders.delete(providerId);
    this.recomposeProvider(providerId);
    this.updateModelSnapshot();
    void this.refresh({ allowNetwork: false });
  }
}
