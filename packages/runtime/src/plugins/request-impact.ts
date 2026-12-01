import { createHash } from "node:crypto";
import { estimateRequestTokensFromBytes } from "../context/capacity.ts";
import type { PrivateRuntimeProvider } from "../service/application/types.ts";
import type { ResolvedProfile } from "../profiles/resolve.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import {
  isPluginHostSelections,
  isPluginProviderChoice,
} from "../../../protocol/src/plugin-customization-contract.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { profilePluginPackages } from "../profiles/plugin-packages.ts";
import { compareContributionKeys, contributionToolAliases } from "./contribution-registry.ts";
import { selectedToolDefinition } from "../agent/file-turn-core.ts";
import { toolDefinitionsWithDescriptions as responsesTools } from "../agent/file-turn.ts";
import { toolDefinitionsWithDescriptions as messagesTools } from "../agent/messages-file-turn.ts";
import { toolDefinitionsWithDescriptions as generateTools } from "../agent/generate-content-file-turn.ts";
import { toolDefinitionsWithDescriptions as bedrockTools } from "../agent/bedrock-file-turn.ts";
import { toolDefinitionsWithDescriptions as chatTools } from "../agent/chat-completions-file-turn.ts";
import { composeNativeRequestFields } from "../context/request-context.ts";
import { serializeResponsesRequestBody } from "../providers/_dialects/responses.ts";
import { serializeMessagesRequestBody } from "../providers/_dialects/messages.ts";
import { serializeGenerateContentRequestBody } from "../providers/_dialects/generate-content.ts";
import { serializeBedrockConverseRequestBody } from "../providers/amazon-bedrock/converse.ts";
import { captureChatCompletionsOptions } from "../providers/_dialects/chat-completions-options.ts";
import { serializeChatCompletionsRequestBody } from "../providers/_dialects/chat-completions-body.ts";

const INSTALL_COMPARISON_INPUT = "Installation impact comparison.";
const SCOPE = "first-turn-normal-core-envelope";
interface RequestEnvelopeObservation {
  readonly bytes: number;
  readonly estimatedTokens: number;
  readonly sha256: string;
}
export type PluginRequestImpact =
  | { readonly status: "unobservable"; readonly scope: typeof SCOPE; readonly reason: string }
  | {
      readonly status: "estimated";
      readonly scope: typeof SCOPE;
      readonly model: string;
      readonly family: string;
      readonly comparisonInput: string;
      readonly tokenSource: string;
      readonly before: RequestEnvelopeObservation;
      readonly after: RequestEnvelopeObservation;
      readonly delta: { readonly bytes: number; readonly estimatedTokens: number };
      readonly variable: readonly string[];
      readonly unobservable: readonly string[];
    };
interface ProfileEnvelope {
  readonly profile: ResolvedProfile;
  readonly instructions: string;
  readonly skillResources: boolean;
  readonly manifests: readonly PluginManifest[];
  readonly enabled: readonly { readonly origin: string; readonly packageId: string }[];
}
export interface PluginRequestComparison {
  readonly provider: PrivateRuntimeProvider | undefined;
  readonly beforeProvider: PrivateRuntimeProvider | undefined;
  readonly before: ProfileEnvelope;
  readonly after: ProfileEnvelope;
  readonly allowWrite: boolean;
  readonly allowCommand: boolean;
  readonly externalTools: boolean;
}
function selectedTools(input: ProfileEnvelope) {
  const selections: unknown = input.profile.sections.pluginConfiguration.values["hostSelections"];
  const choice: unknown = input.profile.sections.authReferences.values["providerChoice"];
  if (
    (selections !== undefined && !isPluginHostSelections(selections)) ||
    (choice !== undefined && !isPluginProviderChoice(choice))
  )
    throw new TypeError("invalid profile customization");
  if (selections?.loop?.kind === "extension" || choice?.kind === "extension")
    throw new TypeError("extension-owned request composition is unobservable before execution");
  const packages = profilePluginPackages(input.profile);
  const selected = (selections?.tools ?? [])
    .flatMap((selector) => {
      if (
        !packages.some(
          (pkg) =>
            pkg.origin === selector.origin && pkg.packageId === selector.packageId && pkg.enabled,
        ) ||
        !input.enabled.some(
          (pkg) => pkg.origin === selector.origin && pkg.packageId === selector.packageId,
        )
      )
        return [];
      const manifest = input.manifests.find(
        (item) =>
          item.identity.origin === selector.origin && item.identity.id === selector.packageId,
      );
      const tool = manifest?.tools.find((item) => item.contributionId === selector.contributionId);
      return tool ? [{ key: { ...selector, generation: "comparison" }, tool }] : [];
    })
    .toSorted((a, b) => compareContributionKeys(a.key, b.key));
  if (
    selected.length > 32 ||
    new Set(selected.map(({ key }) => JSON.stringify(key))).size !== selected.length
  )
    throw new TypeError("selected tool set is unavailable");
  const aliases = contributionToolAliases(selected.map(({ key }) => key));
  return selected.map(({ tool }, index) => ({
    alias: aliases[index] ?? "",
    descriptor: {
      description: tool.description,
      inputSchema: tool.inputSchema,
    } as ControlObject,
  }));
}
function serializeEnvelope(
  input: ProfileEnvelope,
  comparison: PluginRequestComparison,
  provider: PrivateRuntimeProvider,
): string {
  const kind = provider.kind ?? "responses";
  // An agent has no request of its own to size; the generic message shape stands in.
  const native =
    kind === "meta-responses" ? "responses" : kind === "acp" ? "chat-completions" : kind;
  const fields = composeNativeRequestFields({
    provider: native,
    instructions: input.instructions,
    history:
      native === "responses" || native === "xai-responses" || native === "azure-responses"
        ? [{ role: "user", content: INSTALL_COMPARISON_INPUT }]
        : native === "generate-content"
          ? [{ role: "user", parts: [{ text: INSTALL_COMPARISON_INPUT }] }]
          : native === "bedrock-converse"
            ? [{ role: "user", content: [{ text: INSTALL_COMPARISON_INPUT }] }]
            : [{ role: "user", content: INSTALL_COMPARISON_INPUT }],
    ...(provider.kind === "meta-responses"
      ? {
          responsesService: "meta",
          ...(provider.selection.metaOptions === undefined
            ? {}
            : { metaOptions: provider.selection.metaOptions }),
        }
      : {}),
  });
  const descriptions = provider.toolDescriptions ?? {};
  const selected = selectedTools(input);
  const flags = [
    descriptions,
    comparison.allowWrite,
    comparison.allowCommand,
    input.skillResources,
  ] as const;
  if (kind === "messages" && provider.kind === "messages") {
    const tools = [
      ...messagesTools(...flags),
      ...selected.map((tool) => selectedToolDefinition("messages", tool.alias, tool.descriptor)),
    ];
    return serializeMessagesRequestBody(
      { max_tokens: provider.maxOutputTokens, ...fields, tools },
      provider.selection.model,
      provider.selection.apiKey,
    );
  }
  if (kind === "generate-content" && provider.kind === "generate-content") {
    const tools: ControlValue[] = [...generateTools(...flags)];
    if (selected.length)
      tools.push({
        functionDeclarations: selected.map((tool) =>
          selectedToolDefinition("generate-content", tool.alias, tool.descriptor),
        ),
      });
    return serializeGenerateContentRequestBody(
      {
        ...fields,
        generationConfig: { candidateCount: 1, maxOutputTokens: provider.maxOutputTokens },
        tools,
      },
      provider.selection.apiKey,
    ).body;
  }
  if (kind === "bedrock-converse" && provider.kind === "bedrock-converse") {
    const tools = [
      ...bedrockTools(...flags),
      ...selected.map((tool) =>
        selectedToolDefinition("bedrock-converse", tool.alias, tool.descriptor),
      ),
    ];
    return serializeBedrockConverseRequestBody(
      {
        ...fields,
        inferenceConfig: { maxTokens: provider.maxOutputTokens },
        toolConfig: { tools },
      },
      provider.selection,
    );
  }
  if (kind === "chat-completions" && provider.kind === "chat-completions") {
    const options = captureChatCompletionsOptions(
      {
        ...(provider.service === undefined ? {} : { service: provider.service }),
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
      },
      provider.selection.model,
    );
    const textOnly =
      options.service === "novita" ||
      (options.service === "local" && options.local.capabilities === "none");
    const tools = textOnly
      ? undefined
      : [
          ...chatTools(...flags),
          ...selected.map((tool) =>
            selectedToolDefinition("chat-completions", tool.alias, tool.descriptor),
          ),
        ];
    return serializeChatCompletionsRequestBody(
      { ...fields, ...(tools === undefined ? {} : { tools }) },
      provider.selection.model,
      options,
    );
  }
  if (
    provider.kind === undefined ||
    provider.kind === "responses" ||
    provider.kind === "meta-responses" ||
    provider.kind === "xai-responses" ||
    provider.kind === "azure-responses"
  ) {
    const service = provider.selection.service ?? "openai";
    const tools = [
      ...responsesTools(...flags, service),
      ...selected.map((tool) => selectedToolDefinition("responses", tool.alias, tool.descriptor)),
    ];
    return serializeResponsesRequestBody({ ...fields, tools }, provider.selection);
  }
  throw new TypeError("selected provider envelope is unavailable");
}
function observation(serialized: string): RequestEnvelopeObservation {
  const bytes = Buffer.byteLength(serialized);
  return {
    bytes,
    estimatedTokens: estimateRequestTokensFromBytes(bytes).tokens,
    sha256: `sha256:${createHash("sha256").update(serialized).digest("hex")}`,
  };
}
/** Complete matched envelope comparison, not additive fragment tokenization or a future invoice. */
export function comparePluginRequests(input: PluginRequestComparison): PluginRequestImpact {
  const unavailable = (reason: string): PluginRequestImpact => ({
    status: "unobservable",
    scope: SCOPE,
    reason,
  });
  if (!input.provider || !input.beforeProvider)
    return unavailable("selected model binding unavailable");
  if (
    input.provider.selection.model !== input.beforeProvider.selection.model ||
    (input.provider.kind ?? "responses") !== (input.beforeProvider.kind ?? "responses")
  )
    return unavailable("current and prospective model bindings are not comparable");
  if (input.externalTools)
    return unavailable("selected external tool schemas are not captured by this comparison");
  try {
    const before = observation(serializeEnvelope(input.before, input, input.beforeProvider));
    const after = observation(serializeEnvelope(input.after, input, input.provider));
    const owners = new Map(
      input.after.manifests.map((manifest) => [
        JSON.stringify([manifest.identity.origin, manifest.identity.id]),
        manifest,
      ]),
    );
    return {
      status: "estimated",
      scope: SCOPE,
      model: input.provider.selection.model,
      family: input.provider.kind ?? "responses",
      comparisonInput: INSTALL_COMPARISON_INPUT,
      tokenSource: "local UTF-8 bytes / 3; tokenizer and provider billing unavailable",
      before,
      after,
      delta: {
        bytes: after.bytes - before.bytes,
        estimatedTokens: after.estimatedTokens - before.estimatedTokens,
      },
      variable: [
        "Declared selected schemas assume normal core composition and successful registration; live availability can differ.",
        "Future input, retained history, invocation results, cache treatment and request callbacks can change actual usage.",
      ],
      unobservable: [...owners.values()]
        .filter((manifest) => manifest.entry.kind === "process")
        .map(
          (manifest) =>
            `${manifest.identity.origin}/${manifest.identity.id}: full-user-access code and external model calls are not bounded by declarations.`,
        ),
    };
  } catch {
    return unavailable("profile or provider request composition unavailable");
  }
}
