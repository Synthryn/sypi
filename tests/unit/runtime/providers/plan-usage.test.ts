import { describe, expect, it } from "vitest";
import {
  parseProviderLimits,
  type ProviderLimits,
} from "../../../../packages/protocol/src/provider-limits.ts";
import { parseCopilotUsage } from "../../../../packages/runtime/src/providers/github-copilot/usage.ts";
import { parseKimiUsage } from "../../../../packages/runtime/src/providers/kimi-code/usage.ts";
import { parseMinimaxUsage } from "../../../../packages/runtime/src/providers/minimax/usage.ts";
import { parseZaiUsage } from "../../../../packages/runtime/src/providers/zai/usage.ts";
import { planUsage, type PlanUsage } from "../../../../packages/runtime/src/service/plan-usage.ts";

// Synthetic fixtures in the shapes the hosts document; endpoint shapes are UNVERIFIED-OFFLINE.
const NOW = Date.parse("2026-12-20T12:00:00Z");
const base = (provider: string) => ({ provider, accountId: "work", now: NOW });
const ids = (limits: ProviderLimits | undefined) =>
  limits?.windows.map((window) => [window.id, window.usedPercent, window.status]);

describe("plan usage parsers", () => {
  it("reads Copilot allowances, skipping unlimited snapshots", () => {
    const limits = parseCopilotUsage(
      {
        copilot_plan: "individual_pro",
        quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
        quota_snapshots: {
          chat: { unlimited: true, entitlement: 0, remaining: 0, percent_remaining: 100 },
          completions: { unlimited: true },
          premium_interactions: {
            unlimited: false,
            entitlement: 300,
            remaining: 75,
            percent_remaining: 25,
          },
        },
      },
      base("github-copilot"),
    );
    expect(limits?.plan).toBe("individual_pro");
    expect(ids(limits)).toEqual([["premium", 75, "ok"]]);
    expect(limits?.windows[0]?.resetsAt).toBe("2027-01-01T00:00:00.000Z");
    expect(parseProviderLimits(limits)).toEqual(limits);
    const out = parseCopilotUsage(
      {
        copilot_plan: "free",
        quota_reset_date: "2027-01-01",
        quota_snapshots: { premium_interactions: { entitlement: 50, remaining: 0 } },
      },
      base("github-copilot"),
    );
    expect(out?.blockedUntil).toBe("2027-01-01T00:00:00.000Z");
    expect(parseCopilotUsage({ nope: 1 }, base("github-copilot"))).toBeUndefined();
    expect(parseCopilotUsage("x", base("github-copilot"))).toBeUndefined();
  });

  it("reads Kimi's plan quota and rolling windows, with numbers sent as strings", () => {
    const limits = parseKimiUsage(
      {
        usage: { limit: "100", remaining: "40", resetTime: "2026-12-24T00:00:00Z" },
        limits: [
          {
            window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
            detail: { limit: "50", remaining: "0", resetTime: "2026-12-20T14:00:00Z" },
          },
          {
            window: { duration: 7, timeUnit: "TIME_UNIT_DAY" },
            detail: { limit: 500, remaining: 400, resetTime: "2026-12-24T00:00:00Z" },
          },
        ],
      },
      base("kimi-code"),
    );
    expect(ids(limits)).toEqual([
      ["plan", 60, "ok"],
      ["5h", 100, "exhausted"],
      ["7d", 20, "ok"],
    ]);
    expect(limits?.windows[1]?.windowMinutes).toBe(300);
    expect(limits?.blockedUntil).toBe("2026-12-20T14:00:00.000Z");
    expect(parseKimiUsage({ usage: { limit: 0 } }, base("kimi-code"))).toBeUndefined();
    expect(parseKimiUsage(null, base("kimi-code"))).toBeUndefined();
  });

  it("reads Z.AI token windows and keeps the tool-call allowance from blocking chat", () => {
    const limits = parseZaiUsage(
      {
        data: {
          level: "pro",
          limits: [
            {
              type: "TOKENS_LIMIT",
              unit: 3,
              number: 5,
              percentage: 100,
              nextResetTime: NOW + 3_600_000,
            },
            { type: "TOKENS_LIMIT", unit: 6, number: 1, percentage: 12 },
            {
              type: "TIME_LIMIT",
              unit: 5,
              number: 1,
              usage: 1000,
              currentValue: 1000,
              remaining: 0,
            },
            { type: "OTHER", percentage: 5 },
            { type: "TOKENS_LIMIT", unit: 99, number: 1, percentage: 3 },
          ],
        },
      },
      base("zai-anthropic"),
    );
    expect(limits?.plan).toBe("pro");
    expect(ids(limits)).toEqual([
      ["5h", 100, "exhausted"],
      ["7d", 12, "ok"],
      ["tools:30d", 100, "exhausted"],
      ["tokens", 3, "ok"],
    ]);
    expect(limits?.windows[0]?.windowMinutes).toBe(300);
    expect(limits?.blockedUntil).toBe(new Date(NOW + 3_600_000).toISOString());
    expect(parseZaiUsage({ data: { limits: [] } }, base("zai-anthropic"))).toBeUndefined();
    expect(parseZaiUsage({}, base("zai-anthropic"))).toBeUndefined();
  });

  it("reads MiniMax remaining counts: main model is the account window, others are scoped", () => {
    const start = Date.parse("2026-12-20T10:00:00Z");
    const end = Date.parse("2026-12-20T15:00:00Z");
    const limits = parseMinimaxUsage(
      {
        model_remains: [
          {
            model_name: "MiniMax-M3",
            start_time: start,
            end_time: end,
            remains_time: end - NOW,
            current_interval_total_count: 1500,
            current_interval_usage_count: 0,
          },
          {
            model_name: "speech-hd",
            start_time: start,
            end_time: end,
            remains_time: end - NOW,
            current_interval_total_count: 100,
            current_interval_usage_count: 75,
          },
          { model_name: "image-01", current_interval_total_count: 0 },
        ],
      },
      base("minimax-code"),
    );
    expect(ids(limits)).toEqual([
      ["interval", 100, "exhausted"],
      ["interval:speech-hd", 25, "ok"],
    ]);
    expect(limits?.windows[0]).toMatchObject({ windowMinutes: 300, label: "MiniMax-M3" });
    expect(limits?.blockedUntil).toBe("2026-12-20T15:00:00.000Z");
    const scoped = parseMinimaxUsage(
      {
        model_remains: [
          {
            model_name: "MiniMax-M3",
            remains_time: 60_000,
            current_interval_total_count: 10,
            current_interval_usage_count: 10,
          },
          {
            model_name: "Speech HD",
            end_time: end,
            current_interval_total_count: 10,
            current_interval_usage_count: 0,
          },
        ],
      },
      base("minimax"),
    );
    expect(scoped?.windows[0]?.resetsAt).toBe(new Date(NOW + 60_000).toISOString());
    expect(scoped?.blockedUntil).toBeNull();
    expect(parseMinimaxUsage({ model_remains: [] }, base("minimax"))).toBeUndefined();
    expect(parseMinimaxUsage({}, base("minimax"))).toBeUndefined();
  });
});

const binding = (optionsJson?: string) =>
  ({ accountId: "work", optionsJson }) as Parameters<PlanUsage["request"]>[1];

describe("plan usage lookup", () => {
  it("addresses each provider's own host", () => {
    const url = (provider: string, options?: string) =>
      planUsage(provider)?.request("tok", binding(options)).url;
    expect(url("github-copilot")).toBe("https://api.github.com/copilot_internal/user");
    expect(
      url("github-copilot-enterprise", JSON.stringify({ route: { domain: "octo.ghe.com" } })),
    ).toBe("https://api.octo.ghe.com/copilot_internal/user");
    expect(url("kimi-code")).toBe("https://api.kimi.com/coding/v1/usages");
    expect(url("kimi-code-global")).toBe("https://api.kimi.ai/coding/v1/usages");
    expect(url("zai-anthropic")).toBe("https://api.z.ai/api/monitor/usage/quota/limit");
    expect(url("minimax-code")).toBe(
      "https://www.minimax.io/v1/api/openplatform/coding_plan/remains",
    );
    expect(url("minimax-code-cn")).toBe(
      "https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains",
    );
    expect(planUsage("github-copilot")?.request("tok", binding()).headers["authorization"]).toBe(
      "token tok",
    );
    expect(
      planUsage("kimi-code")?.request("tok", binding()).headers["x-msh-device-id"],
    ).toHaveLength(32);
    expect(planUsage("openai")).toBeUndefined();
  });
});
