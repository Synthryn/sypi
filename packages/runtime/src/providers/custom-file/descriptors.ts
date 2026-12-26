import type { ChatCompletionsOptions } from "../_dialects/chat-completions-request.ts";
import { defineChatProvider, type ChatProviderDescriptor } from "../_shared/chat-provider.ts";
import { defineNativeProvider, type NativeProviderDescriptor } from "../_shared/native-provider.ts";
import type { CustomProviderEntry } from "./parse.ts";

/** The address each native dialect posts to; the account transport rewrites it to the entry's url. */
const DIALECT_ROUTE = {
  messages: { from: "https://api.anthropic.com/v1/messages", keyHeader: "x-api-key" },
  responses: { from: "https://api.openai.com/v1/responses", keyHeader: "bearer" },
} as const;

const QUIRKS = [
  "listed in your providers file; the models are the ones the file names, none is read from the host",
  "the key is read from the environment variable or stored account the file points at, never from the file",
];

export interface CustomDescriptor {
  readonly chat?: ChatProviderDescriptor;
  readonly native?: NativeProviderDescriptor;
}

/** The registry descriptor of one validated entry, on the same dialects the built-in hosts use. */
export function describeCustomProvider(entry: CustomProviderEntry): CustomDescriptor {
  const envKeys = entry.key !== undefined && "env" in entry.key ? [entry.key.env] : [];
  if (entry.kind === "openai-compatible") {
    const keyed = entry.key !== undefined;
    const options = (isKeyed: boolean): ChatCompletionsOptions => ({
      service: "local",
      local: {
        endpoint: entry.url,
        capabilities: "functions",
        responseMode: "sse",
        usage: true,
        ...(isKeyed ? { keyed: true as const } : {}),
      },
    });
    return {
      chat: defineChatProvider({
        id: entry.id,
        label: entry.label,
        endpoint: entry.url,
        options: options(keyed),
        // The address comes from the file alone: an account of this provider can never name another.
        accountOptions: (_route, isKeyed) => ({ options: options(isKeyed), route: {} }),
        auth: { envKeys, key: keyed ? "required" : "none" },
        defaultModel: entry.models[0]?.id ?? "",
        declared: entry.models,
        quirks: QUIRKS,
      }),
    };
  }
  const wire = entry.kind === "anthropic-compatible" ? "messages" : "responses";
  const route = DIALECT_ROUTE[wire];
  return {
    native: defineNativeProvider({
      id: entry.id,
      label: entry.label,
      wire,
      endpoint: entry.url,
      route: { from: route.from, to: () => entry.url, keyHeader: route.keyHeader },
      auth: { envKeys, key: "required" },
      defaultModel: entry.models[0]?.id ?? "",
      declared: entry.models,
      quirks: QUIRKS,
      ...(entry.cacheMarkers === true ? { cacheMarkers: true as const } : {}),
    }),
  };
}
