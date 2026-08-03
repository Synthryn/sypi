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
    account.observe({ input: 2, output: 3, cacheRead: 4, cacheWrite: 5 });
    now += 7;
    account.end();
    account.end();
    expect(entries).toEqual([
      {
        type: SUBAGENT_USAGE_ENTRY,
        data: { active: 1, outputTokens: 3, tokensLast10s: 3, at: 100 },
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
          durationMs: 7,
        },
      },
    ]);
  });
});
