import { describe, expect, it } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { initTheme } from "@earendil-works/pi-coding-agent";
import type { SelectListTheme } from "@earendil-works/pi-tui";
import { createHarness } from "../../test/harness.ts";
import contextExtension, {
  analyzeContext,
  BOARD_HINT,
  buildReport,
  computeCost,
  type ContextDeps,
  createContextBoard,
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
    };
  }

  it("registers exactly one tool and one command", async () => {
    const harness = createHarness();
    await harness.load((pi) => {
      register(pi, () => fixtureDeps());
    });
    expect([...harness.tools.keys()]).toEqual(["context_report"]);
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

  it("non-TUI /context notifies a text report instead of a board", async () => {
    const harness = createHarness();
    harness.hasUI = false;
    harness.mode = "print";
    await harness.load((pi) => register(pi, () => fixtureDeps()));
    await harness.runCommand("context", "");
    expect(harness.notifications).toHaveLength(1);
    expect(harness.notifications[0]?.message).toContain("context");
    expect(harness.notifications[0]?.message).toContain("per-turn spend");
  });
});
