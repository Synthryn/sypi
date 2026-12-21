import { join } from "node:path";
import { isRecord } from "../files.ts";
import {
  boolSetting,
  intSetting,
  objectSetting,
  withEditor,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

const extensionTools = { tab: "Plugins", group: "Plugin tools" } as const;
const requests = { tab: "Runtime", group: "Provider requests" } as const;

const retryMaxAttempts = intSetting({
  id: "providers.retryMaxAttempts",
  default: 3,
  min: 0,
  max: 10,
  description:
    "Times a model request is sent again after it failed before any reply arrived: a dropped connection, a server error, an overloaded provider, or a rate limit that states a short wait. Nothing is sent again once a reply has started, so no text or tool effect is replayed. 0 never retries.",
  ui: { ...requests, label: "Retries after a failed request" },
});
const retryBaseDelayMs = intSetting({
  id: "providers.retryBaseDelayMs",
  default: 1000,
  min: 100,
  max: 60_000,
  description:
    "Wait before the first retry, in milliseconds; each further retry waits twice as long, with random jitter. A wait the provider states (Retry-After) is used instead.",
  ui: { ...requests, label: "First retry wait (ms)" },
});
const retryMaxDelayMs = intSetting({
  id: "providers.retryMaxDelayMs",
  default: 30_000,
  min: 1000,
  max: 600_000,
  description:
    "Longest wait before a retry, in milliseconds. A provider that asks for a longer wait is not retried; the request fails, or the subscription pause holds it.",
  ui: { ...requests, label: "Longest retry wait (ms)" },
});
const streamFirstEventTimeoutSeconds = intSetting({
  id: "providers.streamFirstEventTimeoutSeconds",
  default: 0,
  min: 0,
  max: 600,
  description:
    "Seconds to wait for a model's reply to start before the request is cancelled. A request that never started is sent again like any other failed request. 0 waits for ever.",
  ui: { ...requests, label: "Wait for a reply to start (seconds)" },
});
const streamIdleTimeoutSeconds = intSetting({
  id: "providers.streamIdleTimeoutSeconds",
  default: 120,
  min: 0,
  max: 600,
  description:
    "Seconds a model's reply may go silent once it has started before the request is cancelled with an error. It is not sent again, so no text or tool effect is replayed. Keep-alive lines from the host count as sound. 0 waits for ever.",
  ui: { ...requests, label: "Longest silence mid-reply (seconds)" },
});
const maxInFlight = intSetting({
  id: "providers.maxInFlight",
  default: 2,
  min: 1,
  max: 16,
  description:
    "Model requests that may be in flight at once; the rest wait their turn. It is never below the number of agents allowed to run at once.",
  ui: { ...requests, label: "Requests in flight" },
});
const maxInFlightByProvider = withEditor(
  objectSetting<Readonly<Record<string, number>>>({
    id: "providers.maxInFlightByProvider",
    default: {},
    description:
      "Requests in flight at once for one provider, as provider id to number (for example ollama-cloud = 1), on top of providers.maxInFlight: a slow or metered provider waits for its own slot while the others go on. A provider not listed has no cap of its own; a cap never raises the overall limit.",
    ui: { ...requests, label: "Requests in flight per provider" },
    parse(value) {
      if (!isRecord(value)) return { error: "must be a table of provider id to number" };
      const caps: Record<string, number> = {};
      for (const [provider, cap] of Object.entries(value)) {
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(provider))
          return { error: `${provider} is not a provider id` };
        if (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1 || cap > 16)
          return { error: `${provider} must be a whole number from 1 to 16` };
        caps[provider] = cap;
      }
      return { value: caps };
    },
  }),
  { kind: "limits", min: 1, max: 16 },
);
const pluginDeadlineSeconds = intSetting({
  id: "tools.pluginDeadlineSeconds",
  default: 0,
  min: 0,
  max: 1800,
  description:
    "Longest any single plugin tool call may run, in seconds, whatever the plugin asks for. 0 keeps the built-in limit of 30 minutes.",
  ui: { ...extensionTools, label: "Longest tool call (seconds)" },
});

const idleStopMinutes = intSetting({
  id: "plugins.idleStopMinutes",
  default: 5,
  min: 0,
  max: 1440,
  description:
    "Minutes a plugin may go unused before it is stopped to free memory; it starts again by itself the next time something needs it. 0 never stops one. A plugin is never stopped while a call is running or a panel is open, and anything it kept only in memory is lost when it stops.",
  ui: { ...extensionTools, label: "Stop idle plugins (minutes)" },
});

const toolTimeoutSeconds = intSetting({
  id: "extensions.toolTimeoutSeconds",
  default: 60,
  min: 1,
  max: 1800,
  description:
    "Seconds a plugin's tool call may run before it is cancelled, unless the plugin or the tool has a longer budget of its own.",
  ui: { ...extensionTools, label: "Tool call timeout (seconds)" },
});
const consentWaitMinutes = intSetting({
  id: "extensions.consentWaitMinutes",
  default: 10,
  min: 1,
  max: 30,
  description:
    "Minutes a tool call that waits on you (its consent prompt, or a staged write) may wait before it is cancelled.",
  ui: { ...extensionTools, label: "Wait for your answer (minutes)" },
});

const customFile = boolSetting({
  id: "providers.customFile",
  default: true,
  description:
    "Read your own providers file (providers.json in your SyPi config folder): custom OpenAI-, Anthropic- or Responses-compatible endpoints with their models. The file names where each key comes from (an environment variable or a stored account), never the key itself. Turning this off removes those providers and their accounts; the file is kept.",
  ui: { ...requests, label: "Custom providers file" },
});
const customFilePath = sensitive(
  textSetting({
    id: "providers.customFilePath",
    default: "",
    empty: true,
    description:
      "Absolute path of the providers file; empty uses providers.json in your SyPi config folder. Only your own settings can change it, because the file decides which hosts receive your prompts and which environment variables are read as keys.",
    ui: { ...requests, label: "Custom providers file path" },
  }),
);

const openaiResponsesWebsockets = boolSetting({
  id: "providers.openaiResponsesWebsockets",
  default: false,
  description:
    "Send turns to the official OpenAI Responses endpoint over one reused WebSocket, chaining each turn from the last when the history only grew. Applies only to an OpenAI API key; the conversation is not stored at OpenAI. It does not use your HTTPS_PROXY, like every other request. A second request in the session goes the usual way.",
  ui: { ...requests, label: "OpenAI Responses WebSockets" },
});

const museCodeStoreResponses = boolSetting({
  id: "providers.museCodeStoreResponses",
  default: false,
  description:
    "Ask Meta to store Muse Code responses, so a turn whose connection dropped can be recovered on the host. Stored responses keep prompts and outputs on Meta's side; off sends store:false.",
  ui: { ...requests, label: "Muse Code stores responses" },
});

export const TRANSPORT_SETTINGS = [
  retryMaxAttempts,
  retryBaseDelayMs,
  retryMaxDelayMs,
  streamFirstEventTimeoutSeconds,
  streamIdleTimeoutSeconds,
  maxInFlight,
  maxInFlightByProvider,
  pluginDeadlineSeconds,
  idleStopMinutes,
  toolTimeoutSeconds,
  consentWaitMinutes,
  customFile,
  customFilePath,
  openaiResponsesWebsockets,
  museCodeStoreResponses,
] as const;

export interface TransportConfig {
  readonly retry: {
    readonly maxAttempts: number;
    readonly baseDelayMs: number;
    readonly maxDelayMs: number;
  };
  readonly streamFirstEventTimeoutSeconds: number;
  readonly streamIdleTimeoutSeconds: number;
  readonly maxInFlight: number;
  readonly openaiResponsesWebsockets: boolean;
  readonly museCodeStoreResponses: boolean;
  readonly maxInFlightByProvider: Readonly<Record<string, number>>;
  readonly pluginDeadlineSeconds: number;
  readonly idleStopMinutes: number;
  readonly toolTimeoutSeconds: number;
  readonly consentWaitMinutes: number;
  /** The user's providers file: whether to read it, and where. */
  readonly customProviders: { readonly enabled: boolean; readonly path: string };
}

export function transportConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
  home: string,
): TransportConfig {
  return {
    retry: {
      maxAttempts: get(retryMaxAttempts),
      baseDelayMs: get(retryBaseDelayMs),
      maxDelayMs: get(retryMaxDelayMs),
    },
    streamFirstEventTimeoutSeconds: get(streamFirstEventTimeoutSeconds),
    streamIdleTimeoutSeconds: get(streamIdleTimeoutSeconds),
    maxInFlight: get(maxInFlight),
    openaiResponsesWebsockets: get(openaiResponsesWebsockets),
    museCodeStoreResponses: get(museCodeStoreResponses),
    maxInFlightByProvider: get(maxInFlightByProvider),
    pluginDeadlineSeconds: get(pluginDeadlineSeconds),
    idleStopMinutes: get(idleStopMinutes),
    toolTimeoutSeconds: get(toolTimeoutSeconds),
    consentWaitMinutes: get(consentWaitMinutes),
    customProviders: {
      enabled: get(customFile),
      path: get(customFilePath) || join(home, "config", "providers.json"),
    },
  };
}
