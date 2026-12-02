import { intSetting, type SettingDefinition } from "../registry.ts";

const extensionTools = { tab: "Extensions", group: "Extension tools" } as const;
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
const maxInFlight = intSetting({
  id: "providers.maxInFlight",
  default: 2,
  min: 1,
  max: 16,
  description:
    "Model requests that may be in flight at once; the rest wait their turn. It is never below the number of agents allowed to run at once.",
  ui: { ...requests, label: "Requests in flight" },
});
const pluginDeadlineSeconds = intSetting({
  id: "tools.pluginDeadlineSeconds",
  default: 0,
  min: 0,
  max: 1800,
  description:
    "Longest any single extension tool call may run, in seconds, whatever the extension asks for. 0 keeps the built-in limit of 30 minutes.",
  ui: { ...extensionTools, label: "Longest tool call (seconds)" },
});

const toolTimeoutSeconds = intSetting({
  id: "extensions.toolTimeoutSeconds",
  default: 60,
  min: 1,
  max: 1800,
  description:
    "Seconds an extension's tool call may run before it is cancelled, unless the extension or the tool has a longer budget of its own.",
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

export const TRANSPORT_SETTINGS = [
  retryMaxAttempts,
  retryBaseDelayMs,
  retryMaxDelayMs,
  maxInFlight,
  pluginDeadlineSeconds,
  toolTimeoutSeconds,
  consentWaitMinutes,
] as const;

export interface TransportConfig {
  readonly retry: {
    readonly maxAttempts: number;
    readonly baseDelayMs: number;
    readonly maxDelayMs: number;
  };
  readonly maxInFlight: number;
  readonly pluginDeadlineSeconds: number;
  readonly toolTimeoutSeconds: number;
  readonly consentWaitMinutes: number;
}

export function transportConfig(get: <T>(definition: SettingDefinition<T>) => T): TransportConfig {
  return {
    retry: {
      maxAttempts: get(retryMaxAttempts),
      baseDelayMs: get(retryBaseDelayMs),
      maxDelayMs: get(retryMaxDelayMs),
    },
    maxInFlight: get(maxInFlight),
    pluginDeadlineSeconds: get(pluginDeadlineSeconds),
    toolTimeoutSeconds: get(toolTimeoutSeconds),
    consentWaitMinutes: get(consentWaitMinutes),
  };
}
