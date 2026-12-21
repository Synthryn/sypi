import { adoptEnvTokens } from "./env-tokens.ts";
import { isRecord, parseJsonObject } from "../../../protocol/src/value-guards.ts";
import { readSubscriptionUsage } from "../providers/_shared/subscription-usage.ts";
import type { SubscriptionUsage } from "../../../protocol/src/subscription-usage.ts";
import type { ProviderLimits, ProviderLimitsEvent } from "../../../protocol/src/provider-limits.ts";
import { limitsFromHeaders } from "../providers/_shared/header-limits.ts";
import type { ProviderModelInfo } from "../providers/_shared/model-info.ts";
import {
  DEFAULT_MODEL_SOURCES,
  createModelCatalogs,
  type ModelCatalogs,
  type ModelSource,
} from "../providers/_catalogs/index.ts";
import type { ModelReasoning } from "../../../protocol/src/model-controls.ts";
import { catalogued, listHostModels } from "./provider-model-catalogue.ts";
import { ProviderProbeError, probeJson } from "../providers/_shared/probe.ts";
import { ProxyConnectError, unreachedReason } from "../network-proxy.ts";
import { anthropicUsageRequest, parseAnthropicUsage } from "../providers/anthropic/usage.ts";
import { anthropicModelsRequest, parseAnthropicModels } from "../providers/anthropic/models.ts";
import { codexUsageRequest, parseCodexUsage } from "../providers/openai/usage.ts";
import { codexModelsRequest, parseCodexModels } from "../providers/openai/models.ts";
import { openrouterKeyRequest, parseOpenRouterKey } from "../providers/openrouter/usage.ts";
import { planUsage } from "./plan-usage.ts";
import { OpenRouterListings, openrouterModelsRequest } from "../providers/openrouter/models.ts";
import { openrouterOptionsJson } from "../providers/openrouter/routing.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { museCodeRequest, museCodeResponse } from "../providers/muse-code/index.ts";
import { AgentRuntime } from "../providers/antigravity/agent.ts";
import { AgentSignIns, type SignInAccount } from "../providers/antigravity/login.ts";
import type {
  ChatCompletionsOptions,
  ChatCompletionsService,
} from "../providers/_dialects/chat-completions-request.ts";
import type { ProviderCatalogueEntry } from "../../../protocol/src/provider-auth-contract.ts";
import { HAND_WRITTEN_ENTRIES } from "./hand-written-providers.ts";
import { listCatalogue, modelTarget } from "./provider-catalogue.ts";
import { checkProviderKey, isKeyless } from "./provider-key-check.ts";
import {
  applyNativeRoute,
  captureRouteSettings,
  nativeOptionsJson,
  splitRouteOptions,
  type RouteSettings,
} from "../providers/_shared/native-provider.ts";
import type { HostRequest, HostTransport } from "../providers/_shared/host-transport.ts";
import {
  AGENT_PROVIDERS,
  CHAT_PROVIDERS,
  NATIVE_PROVIDERS,
  agentProvider,
  chatProvider,
  hostTransport,
  nativeProvider,
} from "../providers/registry.ts";
import { customChatProviders, customNativeProviders } from "../providers/custom-file/state.ts";
import { CustomProviderFile } from "./custom-provider-file.ts";
import { registerTransportSecrets } from "../providers/_shared/safe-progress.ts";
import { FILES_ENDPOINT, uploadScopes } from "../providers/anthropic/image-files.ts";
import {
  CACHE_TOUCH_ENDPOINT,
  keepaliveObserve,
  keepaliveRequest,
} from "../providers/anthropic/cache-keepalive.ts";
import {
  anthropicSubscription,
  anthropicSubscriptionBody,
} from "../providers/anthropic/subscription.ts";
import { ResponsesSockets, socketTarget } from "../providers/_dialects/responses-socket.ts";
import { openaiSubscription } from "../providers/openai/subscription.ts";
import { createHeadlessProviderBindings } from "./provider-launch.ts";
import { SubscriptionPause } from "./subscription-pause.ts";
import type { PrivateRuntimeProvider } from "./application/types.ts";
import { ProviderAuth } from "../providers/_shared/provider-auth.ts";
import {
  CloudCredentials,
  assertCloudBinding,
  authenticateCloudRequest,
  cloudOf,
  parseCloudCredential,
  splitCloudOptions,
} from "../providers/_shared/cloud-auth.ts";
import {
  CredentialStore,
  type CredentialBinding,
  type CredentialIdentity,
  type CredentialRecord,
  bearerToken,
  secretValues,
} from "../providers/_shared/credentials.ts";

/** Providers with their own native family or a hand-written Chat Completions service. */
const NATIVE_API_KEY_PROVIDERS = [
  "responses",
  "messages",
  "generate-content",
  "xai-responses",
  "meta-responses",
  "azure-responses",
  "bedrock-converse",
  "openai",
  "deepinfra",
  "openrouter",
  "gmi-cloud",
  "stepfun",
] as const;
/** Every provider id an API-key (or keyless local) account can be created for. */
const BUILT_IN_PROVIDERS: readonly string[] = [
  ...new Set([
    "anthropic",
    "openai-codex",
    "openrouter",
    "google-antigravity",
    ...NATIVE_API_KEY_PROVIDERS,
    ...NATIVE_PROVIDERS.map((provider) => provider.id),
    ...CHAT_PROVIDERS.map((provider) => provider.id),
    ...AGENT_PROVIDERS.map((provider) => provider.id),
  ]),
];
/** Every provider id an account can be created for: the built-in ones and those the user's file defines. */
export const apiKeyProviders = (): readonly string[] => [
  ...BUILT_IN_PROVIDERS,
  ...customChatProviders().map(({ id }) => id),
  ...customNativeProviders().map(({ id }) => id),
];
const NATIVE_KINDS: readonly string[] = NATIVE_API_KEY_PROVIDERS.slice(0, 7);

/** The dialect service an account of this provider must select. */
function expectedService(provider: string): string {
  return chatProvider(provider)?.options?.service ?? provider;
}

/** Whether stored options point the `local` service at an HTTPS address instead of loopback. */
function remoteLocalEndpoint(optionsJson: string | undefined): boolean {
  try {
    const dialect: unknown = JSON.parse(optionsJson ?? "{}")?.["chat-completions"];
    const local = isRecord(dialect) ? dialect["local"] : undefined;
    return isRecord(local) && String(local["endpoint"]).startsWith("https://");
  } catch {
    return false;
  }
}

const LEGACY_NOTICE = "legacy-retired.json";

/** What a client needs to draw a login picker; nothing here is a secret. */
export function providerCatalogue(
  notices: readonly string[] = [],
  disabled: ReadonlySet<string> = new Set(),
): ProviderCatalogueEntry[] {
  return listCatalogue(notices).map(({ models: _starting, ...entry }) =>
    disabled.has(entry.id) || _starting === undefined ? entry : { ...entry, models: _starting },
  );
}
interface AccountInput {
  provider: string;
  accountId: string;
  model: string;
  optionsJson: string;
}
export class ProviderAccounts {
  readonly auth: ProviderAuth;
  readonly cloud: CloudCredentials;
  /** The user's providers file; unused until the settings turn it on. */
  readonly customFile: CustomProviderFile;
  readonly fetcher: typeof fetch;
  readonly sockets = new ResponsesSockets();
  museStore = false;
  private readonly env: NodeJS.ProcessEnv;
  private readonly stateDirectory: string;
  private readonly workspaceDirectory: string;
  private readonly agentRuntimes = new Map<
    string,
    { runtime: AgentRuntime; signIns: AgentSignIns }
  >();
  private readonly limitListeners = new Set<(event: ProviderLimitsEvent) => void>();
  /** Holds requests for an account whose provider-stated usage window is exhausted. */
  readonly pause = new SubscriptionPause();
  private readonly latestLimits = new Map<string, string>();
  constructor(
    stateDirectory: string,
    workspaceDirectory: string,
    fetcher: typeof fetch = fetch,
    cloud: CloudCredentials = new CloudCredentials({ fetcher }),
    env: NodeJS.ProcessEnv = process.env,
  ) {
    this.env = env;
    this.stateDirectory = stateDirectory;
    this.workspaceDirectory = workspaceDirectory;
    this.fetcher = fetcher;
    this.routerListings = new OpenRouterListings(fetcher);
    this.catalogs = createModelCatalogs({ stateDirectory, fetcher });
    this.cloud = cloud;
    this.auth = new ProviderAuth(new CredentialStore(stateDirectory, workspaceDirectory), fetcher);
    this.customFile = new CustomProviderFile(this, env, new Set(BUILT_IN_PROVIDERS));
    this.retireLegacyAntigravity();
    adoptEnvTokens(this.auth.store, this.env, (input) => this.binding(input));
  }
  /**
   * The earlier Antigravity provider kept Google credentials inside SyPi and spoke to a Google
   * service with another program's identity. Its accounts are removed (the credentials with them) and
   * the sign-in says so; nothing is switched to the new provider, which needs its own deliberate sign-in.
   */
  private retireLegacyAntigravity(): void {
    const legacy = new Set(
      this.auth.store
        .identities()
        .filter((identity) => identity.binding.provider === "google-antigravity")
        .map((identity) => identity.id),
    );
    if (legacy.size === 0) return;
    for (const id of legacy) this.auth.store.logout(id);
    const directory = join(this.stateDirectory, "agents", "antigravity");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(directory, LEGACY_NOTICE), JSON.stringify({ retired: legacy.size }), {
      mode: 0o600,
    });
  }
  /** The notice about retired accounts, shown on the Antigravity sign-in until an account exists again. */
  legacyNotice(): readonly string[] {
    const signedIn = this.auth.store
      .identities()
      .some((item) => item.binding.provider === "antigravity");
    return signedIn ||
      !existsSync(join(this.stateDirectory, "agents", "antigravity", LEGACY_NOTICE))
      ? []
      : [
          "WARNING: your earlier Antigravity sign-in kept Google credentials inside SyPi. It was removed, with those credentials, and nothing was switched for you. Sign in here to use Antigravity through Google's own agent.",
        ];
  }
  /** The managed agent of an agent provider, started on first use; the person's own sign-in lives inside it. */
  agent(provider: string): { runtime: AgentRuntime; signIns: AgentSignIns } {
    const known = this.agentRuntimes.get(provider);
    if (known !== undefined) return known;
    const descriptor = agentProvider(provider);
    if (descriptor === undefined) throw new Error("Unsupported provider");
    const runtime = new AgentRuntime(
      join(this.stateDirectory, "agents", provider),
      descriptor.label,
      { fetcher: this.fetcher },
      this.env,
    );
    const made = { runtime, signIns: new AgentSignIns(runtime, this.workspaceDirectory) };
    this.agentRuntimes.set(provider, made);
    return made;
  }
  /** Ends the agent processes and the sign-ins waiting on them; called when the runtime closes. */
  closeAgents(): void {
    for (const { runtime, signIns } of this.agentRuntimes.values()) {
      runtime.closeAll();
      signIns.closeAll();
    }
  }
  /** The agent sign-ins that hold `loginId`, if it is an agent's. */
  agentSignInsOf(loginId: string): AgentSignIns | undefined {
    for (const provider of AGENT_PROVIDERS) {
      const { signIns } = this.agent(provider.id);
      if (signIns.owns(loginId)) return signIns;
    }
    return undefined;
  }
  /**
   * The account an agent sign-in created: a SyPi account with an unused placeholder secret, since the
   * agent keeps the Google credential itself. `model` is the first model the person's plan offers.
   */
  saveAgentAccount(input: SignInAccount, model: string): CredentialRecord {
    const binding = this.binding({ ...input, model, optionsJson: "" });
    return this.auth.store.save(binding, { type: "api-key", apiKey: randomUUID() });
  }
  /** `keyed`: whether the account will hold a key (only an optional-key local server cares). */
  binding(input: AccountInput, keyed = true): CredentialBinding {
    const subscription = input.provider === "anthropic" || input.provider === "openai-codex";
    const descriptor = chatProvider(input.provider);
    const native = nativeProvider(input.provider);
    if (!subscription && !apiKeyProviders().includes(input.provider))
      throw new Error("Unsupported provider");
    // A subscription is signed in to before it can list its models: it starts on the provider's one
    // default, and the picker lists the rest afterwards.
    const model =
      subscription && input.model === ""
        ? (modelTarget(input.provider)?.defaultModel ?? "")
        : input.model;
    if (
      ![input.accountId, model].every(
        (value) => typeof value === "string" && /^[\x21-\x7e]{1,256}$/u.test(value),
      ) ||
      typeof input.optionsJson !== "string" ||
      input.optionsJson.length > 16_384
    )
      throw new Error("Invalid account/model metadata");
    if (agentProvider(input.provider) !== undefined && input.optionsJson !== "")
      throw new Error(`${agentProvider(input.provider)?.label} takes no account options`);
    const kind =
      native?.kind ??
      (agentProvider(input.provider) !== undefined
        ? "acp"
        : input.provider === "anthropic"
          ? "messages"
          : input.provider === "openai-codex"
            ? "responses"
            : NATIVE_KINDS.includes(input.provider)
              ? input.provider
              : "chat-completions");
    let optionsJson = input.optionsJson || undefined;
    if (input.provider === "openrouter") {
      try {
        optionsJson = openrouterOptionsJson(input.optionsJson);
      } catch {
        throw new Error("Invalid OpenRouter routing options");
      }
    }
    if (native !== undefined) {
      try {
        optionsJson = nativeOptionsJson(native, optionsJson);
      } catch (error) {
        if (error instanceof SyntaxError)
          throw new Error("Provider options must be valid JSON", { cause: error });
        throw error;
      }
    } else if (!optionsJson && (kind === "messages" || kind === "generate-content"))
      optionsJson = JSON.stringify({ [kind]: { maxOutputTokens: 4096 } });
    if (descriptor?.accountOptions !== undefined) {
      const custom = descriptor.accountOptions(splitRouteOptions(optionsJson).route, keyed);
      const route = Object.keys(custom.route).length === 0 ? {} : { route: custom.route };
      optionsJson = JSON.stringify({ "chat-completions": custom.options, ...route });
    } else if (kind === "chat-completions" && remoteLocalEndpoint(optionsJson)) {
      throw new Error(
        `${descriptor?.label ?? input.provider} is loopback only; use the custom endpoint provider for a remote host`,
      );
    }
    if (!optionsJson && kind === "chat-completions") {
      if (descriptor !== undefined && descriptor.options === null)
        throw new Error(
          `${descriptor.label} needs account settings: ${descriptor.requires.join(", ")}`,
        );
      const defaults: ChatCompletionsOptions = descriptor?.options ?? {
        service: input.provider as ChatCompletionsService,
      };
      optionsJson = JSON.stringify({
        "chat-completions":
          keyed || defaults.local === undefined
            ? defaults
            : { ...defaults, local: { ...defaults.local, keyed: false } },
      });
    }
    if (
      kind === "chat-completions" &&
      descriptor?.options &&
      optionsJson !== undefined &&
      Object.keys(hostTransport(input.provider)?.routeSettings ?? {}).length > 0
    ) {
      // A host with account settings takes them under `route`; the dialect's own options are the descriptor's.
      const given = parseJsonObject(optionsJson, "account options");
      if (!Object.hasOwn(given, "chat-completions")) {
        given["chat-completions"] = descriptor.options;
        optionsJson = JSON.stringify(given);
      }
    }
    const binding = {
      provider: input.provider,
      accountId: input.accountId,
      model,
      kind,
      ...(optionsJson === undefined ? {} : { optionsJson }),
    };
    this.provider({
      id: "credential-validation",
      revision: "validation",
      binding,
      secret: { type: "api-key", apiKey: randomUUID() },
    });
    return binding;
  }
  /**
   * Save a pasted API key, or a cloud credential JSON for the Bedrock/Vertex/Azure kinds. An empty
   * text takes the provider's environment variable, or makes a keyless local account.
   */
  saveCredential(input: AccountInput, text: string): CredentialRecord {
    const agentLabel = agentProvider(input.provider)?.label;
    if (agentLabel !== undefined)
      throw new Error(`${agentLabel} signs in inside its own agent; it takes no pasted key`);
    const descriptor = chatProvider(input.provider) ?? nativeProvider(input.provider);
    if (descriptor?.auth.key === "login")
      throw new Error(`${descriptor.label} signs in through the browser; it takes no pasted key`);
    if (descriptor?.auth.key === "cloud" && text === "")
      throw new Error(`${descriptor.label} needs a cloud credential`);
    const key =
      text === "" && descriptor !== undefined
        ? (descriptor.auth.envKeys.map((name) => this.env[name]).find((value) => value) ?? "")
        : text === ""
          ? (HAND_WRITTEN_ENTRIES.find((entry) => entry.id === input.provider)
              ?.envKeys.map((name) => this.env[name])
              .find((value) => value) ?? "")
          : text;
    const binding = this.binding(input, key !== "");
    if (descriptor !== undefined && isKeyless(binding) !== (key === ""))
      throw new Error(
        key === ""
          ? `${descriptor.label} needs an API key: paste one or set ${descriptor.auth.envKeys.join(" or ")}`
          : `${descriptor.label} does not take an API key`,
      );
    const secret = isKeyless(binding)
      ? { type: "api-key" as const, apiKey: randomUUID() }
      : (parseCloudCredential(binding.kind, key) ?? { type: "api-key" as const, apiKey: key });
    if (descriptor?.auth.key === "cloud" && cloudOf(secret) === undefined)
      throw new Error(`${descriptor.label} needs a cloud credential, not an API key`);
    assertCloudBinding(binding, secret, splitCloudOptions(binding.optionsJson).vertex);
    return this.auth.store.save(binding, secret);
  }
  /** Checks a pasted key with its provider before storing; an unchosen model takes any name. */
  verifyKey(input: AccountInput, text: string, signal?: AbortSignal) {
    const binding = this.binding({ ...input, model: input.model || "unchosen" }, true);
    return checkProviderKey(this.fetcher, binding, text, signal);
  }
  /** Called with each changed limits record; the runtime pauses on `blockedUntil` and resumes after. */
  onLimits(listener: (event: ProviderLimitsEvent) => void): () => void {
    this.limitListeners.add(listener);
    return () => this.limitListeners.delete(listener);
  }
  private observe(limits: ProviderLimits | undefined): void {
    if (!limits) return;
    this.pause.observe(limits);
    const key = `${limits.provider}\u0000${limits.accountId}`;
    const fingerprint = JSON.stringify({ ...limits, observedAt: "" });
    if (this.latestLimits.get(key) === fingerprint) return;
    this.latestLimits.set(key, fingerprint);
    for (const listener of this.limitListeners) listener({ type: "provider.limits", limits });
  }
  /** One authenticated GET; an expired OAuth token is refreshed and the call repeated once. */
  private async probe(
    id: string,
    signal: AbortSignal | undefined,
    build: (
      record: CredentialRecord,
      token: string,
    ) => { url: string; headers: Record<string, string>; maxBytes?: number },
  ): Promise<{ json: unknown; record: CredentialRecord }> {
    let record = await this.auth.credential(id);
    for (let attempt = 0; ; attempt++) {
      const token = bearerToken(record.secret);
      if (token === undefined) throw new ProviderProbeError("auth");
      const request = build(record, token);
      try {
        const { json } = await probeJson(this.fetcher, request.url, { ...request, signal });
        return { json, record };
      } catch (error) {
        if (
          attempt > 0 ||
          !(error instanceof ProviderProbeError) ||
          error.kind !== "auth" ||
          record.secret.type !== "oauth"
        )
          throw error;
        record = await this.auth.credential(id, token);
      }
    }
  }
  /** Fetches the provider's own usage/limit document for one account and publishes it. */
  async limits(id: string, signal?: AbortSignal): Promise<ProviderLimits | undefined> {
    const { provider, accountId } = this.auth.store.get(id).binding;
    const context = () => ({ accountId, now: Date.now() });
    let limits: ProviderLimits | undefined;
    if (provider === "anthropic")
      limits = parseAnthropicUsage(
        (await this.probe(id, signal, (_, token) => anthropicUsageRequest(token))).json,
        context(),
      );
    else if (provider === "openai-codex")
      limits = parseCodexUsage(
        (
          await this.probe(id, signal, (record, token) =>
            codexUsageRequest(token, record.binding.accountId),
          )
        ).json,
        context(),
      );
    else if (provider === "openrouter")
      limits = parseOpenRouterKey(
        (await this.probe(id, signal, (_, key) => openrouterKeyRequest(key))).json,
        context(),
      );
    else {
      const plan = planUsage(provider);
      if (!plan) return undefined;
      limits = plan.parse(
        (await this.probe(id, signal, (record, token) => plan.request(token, record.binding))).json,
        { ...context(), provider },
      );
    }
    if (!limits) throw new ProviderProbeError("malformed");
    this.observe(limits);
    return limits;
  }
  /** Provider ids the person turned off: none of their models is listed and none is asked for. */
  disabledProviders: ReadonlySet<string> = new Set();
  /** Largest context window each listed model reported, by model id. */
  private readonly windows = new Map<string, number>();
  private readonly imageModels = new Set<string>();
  private readonly live = new Set<string>();
  /** What each listed model offers once merged and cut to its dialect, by provider and model id. */
  private readonly reasoning = new Map<string, ModelReasoning | null>();
  /** Where model lists beyond the provider's own come from; none by default. */
  modelSources: readonly ModelSource[] = DEFAULT_MODEL_SOURCES;
  /** Offline mode: catalogs answer from their cache and no request is made. */
  offline = false;
  readonly catalogs: ModelCatalogs;
  readonly routerListings: OpenRouterListings;
  /** The credential ids whose provider is turned off. */
  disabledCredentials(): ReadonlySet<string> {
    return this.disabledProviders.size === 0
      ? new Set()
      : new Set(
          this.auth.store
            .identities()
            .filter(({ binding }) => this.disabledProviders.has(binding.provider))
            .map(({ id }) => id),
        );
  }
  isDisabled(credentialId: string): boolean {
    return this.disabledCredentials().has(credentialId);
  }
  /** The largest window the provider reported for `model`, once it has been listed. */
  supportedWindow(model: string): number | undefined {
    return this.windows.get(model);
  }
  /** Whether a listing said `model` reads images; unlisted or unstated models are not assumed to. */
  readsImages(model: string): boolean {
    return this.imageModels.has(model);
  }
  /** Whether the account's last listing came from the provider itself, not a declared fallback. */
  listedByProvider(id: string): boolean {
    return this.live.has(id);
  }
  /** Models this account can select, with capabilities; `source` says whether the provider listed them. */
  async models(id: string, signal?: AbortSignal): Promise<ProviderModelInfo[]> {
    if (this.isDisabled(id)) return [];
    const { provider } = this.auth.store.get(id).binding;
    const target = modelTarget(provider);
    let listed: ProviderModelInfo[] | undefined;
    try {
      listed = await this.discoverModels(id, signal);
    } catch (error) {
      // A slow host still runs its bound model: what the catalogs know of it stays cached.
      if (target !== undefined && error instanceof ProviderProbeError && error.kind === "timeout")
        this.remember(provider, await catalogued(this, provider, target, undefined, signal));
      throw error;
    }
    const models =
      target === undefined
        ? (listed ?? [])
        : await catalogued(this, provider, target, listed, signal);
    this.remember(provider, models);
    return models;
  }
  private remember(provider: string, models: readonly ProviderModelInfo[]): void {
    for (const { id: model, contextWindow, vision, reasoning } of models) {
      this.reasoning.set(`${provider}\0${model}`, reasoning);
      if (contextWindow !== null) this.windows.set(model, contextWindow);
      if (vision === true) this.imageModels.add(model);
    }
  }
  private async discoverModels(
    id: string,
    signal?: AbortSignal,
  ): Promise<ProviderModelInfo[] | undefined> {
    const { provider } = this.auth.store.get(id).binding;
    this.live.delete(id);
    if (provider === "anthropic") {
      try {
        const models = requireModels(
          (await this.probe(id, signal, (_, token) => anthropicModelsRequest(token))).json,
          parseAnthropicModels,
        );
        this.live.add(id);
        return models;
      } catch (error) {
        const kind = error instanceof ProviderProbeError ? error.kind : undefined;
        if (kind === undefined || ["auth", "cancelled", "rate-limit", "payment"].includes(kind))
          throw error;
        return undefined;
      }
    }
    if (provider === "openai-codex") {
      const models = requireModels(
        (
          await this.probe(id, signal, (record, token) =>
            codexModelsRequest(token, record.binding.accountId),
          )
        ).json,
        parseCodexModels,
      );
      this.live.add(id);
      return models;
    }
    if (provider === "openrouter")
      return this.routerListings.models(
        id,
        signal,
        async () => (await this.probe(id, signal, (_, key) => openrouterModelsRequest(key))).json,
      );
    if (agentProvider(provider) !== undefined) {
      const listed = await this.agent(provider).runtime.models(this.workspaceDirectory, signal);
      return listed.models.map(
        (model): ProviderModelInfo => ({
          id: model.id,
          name: model.name,
          contextWindow: null,
          maxOutputTokens: null,
          tools: null,
          vision: null,
          reasoning: null,
          pricing: null,
          source: "provider-list",
        }),
      );
    }
    const host = await listHostModels(this.auth, this.fetcher, id, provider, signal);
    if (host !== undefined) {
      if (host.live) this.live.add(id);
      return host.models;
    }
    throw new Error("Model listing is not available for this provider");
  }
  /**
   * Bind the credential `id` to one more model, keeping the stored secret. The references name the
   * new binding, ready for `selectProviderBinding`; an unsupported model id is refused.
   */
  useModel(id: string, model: string): { credentialReference: string; modelReference: string } {
    const { binding, secret } = this.auth.store.get(id);
    const next = this.binding(
      {
        provider: binding.provider,
        accountId: binding.accountId,
        model,
        optionsJson: binding.optionsJson ?? "",
      },
      !isKeyless(binding),
    );
    const record = this.auth.store.save(next, secret);
    return { credentialReference: record.id, modelReference: accountModelReference(record) };
  }
  providers(): PrivateRuntimeProvider[] {
    return this.auth.store.records().map((record) => this.provider(record));
  }
  references(): { credentialReference: string; modelReference: string }[] {
    return this.auth.store.identities().map((identity) => ({
      credentialReference: identity.id,
      modelReference: accountModelReference(identity),
    }));
  }
  /** Hands the dialect's request to the host's own wire; credentials it derives are protected too. */
  private hostSend(
    host: HostTransport,
    binding: CredentialBinding,
    settings: RouteSettings,
    token: string,
    protectedValues: string[],
    secrets: Set<string>,
    request: HostRequest,
  ): Promise<Response> {
    return host.send(request, {
      fetcher: this.fetcher,
      token,
      binding,
      settings,
      now: Date.now,
      protect: (value) => {
        protectedValues.push(value);
        secrets.add(value);
        secrets.add(JSON.stringify(value).slice(1, -1));
      },
    });
  }
  provider(record: CredentialRecord): PrivateRuntimeProvider {
    const { binding, id } = record;
    if (agentProvider(binding.provider) !== undefined)
      return Object.freeze({
        kind: "acp" as const,
        label: `${binding.provider} · subscription`,
        credentialReference: id,
        modelReference: accountModelReference(record),
        selection: Object.freeze({
          accountId: binding.accountId,
          apiKey: bearerToken(record.secret) ?? "",
          model: binding.model,
        }),
        agent: this.agent(binding.provider).runtime,
        fetcher: this.fetcher,
      });
    // A nonsecret transport marker lets existing adapters retain their request validation.
    const marker = `sypi-transport-${id}-${randomUUID()}`;
    const secrets = new Set<string>();
    const remember = (credential: CredentialRecord) => {
      for (const secret of secretValues(credential.secret)) {
        secrets.add(secret);
        secrets.add(JSON.stringify(secret).slice(1, -1));
      }
    };
    remember(record);
    registerTransportSecrets(marker, secrets);
    const args = [
      "--provider-kind",
      binding.kind,
      "--provider-account",
      binding.accountId,
      "--provider-model",
      binding.model,
      "--provider-credential-reference",
      id,
      "--provider-model-reference",
      accountModelReference(record),
      "--provider-label",
      `${binding.provider} · ${record.secret.type === "oauth" ? "subscription" : "API billing"}`,
      ...(isKeyless(binding) ? [] : ["--provider-key-env", "SYPI_ACCOUNT_KEY"]),
    ];
    const native = nativeProvider(binding.provider);
    const split = splitRouteOptions(binding.optionsJson);
    const host = hostTransport(binding.provider);
    const routeSettings = captureRouteSettings(
      native ?? host ?? { label: binding.provider, routeSettings: {} },
      split.route,
    );
    const { providerOptionsJson } = splitCloudOptions(split.rest);
    if (providerOptionsJson !== undefined) args.push("--provider-options", providerOptionsJson);
    let subscriptionUsage: SubscriptionUsage | undefined;
    const label = (chatProvider(binding.provider) ?? native ?? host)?.label ?? binding.provider;
    const transport: typeof fetch = async (input, init) => {
      await this.pause.gate(
        binding.provider,
        binding.accountId,
        init?.signal ?? (input instanceof Request ? input.signal : undefined),
      );
      const captured = await this.auth.credential(id);
      const token = bearerToken(captured.secret);
      const send = async (credential: CredentialRecord) => {
        remember(credential);
        if (this.auth.store.get(id).revision !== credential.revision)
          throw new Error("Credential changed before provider send; request refused");
        const headers = new Headers(init?.headers);
        let destination = input;
        let body = init?.body;
        let secret = bearerToken(credential.secret);
        let protectedValues: string[];
        let advertised = false;
        let muse: ReadonlySet<string> = new Set();
        let touch = false;
        if (secret === undefined) {
          if (cloudOf(credential.secret) === undefined)
            throw new Error("Credential type is not supported by this provider");
          const url = input instanceof Request ? input.url : String(input);
          const authenticated = await authenticateCloudRequest(
            this.cloud,
            credential.secret,
            binding,
            {
              url,
              method: init?.method ?? (input instanceof Request ? input.method : "GET"),
              headers,
              body,
            },
            new Date(),
          );
          destination = authenticated.url;
          protectedValues = authenticated.secrets;
          for (const value of protectedValues) {
            secrets.add(value);
            secrets.add(JSON.stringify(value).slice(1, -1));
          }
        } else {
          for (const [key, value] of headers)
            if (value.includes(marker)) headers.set(key, value.replaceAll(marker, secret));
          protectedValues = [secret];
          if (native !== undefined && credential.secret.type !== "oauth") {
            const routed = {
              url: input instanceof Request ? input.url : String(input),
              headers,
              body,
            };
            applyNativeRoute(native, routeSettings, routed, secret);
            destination = routed.url;
            body = routed.body;
          }
          // Hosts that gate on client identity get it on every request, whatever the credential.
          for (const [key, value] of Object.entries(
            chatProvider(binding.provider)?.headers?.(binding.accountId) ?? {},
          ))
            headers.set(key, value);
          if (credential.secret.type === "oauth") {
            secret = credential.secret.accessToken;
            protectedValues.push(credential.secret.refreshToken);
            headers.delete("x-api-key");
            headers.set("Authorization", `Bearer ${secret}`);
            if (binding.provider === "anthropic") {
              const requested = new URL(input instanceof Request ? input.url : input);
              const upload = requested.href === FILES_ENDPOINT;
              touch = requested.href === CACHE_TOUCH_ENDPOINT;
              if (!upload && !touch && requested.href !== anthropicSubscription.adapterEndpoint)
                throw new Error(
                  "Subscription model listing is unavailable; select an entitled model explicitly",
                );
              destination = touch
                ? CACHE_TOUCH_ENDPOINT
                : upload
                  ? FILES_ENDPOINT
                  : anthropicSubscription.inference;
              // An image upload, or a message that cites an uploaded image, adds the Files beta to the plan's own.
              const betas = headers.get("anthropic-beta");
              for (const [key, value] of Object.entries(anthropicSubscription.headers))
                headers.set(key, value);
              if (betas !== null)
                headers.set(
                  "anthropic-beta",
                  `${anthropicSubscription.headers["anthropic-beta"]},${betas}`,
                );
              if (!upload && !touch) body = anthropicSubscriptionBody(body);
              // A 1h-cache request (or a touch) gets the keepalive beta only while keepalive is on.
              if (!upload) advertised = keepaliveRequest(headers, body, touch);
            } else if (binding.provider === "muse-code") {
              ({ body, prefixed: muse } = museCodeRequest(headers, body, this.museStore));
            } else if (binding.provider === "openai-codex") {
              const requested = new URL(input instanceof Request ? input.url : input);
              if (requested.href !== openaiSubscription.adapterEndpoint)
                throw new Error(
                  "Subscription model listing is unavailable; select an entitled model explicitly",
                );
              destination = openaiSubscription.inference;
              headers.set(openaiSubscription.accountHeader, credential.binding.accountId);
              for (const [key, value] of Object.entries(openaiSubscription.headers))
                headers.set(key, value);
              if (typeof body === "string") {
                const parsed = parseJsonObject(body, "subscription request body");
                parsed["store"] = false;
                // The plan endpoint takes no retention or tier; the API's fields would be refused.
                delete parsed["prompt_cache_retention"];
                delete parsed["service_tier"];
                parsed["instructions"] ??= "";
                body = JSON.stringify(parsed);
              }
            }
          }
        }
        try {
          const response =
            host !== undefined && secret !== undefined
              ? await this.hostSend(
                  host,
                  binding,
                  routeSettings,
                  secret,
                  protectedValues,
                  secrets,
                  {
                    url: destination instanceof Request ? destination.url : String(destination),
                    method: init?.method ?? "POST",
                    headers,
                    body,
                    signal: init?.signal,
                  },
                )
              : await this.sockets.fetch(
                  socketTarget(binding, credential, destination),
                  this.fetcher,
                )(destination, {
                  ...init,
                  ...(body === undefined ? {} : { body }),
                  headers,
                  redirect: "error",
                });
          const protectedResponse = museCodeResponse(
            protectResponse(response, protectedValues),
            muse,
          );
          // A touch's reply is judged by the keepalive alone: it never pauses or degrades the account.
          if (touch) return protectedResponse;
          // The plan endpoint streams events without naming the media type the request asked for.
          if (
            binding.provider === "openai-codex" &&
            protectedResponse.ok &&
            !protectedResponse.headers.has("content-type")
          )
            protectedResponse.headers.set("content-type", "text/event-stream");
          if (credential.secret.type === "oauth")
            subscriptionUsage = readSubscriptionUsage(binding.provider, protectedResponse.headers);
          if (credential.secret.type === "oauth" || protectedResponse.status === 429)
            this.observe(
              limitsFromHeaders({
                provider: binding.provider,
                accountId: binding.accountId,
                headers: protectedResponse.headers,
                status: protectedResponse.status,
                now: Date.now(),
                billing: credential.secret.type === "oauth" ? "subscription" : "API billing",
                unstatedWaitMs: () =>
                  this.pause.unstatedWaitMs(binding.provider, binding.accountId),
              }),
            );
          if (protectedResponse.ok) this.pause.succeeded(binding.provider, binding.accountId);
          if (advertised && protectedResponse.ok)
            keepaliveObserve(protectedResponse.headers, transport);
          return protectedResponse;
        } catch (error) {
          throw transportFailure(error, label);
        }
      };
      const response = await send(captured);
      if (response.status !== 401) return response;
      const cloud = cloudOf(captured.secret);
      if (token !== undefined && captured.secret.type === "oauth") {
        await response.body?.cancel();
        return send(await this.auth.credential(id, token));
      }
      if (cloud === "vertex" || cloud === "entra") {
        // A cached cloud bearer may have been revoked early: exchange once more, then give up.
        await response.body?.cancel();
        this.cloud.invalidate(captured.secret);
        return send(captured);
      }
      return response;
    };
    if (binding.provider === "anthropic") uploadScopes.set(transport, `${id}@${record.revision}`);
    const env = { SYPI_ACCOUNT_KEY: marker };
    const { provider } = createHeadlessProviderBindings(args, env, transport);
    if (!provider) throw new Error("Provider binding unavailable");
    if (
      provider.kind === "chat-completions" &&
      (provider.service ?? "openai") !== expectedService(binding.provider)
    )
      throw new Error("Provider service conflicts with account provider");
    if (native !== undefined && provider.kind !== native.kind)
      throw new Error("Provider kind conflicts with account provider");
    return {
      ...provider,
      providerId: binding.provider,
      modelReasoning: (model) => this.reasoning.get(`${binding.provider}\0${model}`),
      subscriptionUsage: () => subscriptionUsage,
    };
  }
}

/**
 * Names why a send failed from error names and codes only, never their text, which may carry
 * request details. The first code in the cause chain is kept: the retry layer tells a reset by it,
 * and a connection that was never made marks a request the provider never saw.
 */
function transportFailure(error: unknown, provider: string): Error {
  let code: string | undefined;
  let proxy: ProxyConnectError | undefined;
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const own = (cause as { code?: unknown }).code;
    if (code === undefined && typeof own === "string" && /^\w{1,64}$/u.test(own)) code = own;
    proxy ??= cause instanceof ProxyConnectError ? cause : undefined;
  }
  const name = error instanceof Error && /^\w{1,64}$/u.test(error.name) ? error.name : "";
  const why = [name, code].filter(Boolean).join(" ");
  const via = proxy === undefined ? "" : ` through proxy ${proxy.host}`;
  const unreached = unreachedReason(code) ?? (proxy && `${code ?? "proxy"} not reachable`);
  const failure = new Error(
    unreached === undefined
      ? `Provider transport failed${why === "" ? "" : ` (${why})`}`
      : `Could not reach ${provider}${via}: ${unreached}`,
  );
  return code === undefined ? failure : Object.assign(failure, { code });
}

function requireModels(
  json: unknown,
  parse: (value: unknown) => ProviderModelInfo[] | undefined,
): ProviderModelInfo[] {
  const models = parse(json);
  if (!models) throw new ProviderProbeError("malformed");
  return models;
}

/** Keep token bytes out of adapter projections, even across split stream chunks. */
function protectResponse(response: Response, secrets: string[]): Response {
  const patterns = secrets
    .flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)])
    .map((value) => Buffer.from(value));
  const retained = Math.max(...patterns.map((value) => value.length)) - 1;
  const headers = new Headers(response.headers);
  for (const [name, value] of headers)
    if (secrets.some((secret) => value.includes(secret))) headers.delete(name);
  let pending = Buffer.alloc(0);
  const guard = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending = Buffer.concat([pending, chunk]);
      if (patterns.some((pattern) => pending.includes(pattern)))
        throw new Error("Provider reflected credential bytes");
      const count = pending.length - retained;
      if (count > 0) {
        controller.enqueue(pending.subarray(0, count));
        pending = pending.subarray(count);
      }
    },
    flush(controller) {
      if (pending.length) controller.enqueue(pending);
    },
  });
  return new Response(response.body?.pipeThrough(guard) ?? null, {
    status: response.status,
    headers,
  });
}

function accountModelReference(identity: CredentialIdentity): string {
  return `${identity.id}:${createHash("sha256").update(JSON.stringify(identity.binding)).digest("hex").slice(0, 24)}`;
}
