import type { RequestTuning } from "../../../../../packages/protocol/src/model-controls.ts";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  sensitive,
  type SettingDefinition,
} from "../registry.ts";

// Each ping is a real (cheap) request on the account, so a project file must not turn it on.
export const cacheWarming = sensitive(
  boolSetting({
    id: "models.cacheWarming",
    default: false,
    description:
      "While you are idle, keep the Anthropic prompt cache of the last request alive by re-sending it shortly before the cache would expire (every ~4.5 minutes on short, ~54 minutes on long) and cutting the reply off at once. Each ping costs a cached read of the whole prompt, about a tenth of its normal price; the next turn then reads the cache instead of rewriting it at 1.25x or 2x. Stops when the session closes, after models.cacheWarmingMaxIdleMinutes without a turn, when a ping misses the cache or fails, or (strategy auto) when the prompt is large. Only Anthropic's own account, and only with models.cacheRetention not off. A note on your next turn says how many pings were sent. Off by default.",
    ui: { tab: "Models", group: "Routing", label: "Keep prompt cache warm" },
  }),
);
const cacheWarmingStrategy = choiceSetting({
  id: "models.cacheWarmingStrategy",
  default: "auto",
  options: ["auto", "keepalive"],
  description:
    "auto stops pinging once the prompt reaches the smaller of models.cacheWarmingCompactPercent of the window and models.cacheWarmingCompactTokens, since a prompt that large is cheaper to compact than to keep paying for; keepalive pings whatever the size. Only used while models.cacheWarming is on.",
  ui: { tab: "Models", group: "Routing", label: "Keep-warm strategy" },
});
const cacheWarmingCompactPercent = intSetting({
  id: "models.cacheWarmingCompactPercent",
  default: 60,
  min: 1,
  max: 100,
  description:
    "Share of the context window, in percent, from which strategy auto stops pinging; the smaller of this and models.cacheWarmingCompactTokens applies.",
  ui: { tab: "Models", group: "Routing", label: "Keep-warm stop (% of window)" },
});
const cacheWarmingCompactTokens = intSetting({
  id: "models.cacheWarmingCompactTokens",
  default: 150_000,
  min: 1000,
  max: 10_000_000,
  description:
    "Prompt tokens from which strategy auto stops pinging; the smaller of this and models.cacheWarmingCompactPercent of the window applies.",
  ui: { tab: "Models", group: "Routing", label: "Keep-warm stop (tokens)" },
});
const cacheWarmingMaxIdle = intSetting({
  id: "models.cacheWarmingMaxIdleMinutes",
  default: 30,
  min: 1,
  max: 1440,
  description:
    "How long after your last turn pings keep going before the cache is left to expire. With the short cache this is the cap on how many pings an idle session can cost (about one per 4.5 minutes).",
  ui: { tab: "Models", group: "Routing", label: "Keep-warm idle cap (min)" },
});

// Each touch is a real request on the account whose price is not confirmed, so a project file must not turn it on.
export const cacheKeepalive = sensitive(
  boolSetting({
    id: "models.cacheKeepalive",
    default: false,
    description:
      "Keep the Anthropic prompt cache alive with Anthropic's cache_touch keepalive: a subscription request on the 1-hour cache asks for the keepalive beta and, when the server holds a record for it, the runtime renews that record every 30 seconds while the window is open and the session was active in the last 10 minutes. A refused touch (400/403) or three failures in a row pause it for an hour. The cost of a touch is unconfirmed, so it is off by default. Only Anthropic's subscription account, and only with models.cacheRetention long. The idle re-send ping (models.cacheWarming) stands down while touches run.",
    ui: { tab: "Models", group: "Routing", label: "Renew prompt cache with cache_touch" },
  }),
);
/** Sends a bare HEAD to Anthropic's host: no credentials, nothing billed. */
export const connectionPrewarm = boolSetting({
  id: "models.connectionPrewarm",
  default: true,
  description:
    "When a session opens, or you pick a model, open the connection to Anthropic's API host ahead of your first message so that turn skips the DNS, TCP and TLS setup. It sends one HEAD request to https://api.anthropic.com/api/hello with no headers and no credentials (the network.proxy setting applies), at most once every 30 seconds; nothing is billed, and a failure is ignored. Only for Anthropic's Messages and subscription accounts.",
  ui: { tab: "Models", group: "Routing", label: "Prewarm provider connection" },
});
export const cacheWarmingSettings = [
  cacheKeepalive,
  connectionPrewarm,
  cacheWarming,
  cacheWarmingStrategy,
  cacheWarmingCompactPercent,
  cacheWarmingCompactTokens,
  cacheWarmingMaxIdle,
] as const;

/** The keep-alive part of the request tuning; each part is absent while its switch is off. */
export function cacheWarmingTuning(
  get: <T>(definition: SettingDefinition<T>) => T,
): Pick<RequestTuning, "cacheWarming" | "cacheKeepalive"> {
  return {
    ...(get(cacheKeepalive) ? { cacheKeepalive: true as const } : {}),
    ...warmingTuning(get),
  };
}

function warmingTuning(
  get: <T>(definition: SettingDefinition<T>) => T,
): Pick<RequestTuning, "cacheWarming"> {
  if (!get(cacheWarming)) return {};
  return {
    cacheWarming: {
      strategy: get(cacheWarmingStrategy),
      compactPercent: get(cacheWarmingCompactPercent),
      compactTokens: get(cacheWarmingCompactTokens),
      maxIdleMinutes: get(cacheWarmingMaxIdle),
    },
  };
}
