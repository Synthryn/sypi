import { createHash } from "node:crypto";
import type { Api, CacheRetention, Context, Model, Transport, Usage } from "@synthryn/sypi-ai";

export type ProviderCacheState = "hit" | "partial" | "miss" | "uncached";

/** Opaque identity for provider-bound content reused by one side request. */
export interface SideRequestPrefixIdentity {
  readonly algorithm: "sha256";
  readonly digest: string;
}

/** Provider-reported cache accounting for one side request. */
export interface ProviderCacheStateReceipt {
  readonly prefix: SideRequestPrefixIdentity;
  readonly sideRequestId: string;
  readonly state: ProviderCacheState;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly uncachedInput: number;
}

/** Host-only immutable provider context. Transport authority never crosses the extension boundary. */
export interface LiveSideRequestPrefix {
  readonly identity: SideRequestPrefixIdentity;
  readonly model: Model<Api>;
  readonly context: Context;
  readonly providerCacheKey: string;
  readonly cacheRetention: Exclude<CacheRetention, "none">;
  readonly transport: Transport | undefined;
}

interface LiveSideRequestPrefixOptions {
  readonly providerCacheKey: string | undefined;
  readonly cacheRetention: CacheRetention | undefined;
  readonly transport: Transport | undefined;
}

interface SideRequestTail {
  readonly prompt: string;
  readonly system: string | undefined;
  readonly timestamp: number;
}

function freezeValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) freezeValue(Reflect.get(value, key), seen);
  return Object.freeze(value);
}

function immutableClone<T>(value: T): T {
  return freezeValue(structuredClone(value));
}

function providerContextSnapshot(context: Context): Context {
  return {
    ...(context.systemPrompt === undefined ? {} : { systemPrompt: context.systemPrompt }),
    messages: context.messages,
    ...(context.tools === undefined
      ? {}
      : {
          tools: context.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            ...(tool.constrainedSampling === undefined
              ? {}
              : { constrainedSampling: tool.constrainedSampling }),
          })),
        }),
  };
}

function prefixDigest(model: Model<Api>, context: Context, providerCacheKey: string): string {
  return createHash("sha256")
    .update(providerCacheKey)
    .update("\0")
    .update(
      JSON.stringify({
        model: { api: model.api, provider: model.provider, id: model.id },
        context,
      }),
    )
    .digest("hex");
}

/** Capture exact live provider input only when provider caching has a stable host-owned key. */
export function createLiveSideRequestPrefix(
  model: Model<Api>,
  context: Context,
  options: LiveSideRequestPrefixOptions,
): LiveSideRequestPrefix | undefined {
  const providerCacheKey = options.providerCacheKey?.trim();
  if (
    providerCacheKey === undefined ||
    providerCacheKey === "" ||
    options.cacheRetention === "none"
  ) {
    return undefined;
  }
  const clonedModel = immutableClone(model);
  const clonedContext = immutableClone(providerContextSnapshot(context));
  const identity = freezeValue({
    algorithm: "sha256" as const,
    digest: prefixDigest(clonedModel, clonedContext, providerCacheKey),
  });
  return freezeValue({
    identity,
    model: clonedModel,
    context: clonedContext,
    providerCacheKey,
    cacheRetention: options.cacheRetention ?? "short",
    transport: options.transport,
  });
}

/** Append side content after the immutable live prefix, preserving every cached prefix byte. */
export function appendSideRequest(prefix: LiveSideRequestPrefix, tail: SideRequestTail): Context {
  const content = tail.system === undefined ? tail.prompt : `${tail.system}\n\n${tail.prompt}`;
  return {
    ...prefix.context,
    messages: [...prefix.context.messages, { role: "user", content, timestamp: tail.timestamp }],
  };
}

export function createSideRequestId(identity: SideRequestPrefixIdentity, sequence: number): string {
  return createHash("sha256").update(`${identity.digest}\0${sequence}`).digest("hex").slice(0, 32);
}

function providerCacheState(usage: Usage): ProviderCacheState {
  if (usage.cacheRead > 0 && usage.cacheWrite > 0) return "partial";
  if (usage.cacheRead > 0) return "hit";
  if (usage.cacheWrite > 0) return "miss";
  return "uncached";
}

export function createProviderCacheStateReceipt(
  prefix: SideRequestPrefixIdentity,
  sideRequestId: string,
  usage: Usage,
): ProviderCacheStateReceipt {
  return freezeValue({
    prefix,
    sideRequestId,
    state: providerCacheState(usage),
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    uncachedInput: usage.input,
  });
}
