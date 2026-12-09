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

export const cacheWarmingSettings = [
  cacheWarming,
  cacheWarmingStrategy,
  cacheWarmingCompactPercent,
  cacheWarmingCompactTokens,
  cacheWarmingMaxIdle,
] as const;

/** The keep-alive part of the request tuning; empty while the master switch is off. */
export function cacheWarmingTuning(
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
