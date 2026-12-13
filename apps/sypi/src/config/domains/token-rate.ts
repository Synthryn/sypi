import { boolSetting, choiceSetting, type SettingDefinition } from "../registry.ts";

export const TOKEN_RATE_IDLE = ["last", "hidden"] as const;

const tokenRateStatusSegment = boolSetting({
  id: "tokenRate.statusSegment",
  default: false,
  description:
    "Show the live answer speed (for example `42 tok/s`) in the status line while a reply streams. The segment is named `tokrate`; list it in a status line group to place it. It estimates from the answer text the client receives (about four characters a token), so reasoning that is not streamed to the client is not counted and shows nothing until the answer starts.",
  ui: { tab: "Appearance", group: "Status line", label: "Live token rate" },
});
const tokenRateIdle = choiceSetting({
  id: "tokenRate.idle",
  default: "last",
  options: TOKEN_RATE_IDLE,
  description:
    "What the live token rate segment shows between turns: the last turn's figure, or nothing.",
  ui: { tab: "Appearance", group: "Status line", label: "Token rate between turns" },
});

export const TOKEN_RATE_SETTINGS = [tokenRateStatusSegment, tokenRateIdle] as const;

export interface TokenRateConfig {
  readonly statusSegment: boolean;
  readonly idle: (typeof TOKEN_RATE_IDLE)[number];
}

export function tokenRateConfig(get: <T>(definition: SettingDefinition<T>) => T): TokenRateConfig {
  return { statusSegment: get(tokenRateStatusSegment), idle: get(tokenRateIdle) };
}
