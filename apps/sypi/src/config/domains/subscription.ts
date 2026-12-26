import { DEFAULT_SECRET_FILES } from "../../../../../packages/runtime/src/redaction/secret-files.ts";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  objectSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
  type ReadSetting,
} from "../registry.ts";

const TEXT_TAB = "Labels";

const text = (key: string, value: string, description: string, label: string, empty = false) =>
  textSetting({
    id: `subscription.${key}`,
    default: value,
    empty,
    description,
    ui: { tab: TEXT_TAB, group: "Subscription", label },
  });

const subscriptionEnabled = boolSetting({
  id: "subscription.enabled",
  default: true,
  description: "Show the subscription status segment and the pause banner.",
  ui: { tab: "Appearance", group: "Subscription", label: "Show subscription status" },
});
const subscriptionBanner = boolSetting({
  id: "subscription.banner",
  default: true,
  description: "Show the banner above the composer while a subscription is paused.",
  ui: { tab: "Appearance", group: "Subscription", label: "Show pause banner" },
});
const subscriptionCountdownFormat = choiceSetting({
  id: "subscription.countdownFormat",
  default: "compact",
  options: ["compact", "clock", "long"] as const,
  description:
    "How the time until resume reads: compact (1h 05m), clock (01:05:00) or long (1 hour 5 minutes).",
  ui: { tab: "Appearance", group: "Subscription", label: "Countdown format" },
});
const subscriptionTickMs = intSetting({
  id: "subscription.tickMs",
  default: 1000,
  min: 250,
  max: 60_000,
  description: "Milliseconds between countdown updates.",
  ui: { tab: "Appearance", group: "Subscription", label: "Countdown refresh" },
});
const subscriptionResumeJitterSeconds = intSetting({
  id: "subscription.resumeJitterSeconds",
  default: 15,
  min: 0,
  max: 600,
  description:
    "Largest random delay after the provider's reset time before the runtime resumes by itself.",
  ui: { tab: "Runtime", group: "Subscription", label: "Resume jitter (seconds)" },
});
const subscriptionUnstatedBackoff = objectSetting<readonly number[]>({
  id: "subscription.unstatedBackoffSeconds",
  default: [30, 120, 600],
  description:
    "Seconds to pause a subscription account after each consecutive rate limit whose reply states no reset time or Retry-After; the last step repeats until a request succeeds. An empty list never pauses on such a reply.",
  ui: { tab: "Runtime", group: "Subscription", label: "Backoff without a stated reset (seconds)" },
  parse: (value) =>
    Array.isArray(value) &&
    value.length <= 16 &&
    value.every((step) => Number.isInteger(step) && step >= 1 && step <= 86_400)
      ? { value: [...(value as number[])] }
      : { error: "must be a list of at most 16 whole seconds between 1 and 86400" },
});
const USAGE_REFRESH_SECONDS = { "30s": 30, "1m": 60, "5m": 300, off: 0 } as const;
const usageRefreshInterval = choiceSetting({
  id: "usage.refreshInterval",
  default: "5m",
  options: ["30s", "1m", "5m", "off"] as const,
  description:
    "How often the runtime re-reads each signed-in account's usage and limits from the provider, so a limit is known before a request meets it. Off relies on the limits that replies carry.",
  ui: { tab: "Runtime", group: "Subscription", label: "Usage refresh" },
});
const subscriptionSegment = text(
  "segment",
  "paused {window} \u00b7 {countdown}",
  "Status segment while paused; {window}, {provider}, {plan} and {countdown} are filled in.",
  "Segment text",
);
const subscriptionResuming = text(
  "resuming",
  "resuming\u2026",
  "Status segment and banner once the reset time has passed and the runtime is about to resume.",
  "Resuming text",
);
const subscriptionBannerText = text(
  "bannerText",
  "{provider} account {account}: {window} limit reached. Resuming in {countdown}.",
  "Banner while paused; {window}, {provider}, {account}, {plan} and {countdown} are filled in.",
  "Banner text",
);
const subscriptionResumeLabel = text(
  "resumeLabel",
  "Resume now",
  "Button that lets the waiting requests go before the reset.",
  "Resume button",
);
const subscriptionCancelLabel = text(
  "cancelLabel",
  "Cancel",
  "Button that fails the waiting requests instead of waiting.",
  "Cancel button",
);
const subscriptionFailed = text(
  "failed",
  "Not sent",
  "Prefix before the reason when the runtime refuses a resume or cancel.",
  "Failure prefix",
);

const list =
  (what: string) =>
  (value: unknown): { value: string[] } | { error: string } =>
    Array.isArray(value) && value.length <= 32 && value.every((item) => typeof item === "string")
      ? { value: [...value] }
      : { error: `must be a list of at most 32 ${what}` };

const surface = (key: "transcript" | "log" | "display", description: string, label: string) =>
  boolSetting({
    id: `redaction.${key}`,
    default: true,
    description,
    ui: { tab: "Runtime", group: "Secret masking", label },
  });

const redactionTranscript = sensitive(
  surface(
    "transcript",
    "Mask secrets in the activity and tool results the runtime sends to the transcript.",
    "Mask in transcript",
  ),
);
const redactionLog = sensitive(
  surface("log", "Mask secrets in runtime logs and failure messages.", "Mask in logs"),
);
const redactionDisplay = sensitive(
  surface(
    "display",
    "Mask secrets in this client's panels, such as permission arguments.",
    "Mask in panels",
  ),
);
const redactionPatterns = sensitive(
  objectSetting<readonly string[]>({
    id: "redaction.patterns",
    default: [],
    description:
      "Extra regular expressions whose matches are masked, beside the built-in key, token and password shapes.",
    ui: { tab: "Runtime", group: "Secret masking", label: "Extra patterns" },
    parse: list("regular expressions"),
  }),
);
const redactionSecretFiles = sensitive(
  objectSetting<readonly string[]>({
    id: "redaction.secretFiles",
    default: DEFAULT_SECRET_FILES,
    description:
      "Globs of files whose every value is masked in permission panels, diffs and tool cards (keys stay visible). A glob without a slash matches the file name in any folder.",
    ui: { tab: "Runtime", group: "Secret masking", label: "Secret files" },
    parse: list("file globs"),
  }),
);

const redactionHeldMinLength = sensitive(
  intSetting({
    id: "redaction.heldMinLength",
    default: 8,
    min: 4,
    max: 64,
    description:
      "Once a secret has been masked in a conversation, later bare occurrences of it are masked too when it is at least this many characters; shorter ones are left alone because they would match ordinary text.",
    ui: { tab: "Runtime", group: "Secret masking", label: "Shortest remembered secret" },
  }),
);

const redactionStoredSecrets = sensitive(
  boolSetting({
    id: "redaction.storedSecrets",
    default: true,
    description:
      "Mask every secret SyPi holds (provider accounts, plugin secrets, network and MCP credentials) wherever its text appears in tool output, transcripts and model text, even when no pattern recognizes it. Secrets shorter than the shortest remembered secret are left alone. Turning this off lets a stored secret that matches no pattern through.",
    ui: { tab: "Runtime", group: "Secret masking", label: "Mask stored secrets" },
  }),
);

export const SUBSCRIPTION_SETTINGS: readonly SettingDefinition[] = [
  subscriptionEnabled,
  subscriptionBanner,
  subscriptionCountdownFormat,
  subscriptionTickMs,
  subscriptionResumeJitterSeconds,
  subscriptionUnstatedBackoff,
  usageRefreshInterval,
  subscriptionSegment,
  subscriptionResuming,
  subscriptionBannerText,
  subscriptionResumeLabel,
  subscriptionCancelLabel,
  subscriptionFailed,
  redactionTranscript,
  redactionLog,
  redactionDisplay,
  redactionPatterns,
  redactionSecretFiles,
  redactionHeldMinLength,
  redactionStoredSecrets,
];

export interface SubscriptionConfig {
  readonly enabled: boolean;
  readonly banner: boolean;
  readonly countdownFormat: "compact" | "clock" | "long";
  readonly tickMs: number;
  readonly resumeJitterSeconds: number;
  readonly unstatedBackoffSeconds: readonly number[];
  readonly usageRefreshSeconds: number;
  readonly segment: string;
  readonly resuming: string;
  readonly bannerText: string;
  readonly resumeLabel: string;
  readonly cancelLabel: string;
  readonly failed: string;
}

export interface RedactionConfig {
  readonly transcript: boolean;
  readonly log: boolean;
  readonly display: boolean;
  readonly patterns: readonly string[];
  readonly secretFiles: readonly string[];
  readonly heldMinLength: number;
  readonly storedSecrets: boolean;
}

export function subscriptionConfig(get: ReadSetting): SubscriptionConfig {
  return {
    enabled: get(subscriptionEnabled),
    banner: get(subscriptionBanner),
    countdownFormat: get(subscriptionCountdownFormat),
    tickMs: get(subscriptionTickMs),
    resumeJitterSeconds: get(subscriptionResumeJitterSeconds),
    unstatedBackoffSeconds: get(subscriptionUnstatedBackoff),
    usageRefreshSeconds: USAGE_REFRESH_SECONDS[get(usageRefreshInterval)],
    segment: get(subscriptionSegment),
    resuming: get(subscriptionResuming),
    bannerText: get(subscriptionBannerText),
    resumeLabel: get(subscriptionResumeLabel),
    cancelLabel: get(subscriptionCancelLabel),
    failed: get(subscriptionFailed),
  };
}

export function redactionConfig(get: ReadSetting): RedactionConfig {
  return {
    transcript: get(redactionTranscript),
    log: get(redactionLog),
    display: get(redactionDisplay),
    patterns: get(redactionPatterns),
    secretFiles: get(redactionSecretFiles),
    heldMinLength: get(redactionHeldMinLength),
    storedSecrets: get(redactionStoredSecrets),
  };
}
