import { describe, expect, it } from "vitest";
import {
  SUBAGENT_COMPLETION_ENTRY,
  SUBAGENT_USAGE_ENTRY,
  SubagentUsageAccountant,
} from "../src/index.ts";

describe("subagent usage accountant", () => {
  it("emits a bounded heartbeat and one completion for an ended child", () => {
    let now = 100;
    const entries: Array<{ type: string; data: unknown }> = [];
    const accountant = new SubagentUsageAccountant({
      now: () => now,
      appendEntry: (type, data) => entries.push({ type, data }),
      heartbeatMs: 0,
    });
    const account = accountant.begin("worker", "model");
    account.observe({
      input: 2,
      output: 3,
      cacheRead: 4,
      cacheWrite: 5,
      provider: "openrouter",
      model: "model",
      costUsd: 1,
    });
    now += 7;
    account.end();
    account.end();
    expect(entries).toEqual([
      {
        type: SUBAGENT_USAGE_ENTRY,
        data: { active: 1, outputTokens: 3, tokensLast10s: 3, activeCostUsd: 1, at: 100 },
      },
      {
        type: SUBAGENT_COMPLETION_ENTRY,
        data: {
          agent: "worker",
          model: "model",
          input: 2,
          output: 3,
          cacheRead: 4,
          cacheWrite: 5,
          costUsd: 1,
          durationMs: 7,
        },
      },
      {
        type: SUBAGENT_USAGE_ENTRY,
        data: { active: 0, outputTokens: 3, tokensLast10s: 3, activeCostUsd: 0, at: 107 },
      },
    ]);
  });

  it("keeps subscription child usage out of billed cost", () => {
    const entries: Array<{ type: string; data: unknown }> = [];
    const accountant = new SubagentUsageAccountant({
      now: () => 100,
      appendEntry: (type, data) => entries.push({ type, data }),
      isOAuth: (provider) => provider === "anthropic",
    });
    const account = accountant.begin("worker", "anthropic/model");
    account.observe({
      input: 2,
      output: 3,
      cacheRead: 0,
      cacheWrite: 0,
      provider: "anthropic",
      model: "model",
      costUsd: 4,
    });
    account.end();

    expect(entries.find((entry) => entry.type === SUBAGENT_COMPLETION_ENTRY)?.data).toMatchObject({
      costUsd: 0,
    });
  });
});
