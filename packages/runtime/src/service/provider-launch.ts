import {
  type CapturedChatCompletionsOptions,
  type ChatCompletionsOptions,
} from "../providers/_dialects/chat-completions-request.ts";
import {
  captureChatCompletionsOptions,
  text as captureProviderText,
} from "../providers/_dialects/chat-completions-options.ts";
import { validateChatCompletionsOptionsForModel } from "../providers/_dialects/chat-completions-models.ts";
import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";
import {
  captureAzureResponsesResourceHost,
  captureMetaResponsesOptions,
  type MetaResponsesOptions,
} from "../providers/_dialects/responses.ts";
import { parseControlFrame } from "../../../protocol/src/session-contract.ts";
import type { PrivateRuntimeProvider } from "./application.ts";

const MAX_PROVIDER_OPTIONS_BYTES = 16_384;
const PROVIDER_FIELDS = new Map<string, keyof ProviderLaunchGroup>([
  ["--provider-account", "accountId"],
  ["--provider-model", "model"],
  ["--provider-credential-reference", "credentialReference"],
  ["--provider-model-reference", "modelReference"],
  ["--provider-label", "label"],
  ["--provider-key-env", "keyEnvironmentVariable"],
  ["--provider-options", "optionsJson"],
]);

type ProviderKind =
  | "responses"
  | "xai-responses"
  | "meta-responses"
  | "azure-responses"
  | "messages"
  | "generate-content"
  | "chat-completions"
  | "bedrock-converse";

interface ProviderLaunchGroup {
  kind: string;
  accountId?: string;
  model?: string;
  credentialReference?: string;
  modelReference?: string;
  label?: string;
  keyEnvironmentVariable?: string;
  optionsJson?: string;
}

interface ProviderMetadata {
  readonly accountId: string;
  readonly model: string;
  readonly credentialReference: string;
  readonly modelReference: string;
  readonly label: string;
  readonly keyEnvironmentVariable?: string;
}

type ProviderConfiguration =
  | (ProviderMetadata & {
      readonly kind: "responses" | "xai-responses";
      readonly anonymousLocal: false;
    })
  | (ProviderMetadata & {
      readonly kind: "meta-responses";
      readonly anonymousLocal: false;
      readonly metaOptions?: MetaResponsesOptions;
    })
  | (ProviderMetadata & {
      readonly kind: "azure-responses";
      readonly anonymousLocal: false;
      readonly resourceHost: string;
    })
  | (ProviderMetadata & {
      readonly kind: "messages" | "generate-content";
      readonly anonymousLocal: false;
      readonly maxOutputTokens: number;
    })
  | (ProviderMetadata & {
      readonly kind: "bedrock-converse";
      readonly anonymousLocal: false;
      readonly region: string;
      readonly maxOutputTokens: number;
    })
  | (ProviderMetadata & {
      readonly kind: "chat-completions";
      readonly anonymousLocal: boolean;
      readonly chatOptions: CapturedChatCompletionsOptions;
    });

function argumentValue(args: readonly string[], index: number): string {
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error("provider launch option requires a value");
  }
  return value;
}

function providerKind(value: string): ProviderKind {
  switch (value) {
    case "responses":
    case "xai-responses":
    case "meta-responses":
    case "azure-responses":
    case "messages":
    case "generate-content":
    case "chat-completions":
    case "bedrock-converse":
      return value;
    default:
      throw new Error("--provider-kind is unsupported");
  }
}

function requiredField(
  group: ProviderLaunchGroup,
  field: "accountId" | "model" | "credentialReference" | "modelReference" | "label",
  option: string,
): string {
  const value = group[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${option} is required`);
  }
  if (value.length > 256 || value.includes("\0")) {
    throw new Error(`${option} is invalid`);
  }
  return value;
}

function providerMetadata(group: ProviderLaunchGroup) {
  const keyEnvironmentVariable = group.keyEnvironmentVariable;
  if (
    keyEnvironmentVariable !== undefined &&
    (keyEnvironmentVariable.length > 256 ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(keyEnvironmentVariable))
  ) {
    throw new Error("--provider-key-env must name an environment variable");
  }
  return {
    kind: providerKind(group.kind),
    accountId: requiredField(group, "accountId", "--provider-account"),
    model: requiredField(group, "model", "--provider-model"),
    credentialReference: requiredField(
      group,
      "credentialReference",
      "--provider-credential-reference",
    ),
    modelReference: requiredField(group, "modelReference", "--provider-model-reference"),
    label: requiredField(group, "label", "--provider-label"),
    ...(keyEnvironmentVariable === undefined ? {} : { keyEnvironmentVariable }),
  };
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizeProviderOptionsWhitespace(value: string): string {
  const normalized: string[] = [];
  let inString = false;
  let escaped = false;
  let pendingWhitespace = false;
  for (const character of value) {
    if (inString) {
      normalized.push(character);
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      if (pendingWhitespace) normalized.push(" ");
      pendingWhitespace = false;
      inString = true;
      normalized.push(character);
    } else if (
      character === " " ||
      character === "\t" ||
      character === "\r" ||
      character === "\n"
    ) {
      pendingWhitespace = true;
    } else {
      if (pendingWhitespace) normalized.push(" ");
      pendingWhitespace = false;
      normalized.push(character);
    }
  }
  if (pendingWhitespace) normalized.push(" ");
  return normalized.join("");
}

function parseProviderOptions(value: string): unknown {
  if (Buffer.byteLength(value, "utf8") > MAX_PROVIDER_OPTIONS_BYTES) {
    throw new Error(`--provider-options exceeds ${MAX_PROVIDER_OPTIONS_BYTES} bytes`);
  }
  try {
    const normalized = normalizeProviderOptionsWhitespace(value);
    return parseControlFrame(new TextEncoder().encode(`${normalized}\n`)).value;
  } catch {
    throw new Error("--provider-options must be valid JSON");
  }
}

function validateApiKey(value: string): string {
  try {
    const apiKey = captureProviderText(value, "API key", 8192);
    if (!/^[\x21-\x7e]+$/u.test(apiKey)) throw new TypeError();
    return apiKey;
  } catch {
    throw new Error("selected provider API-key environment variable contains an invalid value");
  }
}

function assertSecretFreeProviderMetadata(
  providers: readonly ProviderConfiguration[],
  apiKeys: readonly string[],
): void {
  const credentials = apiKeys.filter((key) => key.length > 0);
  for (const provider of providers) {
    const metadata = [
      provider.accountId,
      provider.model,
      provider.label,
      provider.credentialReference,
      provider.modelReference,
    ];
    if (provider.kind === "azure-responses") metadata.push(provider.resourceHost);
    if (provider.kind === "bedrock-converse") metadata.push(provider.region);
    if (
      credentials.some((key) => metadata.some((value) => reflectsSelectedCredential(value, key)))
    ) {
      throw new Error("provider metadata must not contain credential bytes");
    }
  }
}

function providerOptions(
  group: ProviderLaunchGroup,
  namespace: ProviderKind,
): Record<string, unknown> {
  if (group.optionsJson === undefined) {
    throw new Error(`--provider-options is required for ${namespace}`);
  }
  const parsed = parseProviderOptions(group.optionsJson);
  if (
    !plainObject(parsed) ||
    Object.keys(parsed).length !== 1 ||
    !Object.hasOwn(parsed, namespace)
  ) {
    throw new Error("--provider-options must contain only the selected provider namespace");
  }
  const options = parsed[namespace];
  if (!plainObject(options)) {
    throw new Error("--provider-options provider namespace must be an object");
  }
  return options;
}

function prepareProviderConfiguration(group: ProviderLaunchGroup): ProviderConfiguration {
  const metadata = providerMetadata(group);
  switch (metadata.kind) {
    case "responses":
    case "xai-responses":
      if (group.optionsJson !== undefined) {
        throw new Error("--provider-options is unsupported for this provider kind");
      }
      return { ...metadata, kind: metadata.kind, anonymousLocal: false };
    case "meta-responses": {
      let metaOptions: MetaResponsesOptions | undefined;
      try {
        metaOptions = captureMetaResponsesOptions(
          group.optionsJson === undefined ? undefined : providerOptions(group, metadata.kind),
        );
      } catch {
        throw new Error("Meta Responses options are invalid for the selected provider");
      }
      return {
        ...metadata,
        kind: metadata.kind,
        anonymousLocal: false,
        ...(metaOptions === undefined ? {} : { metaOptions }),
      };
    }
    case "azure-responses": {
      const options = providerOptions(group, metadata.kind);
      if (Object.keys(options).length !== 1 || !Object.hasOwn(options, "resourceHost")) {
        throw new Error("Azure Responses options require resourceHost only");
      }
      let resourceHost: string;
      try {
        resourceHost = captureAzureResponsesResourceHost(options["resourceHost"]);
      } catch {
        throw new Error("Azure Responses resourceHost is invalid");
      }
      return { ...metadata, kind: metadata.kind, anonymousLocal: false, resourceHost };
    }
    case "messages":
    case "generate-content": {
      const options = providerOptions(group, metadata.kind);
      if (Object.keys(options).length !== 1 || !Object.hasOwn(options, "maxOutputTokens")) {
        throw new Error("provider options require maxOutputTokens only");
      }
      const maxOutputTokens = options["maxOutputTokens"];
      if (
        typeof maxOutputTokens !== "number" ||
        !Number.isSafeInteger(maxOutputTokens) ||
        maxOutputTokens < 1
      ) {
        throw new Error("provider maxOutputTokens must be a positive safe integer");
      }
      return { ...metadata, kind: metadata.kind, anonymousLocal: false, maxOutputTokens };
    }
    case "bedrock-converse": {
      const options = providerOptions(group, metadata.kind);
      if (
        Object.keys(options).length !== 2 ||
        !Object.hasOwn(options, "region") ||
        !Object.hasOwn(options, "maxOutputTokens")
      ) {
        throw new Error("Bedrock Converse options require region and maxOutputTokens only");
      }
      const region = options["region"];
      if (
        typeof region !== "string" ||
        region.length > 64 ||
        !/^[a-z]{2,4}(?:-[a-z0-9]+)+-\d{1,2}$/u.test(region) ||
        /^(?:cn-|us-gov-|us-iso-|us-isob-|us-isof-|eu-isoe-)/u.test(region)
      ) {
        throw new Error("Bedrock Converse region must be a commercial AWS region");
      }
      const maxOutputTokens = options["maxOutputTokens"];
      if (
        typeof maxOutputTokens !== "number" ||
        !Number.isSafeInteger(maxOutputTokens) ||
        maxOutputTokens < 1
      ) {
        throw new Error("Bedrock Converse maxOutputTokens must be a positive safe integer");
      }
      return { ...metadata, kind: metadata.kind, anonymousLocal: false, region, maxOutputTokens };
    }
    case "chat-completions": {
      const options = providerOptions(group, metadata.kind);
      if (!Object.hasOwn(options, "service")) {
        throw new Error("chat-completions options must explicitly select service");
      }
      let chatOptions: CapturedChatCompletionsOptions;
      try {
        // The existing capture function validates this untrusted JSON boundary.
        chatOptions = captureChatCompletionsOptions(
          options as ChatCompletionsOptions,
          metadata.model,
        );
        validateChatCompletionsOptionsForModel(metadata.model, chatOptions);
      } catch {
        throw new Error("chat-completions options are invalid for the selected model");
      }
      return {
        ...metadata,
        kind: metadata.kind,
        anonymousLocal: chatOptions.service === "local" && chatOptions.local.keyed !== true,
        chatOptions,
      };
    }
  }
}

function parseGroups(args: readonly string[]): ProviderLaunchGroup[] {
  const groups: ProviderLaunchGroup[] = [];
  let current: ProviderLaunchGroup | undefined;
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    if (option === undefined) continue;
    const value = argumentValue(args, index);
    if (option === "--provider-kind") {
      if (current !== undefined) groups.push(current);
      current = { kind: value };
    } else {
      const field = PROVIDER_FIELDS.get(option);
      if (field === undefined) throw new Error("provider launch option is unsupported");
      if (current === undefined) throw new Error("provider fields require --provider-kind first");
      if (Object.hasOwn(current, field)) {
        throw new Error(`${option} may be supplied only once per provider group`);
      }
      current[field] = value;
    }
    index++;
  }
  if (current !== undefined) groups.push(current);
  return groups;
}

function selectedApiKey(
  configuration: ProviderConfiguration,
  environment: Readonly<Record<string, string | undefined>>,
  resolved: Map<string, string>,
): string {
  if (configuration.anonymousLocal) {
    if (configuration.keyEnvironmentVariable !== undefined) {
      throw new Error("local chat-completions must not select an API-key environment variable");
    }
    return "";
  }
  const name = configuration.keyEnvironmentVariable;
  if (name === undefined) {
    throw new Error("--provider-key-env is required for the selected provider");
  }
  const cached = resolved.get(name);
  if (cached !== undefined) return cached;
  if (!Object.hasOwn(environment, name)) {
    throw new Error("selected provider API-key environment variable is missing or empty");
  }
  const value = environment[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("selected provider API-key environment variable is missing or empty");
  }
  resolved.set(name, value);
  return validateApiKey(value);
}

function createProvider(
  configuration: ProviderConfiguration,
  apiKey: string,
  fetcher: typeof fetch,
): PrivateRuntimeProvider {
  const base = {
    label: configuration.label,
    credentialReference: configuration.credentialReference,
    modelReference: configuration.modelReference,
    fetcher,
    selection: Object.freeze({
      accountId: configuration.accountId,
      apiKey,
      model: configuration.model,
    }),
  };
  switch (configuration.kind) {
    case "responses":
      return Object.freeze({ ...base, kind: "responses" });
    case "xai-responses":
      return Object.freeze({
        ...base,
        kind: "xai-responses",
        selection: Object.freeze({ ...base.selection, service: "xai" }),
      });
    case "meta-responses":
      return Object.freeze({
        ...base,
        kind: "meta-responses",
        selection: Object.freeze({
          ...base.selection,
          service: "meta",
          ...(configuration.metaOptions === undefined
            ? {}
            : { metaOptions: configuration.metaOptions }),
        }),
      });
    case "azure-responses":
      return Object.freeze({
        ...base,
        kind: "azure-responses",
        selection: Object.freeze({
          ...base.selection,
          service: "azure",
          azureResourceHost: configuration.resourceHost,
        }),
      });
    case "messages":
      return Object.freeze({
        ...base,
        kind: "messages",
        maxOutputTokens: configuration.maxOutputTokens,
      });
    case "generate-content":
      return Object.freeze({
        ...base,
        kind: "generate-content",
        maxOutputTokens: configuration.maxOutputTokens,
      });
    case "bedrock-converse":
      return Object.freeze({
        ...base,
        kind: "bedrock-converse",
        selection: Object.freeze({ ...base.selection, region: configuration.region }),
        maxOutputTokens: configuration.maxOutputTokens,
      });
    case "chat-completions":
      return Object.freeze({ ...base, kind: "chat-completions", ...configuration.chatOptions });
  }
}

/** Captures only operator-selected provider bindings; credentials remain in memory. */
export function createHeadlessProviderBindings(
  args: readonly string[],
  environment: Readonly<Record<string, string | undefined>> = process.env,
  fetcher: typeof fetch = fetch,
): {
  readonly provider?: PrivateRuntimeProvider;
  readonly additionalProviders?: readonly PrivateRuntimeProvider[];
} {
  const groups = parseGroups(args);
  if (groups.length === 0) return {};

  const prepared = groups.map(prepareProviderConfiguration);
  const bindingPairs = new Set<string>();
  for (const provider of prepared) {
    const pair = JSON.stringify([provider.credentialReference, provider.modelReference]);
    if (bindingPairs.has(pair)) {
      throw new Error("provider credential/model reference pairs must be unique");
    }
    bindingPairs.add(pair);
  }

  const resolved = new Map<string, string>();
  const apiKeys = prepared.map((provider) => selectedApiKey(provider, environment, resolved));
  assertSecretFreeProviderMetadata(prepared, apiKeys);
  const providers = Object.freeze(
    prepared.map((provider, index) => {
      const apiKey = apiKeys[index];
      if (apiKey === undefined) throw new Error("provider API key is unavailable");
      return createProvider(provider, apiKey, fetcher);
    }),
  );
  const provider = providers.at(0);
  if (provider === undefined) return {};
  const additionalProviders = Object.freeze(providers.slice(1));
  return Object.freeze({
    provider,
    ...(additionalProviders.length === 0 ? {} : { additionalProviders }),
  });
}
