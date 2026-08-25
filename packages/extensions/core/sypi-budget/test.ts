import { describe, expect, it } from "vitest";
import {
  countTokens,
  describeCount,
  estimateTokens,
  PREFIX_AGGREGATE_BOUND,
  resolveTokenizer,
  TOKEN_ERROR_BOUND,
  TOKENIZER_FAMILIES,
  tokenizerFamily,
  UNKNOWN_MODEL_BOUND,
  worstCaseTokens,
} from "@synthryn/sypi-ai";
import { createHarness } from "../../../../test/harness.ts";
import { contributions, formatReconciliation, largestReducible, reconcile } from "./attribution.ts";
import {
  DEFAULT_BREAKPOINT_LIMIT,
  formatBreakpointPlan,
  planBreakpoints,
  type RequestShape,
} from "./breakpoints.ts";
import { type BudgetSource, ConversationLedger, planPrefix, valueDensity } from "./budget.ts";
import { CacheHistory, classifyCache, formatCacheVerdict, isNotable } from "./cachestate.ts";
import { DEFAULT_BUDGET_CONFIG } from "./config.ts";
import { EstimatorDrift, formatDrift } from "./drift.ts";
import { REFERENCE_SAMPLES } from "./fixtures.ts";
import { announcesCache, classifyChange, registerBudget } from "./index.ts";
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

const SIZES: SegmentSizes = { tools: 18_000, system: 3_000, messages: 9_000 };

/** The subscription-OAuth shape, which is the one that saturates the breakpoints. */
const OAUTH_SHAPE: RequestShape = {
  oauthIdentity: true,
  hasTools: true,
  toolsCacheable: true,
  hasMessages: true,
  caching: true,
};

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

  it("keeps credential-shaped literals out of the corpus, which ships in the tarball", () => {
    // A sample that merely looks like a key still trips a downstream secret
    // scanner and still teaches the pattern, and nobody reading the published
    // package can tell it was never real.
    const credentialShapes = [
      /sk-ant-[a-z0-9]+-/i,
      /sk-[a-z0-9]{20,}/i,
      /gh[pousr]_[A-Za-z0-9]{20,}/,
      /GOCSPX-/,
      /AKIA[0-9A-Z]{16}/,
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    ];
    for (const sample of REFERENCE_SAMPLES) {
      for (const shape of credentialShapes) {
        expect(shape.test(sample.text), `${sample.id} matches ${String(shape)}`).toBe(false);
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

  it("clears the complete resident window before a host-context rebuild", () => {
    const ledger = new ConversationLedger(limits, 2_000);
    ledger.append({ id: "a", kind: "tool-result", worstCase: 4_000 });
    ledger.append({ id: "b", kind: "message", worstCase: 2_000 });
    ledger.clear();
    expect(ledger.resident()).toBe(0);
    expect(ledger.requestTokens()).toBe(2_000);
    expect(ledger.ranked()).toEqual([]);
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
    // Two segments are always `<server>__<tool>`, even when the server is
    // literally "mcp" — the same answer sypi-context's /tokens audit gives, so
    // the two reports cannot attribute one tool to two different servers.
    expect(mcpServerOf("mcp__foo")).toBe("mcp");
    expect(mcpServerOf("mcp__")).toBe("mcp");
    expect(mcpServerOf("__search")).toBeUndefined();
  });
});

describe("registration", () => {
  it("registers one command and no model-facing tool", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => DEFAULT_BUDGET_CONFIG });
    expect(h.pi.getAllTools()).toHaveLength(0);
    await h.runCommand("budget", "");
    expect(h.notifications.at(-1)?.message).toContain("prefix: not sealed yet");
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

describe("counting chain", () => {
  it("prefers a provider count over any local estimate", () => {
    const count = countTokens("a much longer piece of text than 7 tokens", {
      model: "claude-opus-5",
      reported: 7,
    });
    expect(count.source).toBe("provider");
    expect(count.tokens).toBe(7);
    expect(count.bound).toBe(0);
    expect(count.worstCase).toBe(7);
    expect(describeCount(count)).toContain("exact");
  });

  it("uses the model's own tokenizer when the model maps to one", () => {
    const count = countTokens("export function planPrefix() {}", { model: "gpt-4o" });
    expect(count.source).toBe("tokenizer");
    expect(count.family).toBe("o200k");
    expect(count.bound).toBe(TOKEN_ERROR_BOUND.o200k);
  });

  it("falls back conservatively for an unknown model and says so", () => {
    const count = countTokens("some prompt text", { model: "some-vendor/brand-new-9" });
    expect(count.source).toBe("estimate");
    expect(count.bound).toBe(UNKNOWN_MODEL_BOUND);
    expect(count.bound).toBeGreaterThan(TOKEN_ERROR_BOUND.cl100k);
    expect(describeCount(count)).toContain("not calibrated");
    expect(resolveTokenizer("some-vendor/brand-new-9").calibrated).toBe(false);
  });

  it("honours a profile override for a model the table has never seen", () => {
    const overrides = { "brand-new-9": "o200k" } as const;
    const count = countTokens("some prompt text", {
      model: "some-vendor/brand-new-9",
      families: overrides,
    });
    expect(count.source).toBe("tokenizer");
    expect(count.family).toBe("o200k");
    expect(tokenizerFamily("some-vendor/brand-new-9", overrides)).toBe("o200k");
  });

  it("applies a reconciliation correction to the estimate", () => {
    const plain = countTokens("a sentence of ordinary prose here", { model: "claude-opus-5" });
    const corrected = countTokens("a sentence of ordinary prose here", {
      model: "claude-opus-5",
      correction: 2,
    });
    expect(corrected.tokens).toBe(plain.tokens * 2);
  });

  it("spends the worst case, never the point estimate", () => {
    const count = countTokens("prompt text of some length", { model: "claude-opus-5" });
    expect(count.worstCase).toBe(Math.ceil(count.tokens * (1 + count.bound)));
    expect(count.worstCase).toBeGreaterThan(count.tokens);
  });
});

describe("cache breakpoints", () => {
  it("spends every allowed breakpoint on the subscription path", () => {
    const plan = planBreakpoints(OAUTH_SHAPE, DEFAULT_BREAKPOINT_LIMIT);
    expect(plan.placed).toHaveLength(4);
    expect(plan.free).toBe(0);
    expect(formatBreakpointPlan(plan)).toContain("displace one");
  });

  it("leaves one free on the plain-key path", () => {
    const plan = planBreakpoints({ ...OAUTH_SHAPE, oauthIdentity: false });
    expect(plan.placed).toHaveLength(3);
    expect(plan.free).toBe(1);
  });

  it("does not count the identity marker as sealing the system segment", () => {
    const plan = planBreakpoints(OAUTH_SHAPE);
    const identity = plan.placed.find((point) => point.id === "system-identity");
    expect(identity?.sealsSegment).toBe(false);
    const system = plan.alignment.find((row) => row.segment === "system");
    expect(system?.breakpoint).toBe("system-end");
  });

  it("leaves tools unsealed when the provider rejects markers on them", () => {
    const plan = planBreakpoints({ ...OAUTH_SHAPE, toolsCacheable: false });
    const tools = plan.alignment.find((row) => row.segment === "tools");
    expect(tools?.breakpoint).toBeUndefined();
    expect(formatBreakpointPlan(plan)).toContain("tools unsealed");
  });

  it("names the uncached path explicitly rather than reporting a degraded cache", () => {
    const plan = planBreakpoints({ ...OAUTH_SHAPE, caching: false });
    expect(plan.uncached).toBe(true);
    expect(plan.placed).toHaveLength(0);
    expect(formatBreakpointPlan(plan)).toContain("full input price");
  });

  it("aligns every budget segment with the marker that seals it", () => {
    const plan = planBreakpoints(OAUTH_SHAPE);
    expect(plan.alignment.map((row) => row.breakpoint)).toEqual([
      "tools-end",
      "system-end",
      "conversation-end",
    ]);
  });
});

describe("cache state", () => {
  const turn = { read: 0, write: 0, uncachedInput: 0, cause: undefined, hadEntry: true };

  it("names a first write rather than blaming the user for a miss", () => {
    const verdict = classifyCache({ ...turn, write: 9_000, hadEntry: false });
    expect(verdict.state).toBe("miss");
    expect(verdict.remedy).toBeUndefined();
  });

  it("tells an expiry apart from a rewrite by whether the prefix changed", () => {
    const stale = classifyCache({ ...turn, write: 9_000 });
    expect(stale.state).toBe("stale");
    expect(stale.detail).toContain("nothing changed");
    const reset = classifyCache({ ...turn, write: 9_000, cause: "mcp-server-added" });
    expect(reset.state).toBe("reset");
    expect(reset.remedy).toBe(invalidationEvent("mcp-server-added").mitigation);
  });

  it("states a remedy for every state a user can act on", () => {
    for (const sample of [
      classifyCache({ ...turn, write: 9_000 }),
      classifyCache({ ...turn, write: 9_000, cause: "reload" }),
      classifyCache({ ...turn, uncachedInput: 4_000 }),
    ]) {
      expect(isNotable(sample.state)).toBe(true);
      expect(sample.remedy).not.toBe("");
      expect(sample.remedy).toBeDefined();
    }
  });

  it("reads a steady turn as a partial hit, not a miss", () => {
    expect(classifyCache({ ...turn, read: 30_000, write: 900 }).state).toBe("partial");
    expect(classifyCache({ ...turn, read: 30_000 }).state).toBe("hit");
  });

  it("calls a turn with no cache activity at all uncached", () => {
    const verdict = classifyCache({ ...turn, uncachedInput: 4_000 });
    expect(verdict.state).toBe("uncached");
    expect(formatCacheVerdict(verdict)).toContain("full input price");
  });

  it("rolls the session up without inventing a rate it has not measured", () => {
    const history = new CacheHistory();
    expect(history.hitRate()).toBeUndefined();
    expect(history.summary()).toBe("no turns measured yet");
    history.record(classifyCache({ ...turn, read: 9_000, write: 1_000 }));
    history.record(classifyCache({ ...turn, write: 9_000 }));
    expect(history.hitRate()).toBeCloseTo(9_000 / 19_000, 6);
    expect(history.summary()).toContain("1 stale");
    expect(history.count("partial")).toBe(1);
  });

  it("stays quiet on a hit and speaks on a change under the default setting", () => {
    expect(announcesCache("changes", false)).toBe(false);
    expect(announcesCache("changes", true)).toBe(true);
    expect(announcesCache("always", false)).toBe(true);
    expect(announcesCache("never", true)).toBe(false);
    expect(DEFAULT_BUDGET_CONFIG.announceCache).toBe("changes");
  });
});

describe("per-source attribution", () => {
  const tools = [
    {
      name: "read",
      description: "read a file",
      parametersJson: '{"path":"string"}',
      guidelines: [],
    },
    {
      name: "write",
      description: "write a file",
      parametersJson: '{"path":"string"}',
      guidelines: [],
    },
    {
      name: "atlassian__jira_search",
      description: "search jira issues by jql",
      parametersJson: '{"jql":"string","limit":"number"}',
      guidelines: [],
    },
  ];

  function plan(budget = 100_000) {
    return planPrefix(
      carveSources({ systemPrompt: "you are an assistant", tools, family: "claude", values: {} }),
      budget,
    );
  }

  it("prices every tool inside its group, not just the group", () => {
    const sources = carveSources({
      systemPrompt: "prompt",
      tools,
      family: "claude",
      values: {},
    });
    const builtin = sources.find((entry) => entry.id === "builtin-tools");
    expect(builtin?.parts?.map((part) => part.id)).toEqual(
      expect.arrayContaining(["tool:read", "tool:write"]),
    );
    for (const part of builtin?.parts ?? []) expect(part.estimate).toBeGreaterThan(0);
  });

  it("emits parts largest first so the expensive one reads first", () => {
    const sources = carveSources({ systemPrompt: "p", tools, family: "claude", values: {} });
    const parts = sources.find((s) => s.id === "builtin-tools")?.parts ?? [];
    for (let i = 1; i < parts.length; i += 1) {
      expect(parts[i - 1]?.worstCase).toBeGreaterThanOrEqual(parts[i]?.worstCase ?? 0);
    }
  });

  it("attributes every admitted source, with group shares summing to one", () => {
    const rows = contributions(plan());
    const groups = rows.filter((row) => row.parent === undefined);
    expect(groups.length).toBeGreaterThan(1);
    const total = groups.reduce((sum, row) => sum + row.share, 0);
    expect(total).toBeCloseTo(1, 6);
  });

  it("reconciles the breakdown against the prefix counted as one string", () => {
    const built = plan();
    const measured = built.estimate;
    const report = reconcile(built, measured);
    expect(report.complete).toBe(true);
    expect(report.residue).toBe(0);
    expect(formatReconciliation(report)).toContain("attributed");
  });

  it("reports an unaccounted prefix instead of absorbing it", () => {
    const built = plan();
    const report = reconcile(built, built.estimate * 2);
    expect(report.complete).toBe(false);
    expect(report.residue).toBeGreaterThan(0);
    expect(formatReconciliation(report)).toContain("past the");
  });

  it("names the largest contributor a user can actually drop", () => {
    const rows = contributions(plan());
    const biggest = largestReducible(rows);
    expect(biggest?.id).toBe("mcp:atlassian");
    expect(biggest?.reducible).toBe(true);
  });

  it("never names a required source as the reducible one", () => {
    const rows = contributions(
      planPrefix(
        carveSources({
          systemPrompt: "a very long system prompt ".repeat(200),
          tools: tools.slice(0, 2),
          family: "claude",
          values: {},
        }),
        100_000,
      ),
    );
    expect(largestReducible(rows)).toBeUndefined();
  });
});

describe("cumulative budget release valve", () => {
  const limits = { limit: 10_000, reserveOutput: 1_000 };

  it("plans the smallest release that clears the threshold, largest first", () => {
    const ledger = new ConversationLedger(limits, 0);
    ledger.append({ id: "big", kind: "tool-result", worstCase: 5_000 });
    ledger.append({ id: "mid", kind: "tool-result", worstCase: 3_000 });
    ledger.append({ id: "small", kind: "message", worstCase: 800 });
    expect(ledger.overBudget()).toBe(false);
    // Releasing `big` alone drops resident to 3,800, under the 4,500 ceiling —
    // the plan stops there rather than freeing everything it could.
    expect(ledger.releasePlan(0.5).map((item) => item.id)).toEqual(["big"]);
    expect(ledger.releasePlan(0.1).map((item) => item.id)).toEqual(["big", "mid"]);
  });

  it("plans nothing when the window is under the threshold", () => {
    const ledger = new ConversationLedger(limits, 0);
    ledger.append({ id: "a", kind: "message", worstCase: 500 });
    expect(ledger.releasePlan(0.9)).toEqual([]);
  });

  it("asks the host to compact once when the window fills, not every turn", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, {
      readConfig: () => ({
        ...DEFAULT_BUDGET_CONFIG,
        conversationTokens: 200,
        reserveOutputTokens: 0,
        compactAtPressure: 0.5,
      }),
    });
    await h.emit("session_start", { type: "session_start" });
    const messages = [{ role: "user", content: "a fairly long user turn ".repeat(40) }];
    await h.emit("context", { type: "context", messages });
    await h.emit("context", { type: "context", messages });
    expect(h.compactCalls).toHaveLength(1);
    expect(h.notifications.some((n) => n.message.includes("compacting to release"))).toBe(true);
  });

  it("names the remedy instead of compacting when auto-compaction is off", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, {
      readConfig: () => ({
        ...DEFAULT_BUDGET_CONFIG,
        conversationTokens: 200,
        reserveOutputTokens: 0,
        compactAtPressure: 0.5,
        autoCompact: false,
      }),
    });
    await h.emit("session_start", { type: "session_start" });
    await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "a fairly long user turn ".repeat(40) }],
    });
    expect(h.compactCalls).toHaveLength(0);
    expect(h.notifications.some((n) => n.message.includes("run /compact"))).toBe(true);
  });
});

describe("compaction reset receipt", () => {
  const bigTurn = "a fairly long conversational turn about the codebase ".repeat(60);
  const summary = "compaction summary of the earlier conversation";
  const kept = "the one kept recent message";

  async function seeded() {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => DEFAULT_BUDGET_CONFIG });
    await h.emit("session_start", { type: "session_start" });
    await h.emit("context", { type: "context", messages: [{ role: "user", content: bigTurn }] });
    return h;
  }

  it("prices the reset at the post-compaction window, not the replaced history", async () => {
    const h = await seeded();
    (h.entries as unknown[]).push(
      { type: "compaction", summary },
      { type: "message", message: { role: "user", content: kept } },
    );
    await h.emit("session_compact", { type: "session_compact", reason: "threshold" });
    const line = h.notifications.at(-1)?.message ?? "";
    const after = estimateTokens(summary) + estimateTokens(kept);
    expect(after).toBeLessThan(estimateTokens(bigTurn));
    expect(line).toContain("cache: compaction (threshold) - rewrote");
    expect(line).toContain(`rewrote ${after} tokens`);
  });

  it("names compaction as the cause of the next turn's cache write", async () => {
    const h = await seeded();
    (h.entries as unknown[]).push({
      type: "message",
      message: { role: "assistant", usage: { input: 50, cacheRead: 0, cacheWrite: 900 } },
    });
    await h.emit("turn_end", { type: "turn_end" });
    await h.emit("session_compact", { type: "session_compact", reason: "overflow" });
    await h.emit("context", { type: "context", messages: [{ role: "user", content: "next" }] });
    (h.entries as unknown[]).push({
      type: "message",
      message: { role: "assistant", usage: { input: 0, cacheRead: 0, cacheWrite: 4200 } },
    });
    await h.emit("turn_end", { type: "turn_end" });
    const line = h.notifications.at(-1)?.message ?? "";
    expect(line).toContain("cache: compaction");
    expect(line).toContain("rewriting 4.2k tokens");
  });

  it("omits the reason qualifier when the host states none", () => {
    const bare = formatInvalidationReceipt(priceInvalidation("compaction", SIZES, undefined));
    expect(bare).toBe("cache: compaction - rewrote 9.0k tokens");
    const qualified = formatInvalidationReceipt(
      priceInvalidation("compaction", SIZES, undefined),
      "manual",
    );
    expect(qualified).toBe("cache: compaction (manual) - rewrote 9.0k tokens");
  });
});

describe("the report surface", () => {
  it("has a useful first-run state before anything is measured", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => DEFAULT_BUDGET_CONFIG });
    await h.runCommand("budget", "");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("prefix: not sealed yet");
    expect(message).toContain("estimator");
  });

  it("reports attribution, the window, cache state and the estimator once sealed", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => DEFAULT_BUDGET_CONFIG });
    await h.emit("session_start", { type: "session_start" });
    h.pi.registerTool({
      name: "atlassian__jira_search",
      label: "jira search",
      description: "search jira issues",
      parameters: { q: "string" },
      execute: () => Promise.resolve({ content: [], details: undefined }),
    });
    await h.emit("context", {
      type: "context",
      messages: [{ role: "user", content: "hello there" }],
    });
    await h.runCommand("budget", "");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("prefix:");
    expect(message).toContain("conversation window:");
    expect(message).toContain("cache:");
    expect(message).toContain("estimator:");
    expect(message).toContain("mcp atlassian");
  });

  it("uses lowercase rows with no terminal period", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerBudget(h.pi, { readConfig: () => DEFAULT_BUDGET_CONFIG });
    await h.emit("session_start", { type: "session_start" });
    await h.emit("context", { type: "context", messages: [{ role: "user", content: "hi" }] });
    await h.runCommand("budget", "");
    for (const line of (h.notifications.at(-1)?.message ?? "").split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      expect(trimmed.endsWith(".")).toBe(false);
      expect(trimmed[0]).toBe(trimmed[0]?.toLowerCase());
    }
  });
});
