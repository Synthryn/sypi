import { describe, expect, it } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { initTheme } from "@earendil-works/pi-coding-agent";
import type { SelectListTheme } from "@earendil-works/pi-tui";
import { createHarness } from "../../test/harness.ts";
import contextExtension, {
  analyzeContext,
  BOARD_HINT,
  buildReport,
  buildSavings,
  computeCost,
  type ContextDeps,
  createContextBoard,
  mcpServerCosts,
  mcpServerOf,
  meteredSpend,
  register,
  subagentSpends,
  turnSpends,
} from "./index.ts";

/** anthropic turns bill $0 (subscription); everything else is API-billed. */
function isAnthropicOAuth(provider: string): boolean {
  return provider === "anthropic";
}

/** Identity SelectListTheme so the board renders without an initialized theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

function assistant(
  provider: string,
  model: string,
  usage: Record<string, unknown>,
): { type: "message"; message: Record<string, unknown> } {
  return { type: "message", message: { role: "assistant", provider, model, usage } };
}

function user(text: string): { type: "message"; message: Record<string, unknown> } {
  return { type: "message", message: { role: "user", content: text } };
}

function completion(data: Record<string, unknown>): {
  type: "custom";
  customType: string;
  data: Record<string, unknown>;
} {
  return { type: "custom", customType: "jardopi.subagents.complete", data };
}

describe("jardopi-context composition (view a)", () => {
  it("rescales measured categories to the real total and fills the window", () => {
    const comp = analyzeContext({
      tokens: 10_000,
      contextWindow: 100_000,
      systemPromptChars: 4000, // ~1000 est
      filesChars: 8000, // ~2000 est
      skillsChars: 4000, // ~1000 est
      toolDefsChars: 8000, // ~2000 est
      historyChars: 16_000, // ~4000 est
    });
    const measured = comp.segments.filter((s) => s.key !== "buffer" && s.key !== "free");
    const measuredSum = measured.reduce((acc, s) => acc + s.tokens, 0);
    // measured categories rescale to sum exactly to the real used total
    expect(measuredSum).toBe(10_000);
    expect(comp.used).toBe(10_000);
    expect(comp.approximate).toBe(false);
    // every category present
    expect(comp.segments.map((s) => s.key)).toEqual([
      "system",
      "files",
      "skills",
      "tools",
      "history",
      "buffer",
      "free",
    ]);
    // all seven segments fill the window exactly
    const allSum = comp.segments.reduce((acc, s) => acc + s.tokens, 0);
    expect(allSum).toBe(comp.contextWindow);
    // autocompact buffer is the reserved headroom (~20% of the window)
    expect(comp.segments.find((s) => s.key === "buffer")?.tokens).toBe(20_000);
  });

  it("labels an approximation when there is no usage total", () => {
    const comp = analyzeContext({
      tokens: null,
      contextWindow: 0,
      systemPromptChars: 4000,
      filesChars: 0,
      skillsChars: 0,
      toolDefsChars: 0,
      historyChars: 0,
    });
    expect(comp.approximate).toBe(true);
    expect(comp.used).toBe(1000); // 4000 chars / 4, unscaled
  });
});

describe("jardopi-context spend (view b)", () => {
  it("folds per-turn at user boundaries, ranks by cost, OAuth turns are $0", () => {
    const entries = [
      user("first"),
      assistant("openrouter", "big", {
        input: 100,
        output: 100,
        cacheRead: 0,
        cost: { total: 0.5 },
      }),
      user("second"),
      assistant("anthropic", "claude", {
        input: 10,
        output: 10,
        cacheRead: 0,
        cost: { total: 9.9 }, // subscription → ignored
      }),
      user("third"),
      assistant("openrouter", "small", {
        input: 5,
        output: 5,
        cacheRead: 0,
        cost: { total: 0.2 },
      }),
    ];
    const turns = turnSpends(entries, isAnthropicOAuth);
    expect(turns).toHaveLength(3);
    // sorted descending by cost: 0.5, then 0.2, then the OAuth turn at $0
    expect(turns.map((t) => t.turn)).toEqual([1, 3, 2]);
    expect(turns[0]?.cost).toBeCloseTo(0.5);
    expect(turns[2]?.cost).toBe(0); // anthropic subscription turn
    expect(turns[2]?.model).toBe("claude");
  });

  it("ranks per-subagent spend from the unread completion entries", () => {
    const entries = [
      completion({
        agent: "reviewer",
        model: "anthropic/claude",
        input: 1000,
        output: 2000,
        cacheRead: 0,
        cacheWrite: 0,
        durationMs: 4200,
      }),
      completion({
        agent: "planner",
        model: "openai/gpt",
        input: 500,
        output: 500,
        cacheRead: 0,
        cacheWrite: 0,
        durationMs: 1000,
      }),
      { type: "custom", customType: "jardopi.other", data: {} },
    ];
    // cost = $1 for gpt vs $0.10 for claude, so gpt ranks first
    const rows = subagentSpends(entries, (model) => (model === "openai/gpt" ? 1 : 0.1));
    expect(rows).toHaveLength(2);
    expect(rows[0]?.agent).toBe("planner");
    expect(rows[1]?.agent).toBe("reviewer");
    expect(rows[1]?.durationMs).toBe(4200);
  });

  it("computeCost applies per-million billing rates", () => {
    // $3/M input, $15/M output
    const cost = computeCost(
      { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
      { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 },
    );
    expect(cost).toBeCloseTo(18);
  });
});

describe("jardopi-context buildReport", () => {
  function deps(overrides: Partial<ContextDeps>): ContextDeps {
    return {
      getContextUsage: () => ({ tokens: 5000, contextWindow: 50_000, percent: 10 }),
      getSystemPrompt: () => "x".repeat(8000),
      getSystemPromptOptions: () => ({
        cwd: "/tmp",
        contextFiles: [{ path: "CLAUDE.md", content: "y".repeat(2000) }],
        skills: [],
      }),
      getAllTools: () => [
        { name: "read", description: "read a file", parameters: {}, sourceInfo: {} } as never,
      ],
      getEntries: () => [
        user("hi"),
        assistant("openrouter", "m", {
          input: 100,
          output: 50,
          cacheRead: 0,
          cost: { total: 0.4 },
        }),
      ],
      isOAuth: isAnthropicOAuth,
      costOf: () => 0,
      readRtkGain: () => undefined,
      readStashChars: () => undefined,
      ...overrides,
    };
  }

  it("splits files out of the system prompt and totals the session", () => {
    const report = buildReport(deps({}));
    const files = report.composition.segments.find((s) => s.key === "files");
    const system = report.composition.segments.find((s) => s.key === "system");
    expect(files?.tokens).toBeGreaterThan(0);
    expect(system?.tokens).toBeGreaterThan(0);
    expect(report.sessionTokens).toEqual({ input: 100, output: 50, cacheRead: 0, cacheWrite: 0 });
    expect(report.sessionCost).toBeCloseTo(0.4);
    expect(report.turns).toHaveLength(1);
  });
});

describe("jardopi-context board (Convention A)", () => {
  const report = buildReport({
    getContextUsage: () => ({ tokens: 5000, contextWindow: 50_000, percent: 10 }),
    getSystemPrompt: () => "x".repeat(4000),
    getSystemPromptOptions: undefined,
    getAllTools: () => [],
    getEntries: () => [
      user("hi"),
      assistant("openrouter", "m", { input: 100, output: 50, cacheRead: 0, cost: { total: 0.4 } }),
    ],
    isOAuth: isAnthropicOAuth,
    costOf: () => 0,
    readRtkGain: () => undefined,
    readStashChars: () => undefined,
  });

  it("mounts a SelectList, toggles view on 'v', and carries no drill-in", () => {
    let closed = 0;
    const board = createContextBoard("composition", report, FAKE_LIST_THEME, () => {
      closed += 1;
    });
    const first = board.render(80).join("\n");
    expect(first).toContain("context composition");
    expect(first).toContain(BOARD_HINT);

    // 'v' toggles composition ↔ spend in place.
    board.handleInput?.("v");
    expect(board.render(80).join("\n")).toContain("spend ranking");

    // The board is read-only now: the hint advertises no drill, and nothing has
    // closed it (Enter/Esc both call done, but neither was pressed here).
    expect(BOARD_HINT).not.toContain("drill");
    expect(closed).toBe(0);
  });
});

describe("jardopi-context extension wiring", () => {
  function fixtureDeps(): ContextDeps {
    return {
      getContextUsage: () => ({ tokens: 5000, contextWindow: 50_000, percent: 10 }),
      getSystemPrompt: () => "x".repeat(4000),
      getSystemPromptOptions: undefined,
      getAllTools: () => [],
      getEntries: () => [
        user("hi"),
        assistant("openrouter", "m", {
          input: 100,
          output: 50,
          cacheRead: 0,
          cost: { total: 0.4 },
        }),
      ],
      isOAuth: isAnthropicOAuth,
      costOf: () => 0,
      readRtkGain: () => undefined,
      readStashChars: () => undefined,
    };
  }

  it("registers exactly one tool and the /tokens command with a /context alias", async () => {
    const harness = createHarness();
    await harness.load((pi) => {
      register(pi, () => fixtureDeps());
    });
    expect([...harness.tools.keys()]).toEqual(["context_report"]);
    expect(harness.commands.has("tokens")).toBe(true);
    expect(harness.commands.has("context")).toBe(true);
  });

  it("the default export wires against a live pi/ctx without throwing", async () => {
    const harness = createHarness();
    await harness.load(contextExtension);
    expect(harness.tools.has("context_report")).toBe(true);
  });

  it("op:composition and op:spend return the right details; bad op fails closed", async () => {
    const harness = createHarness();
    await harness.load((pi) => register(pi, () => fixtureDeps()));

    const comp = await harness.callTool("context_report", { op: "composition" });
    expect(comp.isError ?? false).toBe(false);
    expect((comp.details as { op: string }).op).toBe("composition");

    const spend = await harness.callTool("context_report", { op: "spend" });
    expect((spend.details as { op: string }).op).toBe("spend");
    expect(spend.content[0]?.text).toContain("per-turn spend");

    const audit = await harness.callTool("context_report", { op: "audit" });
    expect((audit.details as { op: string }).op).toBe("audit");
    expect(audit.content[0]?.text).toContain("mcp standing surface");

    const savings = await harness.callTool("context_report", { op: "savings" });
    expect((savings.details as { op: string }).op).toBe("savings");
    expect(savings.content[0]?.text).toContain("savings leaderboard");

    const metered = await harness.callTool("context_report", { op: "metered" });
    expect((metered.details as { op: string }).op).toBe("metered");
    expect(metered.content[0]?.text).toContain("metered spend");

    const bad = await harness.callTool("context_report", { op: "bogus" });
    expect(bad.isError).toBe(true);
    expect(bad.details).toBeUndefined();
  });

  it("bare /context mounts an overlay:false board; /context spend selects view b", async () => {
    initTheme(); // the factory calls getSelectListTheme() internally
    const harness = createHarness();
    await harness.load((pi) => register(pi, () => fixtureDeps()));
    const command = harness.commands.get("context");
    expect(command).toBeDefined();

    const captured: Array<{ factory: unknown; options: unknown }> = [];
    const fakeCtx = {
      mode: "tui",
      hasUI: true,
      ui: {
        custom: (factory: unknown, options: unknown): Promise<undefined> => {
          captured.push({ factory, options });
          return Promise.resolve(undefined);
        },
        notify: (): void => {},
      },
    } as unknown as ExtensionContext;

    await command?.handler("spend", fakeCtx);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.options).toEqual({ overlay: false });

    const factory = captured[0]?.factory as (
      tui: unknown,
      theme: unknown,
      keybindings: unknown,
      done: (r: unknown) => void,
    ) => { render: (w: number) => string[] };
    const board = factory(undefined, undefined, undefined, () => {});
    // fast-path arg jumped straight to the spend view
    expect(board.render(80).join("\n")).toContain("spend ranking");
  });

  it("non-TUI /tokens notifies a text report covering every section", async () => {
    const harness = createHarness();
    harness.hasUI = false;
    harness.mode = "print";
    await harness.load((pi) => register(pi, () => fixtureDeps()));
    await harness.runCommand("tokens", "");
    expect(harness.notifications).toHaveLength(1);
    const msg = harness.notifications[0]?.message ?? "";
    expect(msg).toContain("context");
    expect(msg).toContain("per-turn spend");
    expect(msg).toContain("mcp standing surface");
    expect(msg).toContain("savings leaderboard");
    expect(msg).toContain("metered spend");
  });
});

describe("jardopi-context MCP standing-surface audit (view c)", () => {
  it("groups tools by server and ranks per-server token cost", () => {
    const tools = [
      { name: "read", description: "read a file", parameters: {} },
      { name: "filesystem__read_file", description: "x".repeat(400), parameters: { a: 1 } },
      { name: "filesystem__write_file", description: "y".repeat(400), parameters: { b: 2 } },
      { name: "github__search", description: "z".repeat(80), parameters: {} },
      { name: "mcp__context7__query", description: "q".repeat(80), parameters: {} },
    ] as never[];
    const audit = mcpServerCosts(tools);
    // the plain built-in `read` (no `__`) is not counted as an MCP tool
    expect(audit.servers.map((s) => s.server)).not.toContain("read");
    expect(audit.totalTools).toBe(4);
    // filesystem has the most schema chars → ranks first, with both its tools
    expect(audit.servers[0]?.server).toBe("filesystem");
    expect(audit.servers[0]?.tools).toBe(2);
    expect(audit.servers[0]?.tokens).toBeGreaterThan(0);
    // the mcp__server__tool convention resolves to `context7`, not `mcp`
    expect(audit.servers.map((s) => s.server)).toContain("context7");
    // the total is the sum of the per-server costs (the ~67k standing-surface audit)
    expect(audit.totalTokens).toBe(audit.servers.reduce((a, s) => a + s.tokens, 0));
  });

  it("mcpServerOf distinguishes MCP tools from single-underscore built-ins", () => {
    expect(mcpServerOf("filesystem__read_file")).toBe("filesystem");
    expect(mcpServerOf("mcp__context7__query")).toBe("context7");
    expect(mcpServerOf("read")).toBeUndefined();
    expect(mcpServerOf("context_report")).toBeUndefined(); // single underscore ≠ MCP
  });
});

describe("jardopi-context savings leaderboard (view d)", () => {
  it("folds rtk + compaction + toolresult into one tally, honest about unmeasured", () => {
    const entries = [
      // jardopi-compaction tool-result truncation marker (`…[N chars truncated]…`)
      { type: "message", message: { role: "tool", content: "head…[4000 chars truncated]…tail" } },
      // jardopi-toolresult condensation marker carrying a stub id
      {
        type: "message",
        message: {
          role: "tool",
          content:
            "grep summary\n[jardopi: output condensed. Full original preserved — call " +
            'unfold(op:"retrieve", id:"abcdef012345") to restore it, or re-run with a narrower range.]',
        },
      },
    ];
    const ledger = buildSavings({
      entries,
      stashChars: (id) => (id === "abcdef012345" ? 8000 : undefined),
      rtk: { tokensSaved: 25_000_000, events: 27_000 },
    });
    const rtk = ledger.sources.find((s) => s.plugin === "rtk");
    const compaction = ledger.sources.find((s) => s.plugin === "compaction");
    const toolresult = ledger.sources.find((s) => s.plugin === "toolresult");
    expect(rtk?.measured).toBe(true);
    expect(rtk?.tokensSaved).toBe(25_000_000);
    // compaction: 4000 chars / 4 = 1000 tokens
    expect(compaction?.measured).toBe(true);
    expect(compaction?.tokensSaved).toBe(1000);
    // toolresult: (8000 original − condensed block length) / 4, positive here
    expect(toolresult?.measured).toBe(true);
    expect(toolresult?.tokensSaved).toBeGreaterThan(0);
    // inclean + slop keep no post-hoc signal → honest unmeasured rows, no fabricated number
    const inclean = ledger.sources.find((s) => s.plugin === "inclean");
    expect(inclean?.measured).toBe(false);
    expect(inclean?.tokensSaved).toBe(0);
    // the grand total is exactly the sum of every source's tokensSaved
    const sum = ledger.sources.reduce((a, s) => a + s.tokensSaved, 0);
    expect(ledger.totalTokens).toBe(sum);
    expect(ledger.totalTokens).toBe(25_000_000 + 1000 + (toolresult?.tokensSaved ?? 0));
  });

  it("shows rtk unmeasured when `rtk gain` is unavailable", () => {
    const ledger = buildSavings({ entries: [], stashChars: () => undefined, rtk: undefined });
    const rtk = ledger.sources.find((s) => s.plugin === "rtk");
    expect(rtk?.measured).toBe(false);
    expect(rtk?.tokensSaved).toBe(0);
  });
});

describe("jardopi-context metered-spend sub-ledger (view e)", () => {
  it("surfaces non-zero $ on paid turns and drops subscription turns", () => {
    const entries = [
      user("a"),
      assistant("openrouter", "deepseek/chat", {
        input: 1000,
        output: 500,
        cacheRead: 0,
        cost: { total: 0.12 },
      }),
      user("b"),
      // subscription anthropic — zeroed by core, must NOT appear in the metered ledger
      assistant("anthropic", "claude", {
        input: 10,
        output: 10,
        cacheRead: 0,
        cost: { total: 9.9 },
      }),
      user("c"),
      // another paid deepseek turn — folds into the same provider/model row
      assistant("openrouter", "deepseek/chat", {
        input: 200,
        output: 100,
        cacheRead: 0,
        cost: { total: 0.03 },
      }),
    ];
    const ledger = meteredSpend(entries, isAnthropicOAuth);
    // only the paid provider shows, folded across its two turns
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]?.provider).toBe("openrouter");
    expect(ledger.rows[0]?.model).toBe("deepseek/chat");
    expect(ledger.rows[0]?.turns).toBe(2);
    expect(ledger.rows[0]?.cost).toBeCloseTo(0.15);
    // the metered total is NON-zero — the inverse of the OAuth-zeroed sessionCost
    expect(ledger.total).toBeCloseTo(0.15);
    expect(ledger.total).toBeGreaterThan(0);
  });
});
