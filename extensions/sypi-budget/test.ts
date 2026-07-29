import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import { type BudgetSource, ConversationLedger, planPrefix, valueDensity } from "./budget.ts";
import { DEFAULT_BUDGET_CONFIG } from "./config.ts";
import { EstimatorDrift, formatDrift } from "./drift.ts";
import { REFERENCE_SAMPLES } from "./fixtures.ts";
import { classifyChange, registerBudget } from "./index.ts";
import {
  DEFAULT_CACHE_MULTIPLIERS,
  formatInvalidationReceipt,
  INVALIDATION_EVENTS,
  invalidationEvent,
  priceInvalidation,
  rewritePremiumUsd,
  rewriteTokens,
  type SegmentSizes,
  SEGMENT_ORDER,
} from "./invalidation.ts";
import { carveSources, mcpServerOf } from "./sources.ts";
import {
  estimateTokens,
  PREFIX_AGGREGATE_BOUND,
  TOKEN_ERROR_BOUND,
  TOKENIZER_FAMILIES,
  tokenizerFamily,
  worstCaseTokens,
} from "./tokenizer.ts";

const SIZES: SegmentSizes = { tools: 18_000, system: 3_000, messages: 9_000 };

function source(over: Partial<BudgetSource> & { id: string }): BudgetSource {
  return {
    label: over.id,
    required: false,
    value: 50,
    estimate: 1000,
    worstCase: 1350,
    ...over,
  };
}

describe("preflight estimator", () => {
  it("reproduces recorded tokenizations within the published per-sample bound", () => {
    for (const family of TOKENIZER_FAMILIES) {
      const bound = TOKEN_ERROR_BOUND[family];
      for (const sample of REFERENCE_SAMPLES) {
        const truth = sample.counts[family];
        const error = Math.abs(estimateTokens(sample.text, family) - truth) / truth;
        expect(
          error,
          `${family}/${sample.id} (${sample.role}) drifted to ${(error * 100).toFixed(1)}%`,
        ).toBeLessThanOrEqual(bound);
      }
    }
  });

  it("holds the aggregate bound over the holdout corpus, which fitting never saw", () => {
    const holdout = REFERENCE_SAMPLES.filter((sample) => sample.role === "holdout");
    expect(holdout.length).toBeGreaterThan(15);
    for (const family of TOKENIZER_FAMILIES) {
      let estimated = 0;
      let truth = 0;
      for (const sample of holdout) {
        estimated += estimateTokens(sample.text, family);
        truth += sample.counts[family];
      }
      const error = Math.abs(estimated - truth) / truth;
      expect(error, `${family} aggregate ${(error * 100).toFixed(2)}%`).toBeLessThanOrEqual(
        PREFIX_AGGREGATE_BOUND,
      );
    }
  });

  it("beats the chars/4 estimator it replaces on both worst case and aggregate", () => {
    const holdout = REFERENCE_SAMPLES.filter((sample) => sample.role === "holdout");
    let worstOurs = 0;
    let worstChars4 = 0;
    let ours = 0;
    let chars4 = 0;
    let truth = 0;
    for (const sample of holdout) {
      const actual = sample.counts.claude;
      const mine = estimateTokens(sample.text, "claude");
      const naive = Math.ceil(sample.text.length / 4);
      worstOurs = Math.max(worstOurs, Math.abs(mine - actual) / actual);
      worstChars4 = Math.max(worstChars4, Math.abs(naive - actual) / actual);
      ours += mine;
      chars4 += naive;
      truth += actual;
    }
    expect(worstOurs).toBeLessThan(worstChars4);
    expect(Math.abs(ours - truth) / truth).toBeLessThan(Math.abs(chars4 - truth) / truth);
  });

  it("is deterministic and additive over concatenation within a bounded slack", () => {
    const a = "export function planPrefix(sources, budget) {";
    const b = "\n  return { admitted: [], spent: 0 };\n}";
    expect(estimateTokens(a)).toBe(estimateTokens(a));
    const split = estimateTokens(a) + estimateTokens(b);
    const joined = estimateTokens(a + b);
    expect(Math.abs(split - joined)).toBeLessThanOrEqual(2);
  });

  it("returns zero only for empty input", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens(" ")).toBeGreaterThan(0);
    expect(estimateTokens("a")).toBe(1);
  });

  it("maps model ids to the family they are counted with", () => {
    expect(tokenizerFamily("claude-opus-5")).toBe("claude");
    expect(tokenizerFamily("claude-fable-5")).toBe("claude");
    expect(tokenizerFamily("gpt-4o")).toBe("o200k");
    expect(tokenizerFamily("gpt-3.5-turbo")).toBe("cl100k");
    expect(tokenizerFamily("deepseek-chat")).toBe("cl100k");
    expect(tokenizerFamily(undefined)).toBe("claude");
  });

  it("inflates the worst case by exactly the published bound", () => {
    expect(worstCaseTokens(1000, "claude")).toBe(Math.ceil(1000 * (1 + TOKEN_ERROR_BOUND.claude)));
    expect(worstCaseTokens(1000, "claude")).toBeGreaterThan(1000);
  });
});

describe("prefix budget", () => {
  it("cannot admit past the budget", () => {
    const sources = Array.from({ length: 40 }, (_, i) =>
      source({ id: `s${i}`, value: (i % 7) + 1, estimate: 200 + i * 37, worstCase: 270 + i * 50 }),
    );
    for (const budget of [0, 500, 1000, 5000, 12_000]) {
      const plan = planPrefix(sources, budget);
      expect(plan.spent).toBeLessThanOrEqual(budget);
      expect(plan.overflow).toBe(0);
    }
  });

  it("reports required overflow instead of silently exceeding", () => {
    const plan = planPrefix(
      [source({ id: "system-prompt", required: true, worstCase: 9000, estimate: 6600 })],
      4000,
    );
    expect(plan.spent).toBe(9000);
    expect(plan.overflow).toBe(5000);
  });

  it("ranks by value per token, not by raw value", () => {
    const cheap = source({ id: "cheap", value: 30, worstCase: 100 });
    const rich = source({ id: "rich", value: 90, worstCase: 9000 });
    expect(valueDensity(cheap)).toBeGreaterThan(valueDensity(rich));
    const plan = planPrefix([rich, cheap], 200);
    expect(plan.admitted.map((s) => s.id)).toEqual(["cheap"]);
  });

  it("skips an oversized source rather than stopping at it", () => {
    const plan = planPrefix(
      [
        source({ id: "huge", value: 100, worstCase: 50_000 }),
        source({ id: "small", value: 1, worstCase: 100 }),
      ],
      1000,
    );
    expect(plan.admitted.map((s) => s.id)).toEqual(["small"]);
  });

  it("logs a reason for every source, admitted or not", () => {
    const plan = planPrefix(
      [
        source({ id: "keep", value: 80, worstCase: 100 }),
        source({ id: "drop", value: 10, worstCase: 90_000 }),
        source({ id: "worthless", value: 0, worstCase: 10 }),
        source({ id: "empty", value: 50, worstCase: 0, estimate: 0 }),
      ],
      500,
    );
    expect(plan.decisions).toHaveLength(4);
    for (const decision of plan.decisions) expect(decision.reason).not.toBe("");
    const byId = new Map(plan.decisions.map((d) => [d.sourceId, d.outcome]));
    expect(byId.get("keep")).toBe("admitted");
    expect(byId.get("drop")).toBe("excluded-over-budget");
    expect(byId.get("worthless")).toBe("excluded-no-value");
    expect(byId.get("empty")).toBe("excluded-empty");
  });

  it("is deterministic across input order", () => {
    const sources = Array.from({ length: 12 }, (_, i) =>
      source({ id: `s${i}`, value: 10 + (i % 3), worstCase: 100 + (i % 4) * 10 }),
    );
    const forward = planPrefix(sources, 700).admitted.map((s) => s.id);
    const backward = planPrefix(sources.toReversed(), 700).admitted.map((s) => s.id);
    expect(forward).toEqual(backward);
  });
});

describe("conversation budget is cumulative, not a per-turn cap", () => {
  const limits = { limit: 10_000, reserveOutput: 1_000 };

  it("refuses an append a per-turn cap would allow, once the window is full", () => {
    const ledger = new ConversationLedger(limits, 2_000);
    const perTurnCap = 1_000;
    let admittedUnderCumulative = 0;

    for (let turn = 0; turn < 30; turn += 1) {
      const item = { id: `t${turn}`, kind: "tool-result" as const, worstCase: 500 };
      // Every append is far under any per-turn cap, so a per-turn budget admits
      // all thirty; the cumulative ledger stops once the window is full.
      expect(item.worstCase).toBeLessThan(perTurnCap);
      if (ledger.admits(item).admitted) {
        ledger.append(item);
        admittedUnderCumulative += 1;
      }
    }

    expect(admittedUnderCumulative).toBe(18);
    expect(admittedUnderCumulative).toBeLessThan(30);
    expect(ledger.resident()).toBe(9_000);
    expect(ledger.headroom()).toBe(0);
  });

  it("counts prior turns in every later request", () => {
    const ledger = new ConversationLedger(limits, 2_000);
    ledger.append({ id: "a", kind: "tool-result", worstCase: 3_000 });
    expect(ledger.requestTokens()).toBe(5_000);
    ledger.append({ id: "b", kind: "message", worstCase: 1_000 });
    // The second turn appended 1000, but the request carries 6000 — the prior
    // tool result is still resident and still re-sent.
    expect(ledger.requestTokens()).toBe(6_000);
  });

  it("releases on compaction and frees exactly what it held", () => {
    const ledger = new ConversationLedger(limits, 0);
    ledger.append({ id: "a", kind: "tool-result", worstCase: 4_000 });
    ledger.append({ id: "b", kind: "tool-result", worstCase: 2_000 });
    expect(ledger.release(["a"])).toBe(4_000);
    expect(ledger.resident()).toBe(2_000);
    expect(ledger.release(["missing"])).toBe(0);
  });

  it("re-appending an id replaces its cost rather than double counting", () => {
    const ledger = new ConversationLedger(limits, 0);
    ledger.append({ id: "a", kind: "message", worstCase: 500 });
    ledger.append({ id: "a", kind: "message", worstCase: 800 });
    expect(ledger.resident()).toBe(800);
  });

  it("ranks resident items by what they cost every request", () => {
    const ledger = new ConversationLedger(limits, 0);
    ledger.append({ id: "small", kind: "message", worstCase: 100 });
    ledger.append({ id: "big", kind: "tool-result", worstCase: 5_000 });
    expect(ledger.ranked().map((item) => item.id)).toEqual(["big", "small"]);
  });

  it("reports pressure between zero and one", () => {
    const ledger = new ConversationLedger(limits, 0);
    expect(ledger.pressure()).toBe(0);
    ledger.append({ id: "a", kind: "message", worstCase: 9_000 });
    expect(ledger.pressure()).toBe(1);
  });
});

describe("prefix-invalidation catalogue", () => {
  it("enumerates every event the ticket names, with a stated mitigation", () => {
    const ids = INVALIDATION_EVENTS.map((event) => event.id);
    for (const required of [
      "mcp-server-added",
      "mcp-server-reconnected",
      "mcp-server-removed",
      "dynamic-tool-registered",
      "reload",
      "profile-change",
      "model-change",
      "compaction",
    ]) {
      expect(ids).toContain(required);
    }
    expect(new Set(ids).size).toBe(ids.length);
    for (const event of INVALIDATION_EVENTS) {
      expect(event.mitigation).not.toBe("");
      expect(event.trigger).not.toBe("");
      expect(event.label).toBe(event.label.toLowerCase());
      expect(event.label.endsWith(".")).toBe(false);
    }
  });

  it("says compaction is not the only announced-worthy rewrite", () => {
    const announced = INVALIDATION_EVENTS.filter((event) => event.announcedToday);
    expect(announced.map((event) => event.id)).toEqual(["compaction"]);
    expect(INVALIDATION_EVENTS.length).toBeGreaterThan(announced.length);
  });

  it("costs a segment change as that segment plus everything after it", () => {
    expect(SEGMENT_ORDER).toEqual(["tools", "system", "messages"]);
    expect(rewriteTokens(invalidationEvent("reload"), SIZES)).toBe(30_000);
    expect(rewriteTokens(invalidationEvent("context-file-change"), SIZES)).toBe(12_000);
    expect(rewriteTokens(invalidationEvent("compaction"), SIZES)).toBe(9_000);
  });

  it("costs a tool-list change strictly more than a compaction", () => {
    expect(rewriteTokens(invalidationEvent("mcp-server-added"), SIZES)).toBeGreaterThan(
      rewriteTokens(invalidationEvent("compaction"), SIZES),
    );
  });

  it("charges nothing now for a removal the host defers to reload", () => {
    const receipt = priceInvalidation("mcp-server-removed", SIZES, 5);
    expect(receipt.tokens).toBe(0);
    expect(formatInvalidationReceipt(receipt)).toContain("until the next reload");
  });

  it("prices the write premium, not the full write", () => {
    const usd = rewritePremiumUsd(1_000_000, 5, DEFAULT_CACHE_MULTIPLIERS);
    expect(usd).toBeCloseTo(5 * (1.25 - 0.1), 6);
  });

  it("omits a price when the model rate is unknown or unmetered", () => {
    expect(priceInvalidation("reload", SIZES, undefined).usd).toBeUndefined();
    expect(priceInvalidation("reload", SIZES, 0).usd).toBeUndefined();
    expect(formatInvalidationReceipt(priceInvalidation("reload", SIZES, undefined))).not.toContain(
      "$",
    );
  });

  it("renders a receipt naming what happened and what it cost", () => {
    const line = formatInvalidationReceipt(priceInvalidation("model-change", SIZES, 5));
    expect(line).toBe("cache: model change - rewrote 30k tokens, about $0.1725");
  });

  it("rejects an unknown event id", () => {
    // @ts-expect-error deliberately outside the union
    expect(() => invalidationEvent("nope")).toThrow(/unknown prefix-invalidation event/u);
  });
});

describe("change classification", () => {
  const base = { model: "claude-opus-5", tools: "t0", toolNames: "read\nwrite", system: "s0" };

  it("puts model ahead of everything else", () => {
    expect(classifyChange(base, { ...base, model: "gpt-4o", tools: "t1", system: "s1" })).toBe(
      "model-change",
    );
  });

  it("names a reconnect when the tool set is identical but the bytes moved", () => {
    expect(classifyChange(base, { ...base, tools: "t1" })).toBe("mcp-server-reconnected");
  });

  it("names an mcp add when a namespaced tool appears", () => {
    expect(
      classifyChange(base, { ...base, tools: "t1", toolNames: "atlassian__jira\nread\nwrite" }),
    ).toBe("mcp-server-added");
  });

  it("names a dynamic registration when a plain tool appears", () => {
    expect(classifyChange(base, { ...base, tools: "t1", toolNames: "read\nsurvey\nwrite" })).toBe(
      "dynamic-tool-registered",
    );
  });

  it("names a reload when the system prompt moves with the tools", () => {
    expect(
      classifyChange(base, { ...base, tools: "t1", toolNames: "read\nsurvey", system: "s1" }),
    ).toBe("reload");
  });

  it("returns nothing when the prefix is unchanged", () => {
    expect(classifyChange(base, { ...base })).toBeUndefined();
  });
});

describe("estimator drift", () => {
  it("reports no correction until enough samples exist", () => {
    const drift = new EstimatorDrift();
    drift.record({ family: "claude", estimated: 100, reported: 150 });
    expect(drift.correction("claude")).toBe(1);
    expect(drift.report("o200k")).toBeUndefined();
  });

  it("corrects systematic bias once samples accumulate", () => {
    const drift = new EstimatorDrift();
    for (let i = 0; i < 10; i += 1) {
      drift.record({ family: "claude", estimated: 1000, reported: 1100 });
    }
    expect(drift.correction("claude")).toBeCloseTo(1.1, 6);
  });

  it("flags a breach when observed error outgrows the published bound", () => {
    const drift = new EstimatorDrift();
    drift.record({ family: "claude", estimated: 100, reported: 1000 });
    const report = drift.report("claude");
    expect(report?.boundBreached).toBe(true);
    expect(formatDrift(report)).toContain("over the stated bound");
  });

  it("stays quiet when the estimator is inside its bound", () => {
    const drift = new EstimatorDrift();
    drift.record({ family: "claude", estimated: 1000, reported: 1050 });
    const report = drift.report("claude");
    expect(report?.boundBreached).toBe(false);
    expect(formatDrift(report)).toContain("within the stated bound");
  });

  it("ignores non-positive samples", () => {
    const drift = new EstimatorDrift();
    drift.record({ family: "claude", estimated: 0, reported: 10 });
    drift.record({ family: "claude", estimated: 10, reported: 0 });
    expect(drift.report("claude")).toBeUndefined();
    expect(formatDrift(undefined)).toBeUndefined();
  });
});

describe("source carving", () => {
  it("groups mcp tools by server and marks host tools required", () => {
    const sources = carveSources({
      systemPrompt: "you are an assistant",
      tools: [
        { name: "read", description: "read a file", parametersJson: "{}", guidelines: [] },
        {
          name: "atlassian__jira_search",
          description: "search jira",
          parametersJson: '{"q":"string"}',
          guidelines: [],
        },
        {
          name: "mcp__atlassian__jira_create",
          description: "create an issue",
          parametersJson: "{}",
          guidelines: [],
        },
      ],
      family: "claude",
      values: {},
    });
    const byId = new Map(sources.map((s) => [s.id, s]));
    expect(byId.get("system-prompt")?.required).toBe(true);
    expect(byId.get("builtin-tools")?.required).toBe(true);
    expect(byId.get("mcp:atlassian")?.required).toBe(false);
    expect(sources).toHaveLength(3);
    for (const s of sources) expect(s.worstCase).toBeGreaterThanOrEqual(s.estimate);
  });

  it("honours per-source value overrides from the profile", () => {
    const sources = carveSources({
      systemPrompt: "prompt",
      tools: [{ name: "svc__thing", description: "d", parametersJson: "{}", guidelines: [] }],
      family: "claude",
      values: { "mcp:svc": 95 },
    });
    expect(sources.find((s) => s.id === "mcp:svc")?.value).toBe(95);
  });

  it("reads a server name from both mcp tool-name shapes", () => {
    expect(mcpServerOf("atlassian__search")).toBe("atlassian");
    expect(mcpServerOf("mcp__atlassian__search")).toBe("atlassian");
    expect(mcpServerOf("read")).toBeUndefined();
  });
});

describe("registration", () => {
  it("registers one command and no model-facing tool", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => DEFAULT_BUDGET_CONFIG });
    expect(h.pi.getAllTools()).toHaveLength(0);
    await h.runCommand("budget", "");
    expect(h.notifications.at(-1)?.message).toContain("prefix not sealed yet");
  });

  it("seals the prefix on the first assembly and reports it", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => DEFAULT_BUDGET_CONFIG });
    await h.emit("session_start", { type: "session_start" });
    await h.emit("context", { type: "context", messages: [{ content: "hello there" }] });
    await h.runCommand("budget", "");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("system prompt");
    expect(message).toContain("worst-case");
  });

  it("surfaces a receipt when the prefix is rewritten mid-session", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => DEFAULT_BUDGET_CONFIG });
    await h.emit("session_start", { type: "session_start" });
    await h.emit("context", { type: "context", messages: [{ content: "first" }] });
    h.pi.registerTool({
      name: "atlassian__jira_search",
      label: "jira search",
      description: "search jira issues",
      parameters: { q: "string" },
      execute: () => Promise.resolve({ content: [], details: undefined }),
    });
    await h.emit("context", { type: "context", messages: [{ content: "second" }] });
    const warning = h.notifications.find((n) => n.message.startsWith("cache: mcp server added"));
    expect(warning?.level).toBe("warning");
  });

  it("stays silent when announce is off", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => ({ ...DEFAULT_BUDGET_CONFIG, announce: false }) });
    await h.emit("session_start", { type: "session_start" });
    await h.emit("context", { type: "context", messages: [{ content: "first" }] });
    await h.emit("session_compact", { type: "session_compact" });
    expect(h.notifications).toHaveLength(0);
  });

  it("records a drift sample from provider-reported usage", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => DEFAULT_BUDGET_CONFIG });
    await h.emit("session_start", { type: "session_start" });
    await h.emit("context", {
      type: "context",
      messages: [{ content: "a longer user turn here" }],
    });
    await h.emit("turn_end", { type: "turn_end" });
    await h.runCommand("budget", "");
    expect(h.notifications.at(-1)?.message).toContain("estimator");
  });
});
