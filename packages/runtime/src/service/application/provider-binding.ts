import { withSessionModel, type SessionModel } from "../../sessions/session-state.ts";
import { EffectRefusal } from "../../plugins/effects.ts";
import { captureChatCompletionsOptions } from "../../providers/_dialects/chat-completions-options.ts";
import { validateChatCompletionsOptionsForModel } from "../../providers/_dialects/chat-completions-models.ts";
import { withModelControls, providerFamily } from "../../providers/_shared/model-controls.ts";
import type { ChildRoleBinding } from "../../../../protocol/src/child-work-contract.ts";
import { parseRoleSetting, type ModelRoles } from "../../profiles/model-roles.ts";
import { modelContextLimits } from "../../context/capacity.ts";
import { contextSettings } from "../../profiles/context-settings.ts";
import type { ResolvedProfile } from "../../profiles/resolve.ts";
import { captureFileToolDescriptions } from "../../context/tool-descriptions.ts";
import {
  captureAzureResponsesResourceHost,
  captureMetaResponsesOptions,
} from "../../providers/_dialects/responses.ts";
import { reflectsSelectedCredential } from "../../providers/_shared/safe-progress.ts";
import {
  isDisplayableProviderModelIdentifier,
  type PrivateNextDestination,
} from "../../../../protocol/src/provider-destination.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import type { ProfileDraftCatalog } from "../../profiles/drafts.ts";
import type { PrivateRuntimeProvider, PrivateRuntimeProviderBindingSummary } from "./types.ts";
import { identifier, digest } from "./rpc-frames.ts";
import type { askSide } from "../side-question.ts";
import type { ClientTurnProvider } from "../../sessions/client-turn-peer.ts";
import {
  validateModelControls,
  type ModelControls,
} from "../../../../protocol/src/model-controls.ts";

export function captureProvider(
  provider: PrivateRuntimeProvider | undefined,
): PrivateRuntimeProvider | undefined {
  if (provider === undefined) return undefined;
  if (
    !identifier(provider.label) ||
    !identifier(provider.credentialReference) ||
    !identifier(provider.modelReference)
  ) {
    throw new TypeError("private runtime provider binding metadata is invalid");
  }

  const rawMetaOptions: unknown = Reflect.get(provider.selection, "metaOptions");
  const metaOptions = captureMetaResponsesOptions(rawMetaOptions);
  const rawAzureResourceHost: unknown = Reflect.get(provider.selection, "azureResourceHost");
  const azureResourceHost =
    rawAzureResourceHost === undefined
      ? undefined
      : captureAzureResponsesResourceHost(rawAzureResourceHost);
  if (
    azureResourceHost !== undefined &&
    reflectsSelectedCredential(azureResourceHost, provider.selection.apiKey)
  ) {
    throw new TypeError("Azure Responses resource host must not contain credential bytes");
  }
  const selection = Object.freeze({
    ...provider.selection,
    ...(metaOptions === undefined ? {} : { metaOptions }),
    ...(azureResourceHost === undefined ? {} : { azureResourceHost }),
  });
  const anonymousLocal =
    provider.kind === "chat-completions" &&
    provider.service === "local" &&
    provider.local?.keyed !== true;
  const base = {
    label: provider.label,
    credentialReference: provider.credentialReference,
    modelReference: provider.modelReference,
    selection,
    fetcher: provider.fetcher,
    ...(provider.subscriptionUsage ? { subscriptionUsage: provider.subscriptionUsage } : {}),
    ...(provider.modelReasoning ? { modelReasoning: provider.modelReasoning } : {}),
    contextLimits: modelContextLimits(provider.contextLimits),
    toolDescriptions: captureFileToolDescriptions(
      provider.toolDescriptions,
      anonymousLocal && selection.apiKey === "" ? "\0" : selection.apiKey,
    ),
  };
  const responsesService: unknown = Reflect.get(selection, "service");
  if (
    responsesService !== undefined &&
    responsesService !== "openai" &&
    responsesService !== "xai" &&
    responsesService !== "meta" &&
    responsesService !== "azure"
  ) {
    throw new TypeError("private Responses service selection is unsupported");
  }
  if (rawMetaOptions !== undefined && responsesService !== "meta") {
    throw new TypeError("Meta Responses options require the Meta service");
  }
  const kind: unknown = Reflect.get(provider, "kind");
  if (rawAzureResourceHost !== undefined && kind !== "azure-responses") {
    throw new TypeError("Azure Responses resource host requires its distinct provider kind");
  }
  if (
    kind !== "chat-completions" &&
    (Reflect.has(provider, "service") ||
      Reflect.has(provider, "thinking") ||
      Reflect.has(provider, "cerebras") ||
      Reflect.has(provider, "groq") ||
      Reflect.has(provider, "fireworks") ||
      Reflect.has(provider, "local") ||
      Reflect.has(provider, "openrouter") ||
      Reflect.has(provider, "venice") ||
      Reflect.has(provider, "coreweave") ||
      Reflect.has(provider, "novita") ||
      Reflect.has(provider, "moonshot"))
  ) {
    throw new TypeError("chat completions settings require the chat-completions provider kind");
  }
  if (kind === undefined) {
    if (responsesService === "xai" || responsesService === "meta" || responsesService === "azure") {
      throw new TypeError("alternate Responses services require an explicit provider kind");
    }
    return Object.freeze(base);
  }
  if (kind === "responses") {
    if (responsesService === "xai" || responsesService === "meta" || responsesService === "azure") {
      throw new TypeError("alternate Responses services require their distinct provider kind");
    }
    return Object.freeze({ ...base, kind });
  }
  if (kind === "xai-responses") {
    if (responsesService !== "xai") {
      throw new TypeError("xAI Responses requires its fixed service selection");
    }
    return Object.freeze({ ...base, kind });
  }
  if (kind === "meta-responses") {
    if (responsesService !== "meta") {
      throw new TypeError("Meta Responses requires its fixed service selection");
    }
    return Object.freeze({ ...base, kind });
  }
  if (kind === "azure-responses") {
    if (responsesService !== "azure" || azureResourceHost === undefined) {
      throw new TypeError("Azure Responses requires its fixed service and resource host");
    }
    return Object.freeze({ ...base, kind });
  }
  if (kind === "messages" || kind === "generate-content" || kind === "bedrock-converse") {
    const maxOutputTokens: unknown = Reflect.get(provider, "maxOutputTokens");
    if (
      typeof maxOutputTokens !== "number" ||
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens < 1
    ) {
      throw new TypeError("native provider requires a positive safe output token limit");
    }
    return Object.freeze({ ...base, kind, maxOutputTokens }) as PrivateRuntimeProvider;
  }
  if (kind === "acp") {
    const agentProvider = provider as Extract<PrivateRuntimeProvider, { readonly kind: "acp" }>;
    return Object.freeze({ ...base, kind, agent: agentProvider.agent });
  }
  if (kind === "chat-completions") {
    const chatProvider = provider as Extract<
      PrivateRuntimeProvider,
      { readonly kind: "chat-completions" }
    >;
    const settings = captureChatCompletionsOptions(
      {
        ...(chatProvider.service === undefined ? {} : { service: chatProvider.service }),
        ...(chatProvider.local === undefined ? {} : { local: chatProvider.local }),
        ...(chatProvider.thinking === undefined ? {} : { thinking: chatProvider.thinking }),
        ...(chatProvider.cerebras === undefined ? {} : { cerebras: chatProvider.cerebras }),
        ...(chatProvider.groq === undefined ? {} : { groq: chatProvider.groq }),
        ...(chatProvider.fireworks === undefined ? {} : { fireworks: chatProvider.fireworks }),
        ...(chatProvider.openrouter === undefined ? {} : { openrouter: chatProvider.openrouter }),
        ...(chatProvider.venice === undefined ? {} : { venice: chatProvider.venice }),
        ...(chatProvider.coreweave === undefined ? {} : { coreweave: chatProvider.coreweave }),
        ...(chatProvider.novita === undefined ? {} : { novita: chatProvider.novita }),
        ...(chatProvider.moonshot === undefined ? {} : { moonshot: chatProvider.moonshot }),
      },
      selection.model,
    );
    const keyless = settings.service === "local" && settings.local.keyed !== true;
    if (keyless ? selection.apiKey !== "" : selection.apiKey === "") {
      throw new TypeError(
        keyless
          ? "local Chat Completions must not use an API key"
          : "only local Chat Completions may omit an API key",
      );
    }
    validateChatCompletionsOptionsForModel(selection.model, settings);
    return Object.freeze({ ...base, kind, ...settings });
  }
  throw new TypeError("private runtime provider kind is unsupported");
}

export function defaultBindings(providers: readonly PrivateRuntimeProvider[]) {
  const credential = new Set<string>();
  const model = new Set<string>();
  for (const provider of providers) {
    credential.add(provider.credentialReference);
    model.add(provider.modelReference);
  }
  return { credential, model };
}

export function assertUniqueProviderBindings(providers: readonly PrivateRuntimeProvider[]): void {
  const pairs = new Set<string>();
  for (const provider of providers) {
    const pair = JSON.stringify([provider.credentialReference, provider.modelReference]);
    if (pairs.has(pair))
      throw new TypeError("private runtime provider auth reference pairs must be unique");
    pairs.add(pair);
  }
}

export function assertProviderMetadataSecretFree(
  providers: readonly PrivateRuntimeProvider[],
): void {
  const apiKeys = providers
    .map((provider) => provider.selection.apiKey)
    .filter((key) => key.length > 0);
  for (const provider of providers) {
    const metadata = [
      provider.label,
      provider.credentialReference,
      provider.modelReference,
      provider.contextLimits?.source ?? "",
    ];
    const published = JSON.stringify(metadata);
    if (
      apiKeys.some(
        (apiKey) =>
          reflectsSelectedCredential(published, apiKey) ||
          metadata.some((value) => reflectsSelectedCredential(value, apiKey)),
      )
    )
      throw new TypeError("private runtime provider metadata must not contain credential bytes");
  }
}

export function providerBindingIdentity(provider: PrivateRuntimeProvider | undefined): string {
  if (!provider) return "unavailable";
  const selection = provider.selection;
  return digest(
    JSON.stringify([
      provider.kind ?? "responses",
      selection.accountId,
      selection.model,
      "service" in selection ? selection.service : null,
      "azureResourceHost" in selection ? selection.azureResourceHost : null,
      "region" in selection ? selection.region : null,
      provider.kind === "chat-completions" ? provider.service : null,
      provider.kind === "chat-completions" ? provider.local : null,
    ]),
  );
}

export function providerBindingFor(
  profile: ResolvedProfile,
  providers: readonly PrivateRuntimeProvider[],
): PrivateRuntimeProvider | undefined {
  if (profile.draftError) return undefined;
  const references = profile.sections.authReferences.values;
  const credentialReference = references["credentialReference"];
  const modelReference = references["modelReference"];
  if (typeof credentialReference !== "string" || typeof modelReference !== "string")
    return undefined;
  const selected = providerBindingForReferences(credentialReference, modelReference, providers);
  const choice = references["providerChoice"];
  if (choice !== undefined) {
    if (
      !isRecord(choice) ||
      (choice["kind"] !== "core" && choice["kind"] !== "extension") ||
      choice["bindingId"] !== providerBindingIdentity(selected)
    )
      return undefined;
  }
  if (!selected || references["modelControls"] === undefined) return selected;
  if (typeof references["modelControls"] !== "string") throw new Error("Invalid model controls");
  return withModelControls(selected, JSON.parse(references["modelControls"]));
}

/** The roles an admitted profile snapshot binds; never another profile's or window's. */
export function rolesOf(profile: ResolvedProfile): ModelRoles {
  return parseRoleSetting(contextSettings(profile.sections.context.values).modelRoles) ?? {};
}

export function providerBindingForReferences(
  credentialReference: string,
  modelReference: string,
  providers: readonly PrivateRuntimeProvider[],
): PrivateRuntimeProvider | undefined {
  return providers.find(
    (provider) =>
      provider.credentialReference === credentialReference &&
      provider.modelReference === modelReference,
  );
}

export function optionalModel(binding: PrivateRuntimeProvider | undefined): { model?: string } {
  return binding === undefined ? {} : { model: binding.selection.model };
}

export function bindingEffort(binding: PrivateRuntimeProvider): string | undefined {
  let effort: unknown;
  if (binding.kind === "meta-responses") effort = binding.selection.metaOptions?.reasoning?.effort;
  else if (binding.kind === "chat-completions") {
    effort =
      binding.thinking?.effort ??
      binding.cerebras?.reasoningEffort ??
      binding.groq?.reasoningEffort ??
      binding.fireworks?.reasoningEffort ??
      binding.moonshot?.reasoningEffort;
  }
  return typeof effort === "string" ? effort : undefined;
}

export function assertChildProviderBinding(
  role: ChildRoleBinding,
  providers: readonly PrivateRuntimeProvider[],
): void {
  const binding = providerBindingForReferences(
    role.credentialReference,
    role.modelReference,
    providers,
  );
  if (!binding)
    throw new EffectRefusal("unavailable", "explicit child provider binding is unavailable");
  if (role.effort !== null && role.effort !== bindingEffort(binding))
    throw new EffectRefusal(
      "unavailable",
      "child effort is not supported by the explicit provider binding",
    );
}

export function providerBindingSummaries(
  providers: readonly PrivateRuntimeProvider[],
): readonly PrivateRuntimeProviderBindingSummary[] {
  return Object.freeze(
    providers.map((provider) => {
      const { label, credentialReference, modelReference, contextLimits } = provider;
      const subscriptionUsage = provider.subscriptionUsage?.();
      return Object.freeze({
        label,
        credentialReference,
        modelReference,
        contextLimits: modelContextLimits(contextLimits),
        family: providerFamily(provider),
        model: provider.selection.model,
        ...(subscriptionUsage ? { subscriptionUsage } : {}),
      });
    }),
  );
}

export function builtIn(provider: PrivateRuntimeProvider | undefined) {
  return {
    revision: "private-runtime-v1",
    sections: {
      authReferences: provider
        ? {
            credentialReference: provider.credentialReference,
            modelReference: provider.modelReference,
          }
        : {},
      appearance: { theme: "dark" },
      permissionRequests: {},
      pluginConfiguration: {},
    },
  };
}

type RuntimePeerSelection = ClientTurnProvider & { readonly provider: string };

export function selectionFor(provider: PrivateRuntimeProvider): RuntimePeerSelection;
export function selectionFor(
  provider: PrivateRuntimeProvider | undefined,
): RuntimePeerSelection | undefined;
export function selectionFor(
  provider: PrivateRuntimeProvider | undefined,
): RuntimePeerSelection | undefined {
  if (!provider) return undefined;
  switch (provider.kind) {
    case "acp":
      return { provider: "acp", selection: provider.selection, agent: provider.agent };
    case "messages":
      return {
        provider: "messages",
        selection: provider.selection,
        maxOutputTokens: provider.maxOutputTokens,
      };
    case "generate-content":
      return {
        provider: "generate-content",
        selection: provider.selection,
        maxOutputTokens: provider.maxOutputTokens,
      };
    case "bedrock-converse":
      return {
        provider: "bedrock-converse",
        selection: provider.selection,
        maxOutputTokens: provider.maxOutputTokens,
      };
    case "chat-completions":
      return {
        provider: "chat-completions",
        selection: provider.selection,
        service: provider.service ?? "openai",
        ...(provider.local === undefined ? {} : { local: provider.local }),
        ...(provider.thinking === undefined ? {} : { thinking: provider.thinking }),
        ...(provider.cerebras === undefined ? {} : { cerebras: provider.cerebras }),
        ...(provider.groq === undefined ? {} : { groq: provider.groq }),
        ...(provider.fireworks === undefined ? {} : { fireworks: provider.fireworks }),
        ...(provider.openrouter === undefined ? {} : { openrouter: provider.openrouter }),
        ...(provider.venice === undefined ? {} : { venice: provider.venice }),
        ...(provider.coreweave === undefined ? {} : { coreweave: provider.coreweave }),
        ...(provider.novita === undefined ? {} : { novita: provider.novita }),
        ...(provider.moonshot === undefined ? {} : { moonshot: provider.moonshot }),
      };
    default:
      return { provider: "responses", selection: provider.selection };
  }
}

/** What a tool-less side request sends to `provider`; undefined when its family cannot take one. */
export function sideTargetFor(provider: PrivateRuntimeProvider) {
  const peer = selectionFor(provider);
  if (
    provider.kind === "xai-responses" ||
    provider.kind === "meta-responses" ||
    provider.kind === "azure-responses" ||
    peer.provider === "acp"
  )
    return undefined;
  const { provider: family, selection, ...rest } = peer;
  return {
    provider: family,
    selection,
    fetcher: provider.fetcher,
    ...("maxOutputTokens" in rest ? { maxOutputTokens: rest.maxOutputTokens } : {}),
    ...(family === "chat-completions"
      ? { chat: rest as NonNullable<Parameters<typeof askSide>[0]["chat"]> }
      : {}),
  };
}

/** The controls `raw` asks for, or undefined when the model does not support them. */
export function checkedModelControls(
  binding: PrivateRuntimeProvider,
  raw: unknown,
): ModelControls | undefined {
  try {
    const controls = validateModelControls(
      providerFamily(binding),
      binding.selection.model,
      raw,
      binding.modelReasoning?.(binding.selection.model),
    );
    withModelControls(binding, controls);
    return controls;
  } catch {
    return undefined;
  }
}

export function nextMessageDestination(
  catalog: ProfileDraftCatalog,
  clientId: string,
  profileId: string,
  providers: readonly PrivateRuntimeProvider[],
  sessionModel?: SessionModel,
): PrivateNextDestination {
  const unavailable = (): PrivateNextDestination => ({ profileId, status: "unavailable" });
  const admission = catalog.admit(clientId, profileId);
  if (admission.status !== "admitted") return unavailable();
  const provider = providerBindingFor(
    withSessionModel(admission.snapshot.profile, sessionModel),
    providers,
  );
  const selection = selectionFor(provider);
  if (!selection) return unavailable();
  const model = selection.selection.model;
  if (!isDisplayableProviderModelIdentifier(model)) return { profileId, status: "unknown" };
  return {
    profileId,
    status: "configured",
    family: selection.provider,
    model,
  };
}
