import { describe, expect, it } from "vitest";
import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { type ExtensionAPI, type ExtensionContext, initTheme } from "@synthryn/sypi-coding-agent";

import {
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { createHarness, type ExecResult, type Harness } from "../../../../test/harness.ts";
import contextExtension, {
  BOARD_HINT,
  buildReport,
  buildSavings,
  computeCost,
  type ContextDeps,
  type ContextReport,
  createContextBoard,
  mcpServerCosts,
  mcpServerOf,
  meteredSpend,
  register,
  renderSavingsLines,
  type RtkGain,
  subagentSpends,
  tokenHistory,
  tokenRouting,
  turnSpends,
} from "./index.ts";
import { carvePrompt, type PromptOptionsSlice, type ToolSlice } from "./measure.ts";
import { buildUsageMap, classifyUsage, type UsageSnapshot } from "./usage.ts";
import { createUsageView, type HintRef, USAGE_HINT, usageHeaderLine } from "./view.ts";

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

/** Identity Fg so views render headless without an initialized theme. */
const FAKE_FG = (_color: unknown, text: string): string => text;

type UsageRenderedRegion = RenderedRegion & {
  readonly activateOnRelease?: boolean;
};

/** No rtk tally, for the fixtures that are not about the tally. */
const RTK_UNAVAILABLE: RtkGain = { measured: false, reason: "unavailable" };

function assistant(
  provider: string,
  model: string,
  usage: Record<string, unknown>,
): { type: "message"; message: Record<string, unknown> } {
  return { type: "message", message: { role: "assistant", provider, model, usage } };
}

function user(text: string): { type: "message"; message: Record<string, unknown> } {
  return { type: "message", message: { role: "user", content: text, timestamp: 1 } };
}

function completion(data: Record<string, unknown>): {
  type: "custom";
  customType: string;
  data: Record<string, unknown>;
} {
  return { type: "custom", customType: "sypi.subagents.complete", data };
}

// ── a fake system prompt built with SyPi's exact structural markers ────────────

const CWD = "/tmp/proj";
const CLAUDE_MD = "# rules\nalways test things";
const APPEND = "APPEND-BLOCK terse style";
const SKILL = {
  name: "brevity",
  description: "answer briefly",
  filePath: "/skills/brevity/SKILL.md",
};
const SNIPPET = "Inspect the context window";
const GUIDELINE = "prefer rtk over raw git";

function fakePrompt(): string {
  return (
    [
      "You are an expert coding assistant operating inside pi.",
      "",
      "Available tools:",
      `- context_report: ${SNIPPET}`,
      "",
      "Guidelines:",
      "- Be concise in your responses",
      `- ${GUIDELINE}`,
    ].join("\n") +
    `\n\n${APPEND}` +
    "\n\n<project_context>\n\nProject-specific instructions and guidelines:\n\n" +
    `<project_instructions path="${CWD}/CLAUDE.md">\n${CLAUDE_MD}\n</project_instructions>\n\n` +
    "</project_context>\n" +
    "\n\nThe following skills provide specialized instructions for specific tasks.\n" +
    "Use the read tool to load a skill's file when the task matches its description.\n" +
    "\n<available_skills>\n  <skill>\n    <name>brevity</name>\n" +
    `    <description>${SKILL.description}</description>\n` +
    `    <location>${SKILL.filePath}</location>\n  </skill>\n</available_skills>` +
    `\nCurrent working directory: ${CWD}` +
    "\n\nEXTENSION ADDITION: appended by a before_agent_start handler"
  );
}

const PROMPT_SLICE: PromptOptionsSlice = {
  cwd: CWD,
  appendSystemPrompt: APPEND,
  contextFilePaths: [`${CWD}/CLAUDE.md`],
  skills: [SKILL],
};

const TOOL_SLICES: ToolSlice[] = [
  {
    name: "read",
    description: "Read a file from disk",
    parametersJson: '{"path":"string"}',
    guidelines: [],
    source: "builtin",
  },
  {
    name: "context_report",
    description: "Inspect tokens",
    parametersJson: "{}",
    snippet: SNIPPET,
    guidelines: [GUIDELINE],
    source: "npm:sypi",
  },
  {
    name: "filesystem__read_file",
    description: "MCP read",
    parametersJson: "{}",
    guidelines: [],
    source: "npm:sypi-mcp",
  },
];

/** Provider-bound messages covering every classification split. */
const FAKE_MESSAGES: unknown[] = [
  { role: "user", content: "hello", timestamp: 1 },
  {
    role: "assistant",
    content: [
      { type: "text", text: "hi there" },
      { type: "thinking", thinking: "hmm let me think" },
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "a.ts" } },
    ],
    timestamp: 2,
  },
  {
    role: "toolResult",
    toolName: "read",
    content: [{ type: "text", text: "file body" }],
    timestamp: 3,
  },
  {
    role: "toolResult",
    toolName: "bash",
    content: [{ type: "text", text: "ls output" }],
    timestamp: 4,
  },
  { role: "custom", customType: "sypi.note", content: "note text", timestamp: 5 },
  { role: "compactionSummary", summary: "old stuff summarised", timestamp: 6 },
];

const SNAPSHOT_MESSAGES: AgentMessage[] = [
  { role: "user", content: "hello", timestamp: 1 },
  {
    role: "assistant",
    content: [
      { type: "text", text: "hi there" },
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "a.ts" } },
    ],
    api: "openai-responses",
    provider: "openai",
    model: "test-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 2,
  },
  {
    role: "toolResult",
    toolCallId: "t1",
    toolName: "read",
    content: [{ type: "text", text: "file body" }],
    isError: false,
    timestamp: 3,
  },
];

describe("sypi-context measure (system-prompt carving)", () => {
  const items = carvePrompt(fakePrompt(), PROMPT_SLICE, TOOL_SLICES);
  const byId = new Map(items.map((item) => [item.id, item]));

  it("carves append, context files, skills, and additions out of the base prompt", () => {
    expect(byId.get("append-prompt")?.text).toBe(APPEND);
    expect(byId.get(`context-file:${CWD}/CLAUDE.md`)?.text).toBe(CLAUDE_MD);
    const skills = byId.get("skills");
    expect(skills?.children).toHaveLength(1);
    expect(skills?.children?.[0]?.label).toBe("brevity");
    expect(byId.get("addition")?.text).toContain("EXTENSION ADDITION");

    const base = byId.get("base-prompt");
    expect(base).toBeDefined();
    expect(base?.text).not.toContain(APPEND);
    expect(base?.text).not.toContain(CLAUDE_MD);
    expect(base?.text).not.toContain("available_skills");
    expect(base?.text).not.toContain("EXTENSION ADDITION");
    expect(base?.text).not.toContain("Current working directory");
    // the custom tool's snippet + guideline lines were carved out too
    expect(base?.text).not.toContain(SNIPPET);
    expect(base?.text).not.toContain(GUIDELINE);
  });

  it("attributes per-tool items with builtin aggregation and honest chars/4 sizes", () => {
    const builtin = byId.get("tool:builtin");
    expect(builtin?.children?.map((c) => c.label)).toEqual(["read"]);
    const custom = byId.get("tool:npm:sypi:context_report");
    expect(custom?.text).toContain(SNIPPET);
    expect(custom?.text).toContain(GUIDELINE);
    expect(custom?.text).toContain("Inspect tokens");
    expect(byId.get("tool:npm:sypi-mcp:filesystem__read_file")).toBeDefined();
    // honesty: every item's tokens are exactly ceil(chars/4) of its own text
    const append = byId.get("append-prompt");
    expect(append?.tokens).toBe(Math.ceil(APPEND.length / 4));
    for (const item of items.filter((entry) => entry.children === undefined)) {
      expect(item.tokens, item.id).toBe(Math.ceil(item.chars / 4));
    }
  });
});

describe("sypi-context usage classification (no rescale)", () => {
  const items = carvePrompt(fakePrompt(), PROMPT_SLICE, TOOL_SLICES);
  const snapshot = classifyUsage({
    items,
    messages: FAKE_MESSAGES,
    // Deliberately absurd host total: per-item sums must NOT be rescaled to it.
    reported: { tokens: 999_999, contextWindow: 200_000, percent: 42 },
  });
  const ids = snapshot.categories.map((c) => c.id);

  it("splits prompt items into system/custom/mcp tools, memory files, and skills", () => {
    expect(ids).toContain("system-prompt");
    expect(ids).toContain("system-tools");
    expect(ids).toContain("custom-tools");
    expect(ids).toContain("mcp-tools");
    expect(ids).toContain("context-files");
    expect(ids).toContain("skills");
  });

  it("splits messages into user/agent-text/thinking/tool-call + per-tool output children", () => {
    expect(ids).toContain("user-messages");
    expect(ids).toContain("agent-text");
    expect(ids).toContain("agent-thinking");
    expect(ids).toContain("agent-tool-calls");
    expect(ids).toContain("extension-messages");
    expect(ids).toContain("compacted");
    const toolOutput = snapshot.categories.find((c) => c.id === "tool-output");
    const childIds = (toolOutput?.children ?? []).map((c) => c.id);
    expect(childIds).toContain("tool-result:read");
    expect(childIds).toContain("tool-result:bash");
    // the parent is the exact sum of its children — no remainder, no rescale
    const childSum = (toolOutput?.children ?? []).reduce((acc, c) => acc + c.tokens, 0);
    expect(toolOutput?.tokens).toBe(childSum);
  });

  it("keeps honest sums and carries the host total verbatim, even when they disagree", () => {
    const sum = snapshot.categories.reduce((acc, c) => acc + c.tokens, 0);
    expect(snapshot.estimatedTokens).toBe(sum);
    expect(snapshot.estimatedTokens).not.toBe(999_999); // no reconcile() rescale
    expect(snapshot.reported).toEqual({ tokens: 999_999, contextWindow: 200_000, percent: 42 });
  });

  it("mcpServerOf distinguishes MCP tools from single-underscore built-ins", () => {
    expect(mcpServerOf("filesystem__read_file")).toBe("filesystem");
    expect(mcpServerOf("mcp__context7__query")).toBe("context7");
    expect(mcpServerOf("read")).toBeUndefined();
    expect(mcpServerOf("context_report")).toBeUndefined(); // single underscore ≠ MCP
  });
});

describe("sypi-context map + header", () => {
  const halfFull: UsageSnapshot = {
    categories: [{ id: "user-messages", label: "user messages", tokens: 50_000 }],
    estimatedTokens: 50_000,
    reported: { tokens: 50_000, contextWindow: 100_000, percent: 50 },
  };

  it("builds a proportional map with free cells for the unused window", () => {
    const map = buildUsageMap(halfFull, 10, 10);
    expect(map).toBeDefined();
    const occupied = (map?.cells ?? []).filter((cell) => cell.fill !== "free");
    const free = (map?.cells ?? []).filter((cell) => cell.fill === "free");
    expect(occupied).toHaveLength(50);
    expect(free).toHaveLength(50);
    expect(occupied[0]?.categoryId).toBe("user-messages");
  });

  it("returns no map without a context window", () => {
    expect(buildUsageMap({ ...halfFull, reported: undefined })).toBeUndefined();
  });

  it("shows the host total verbatim beside the honest itemised sum", () => {
    expect(usageHeaderLine(halfFull)).toBe("context — 50k/100k (50%) · ≈50k itemised");
    expect(usageHeaderLine({ ...halfFull, reported: undefined })).toBe(
      "context — ≈50k itemised (no usage data yet)",
    );
  });
});

describe("sypi-context composition view (map/legend/preview)", () => {
  function freshView(done: () => void): ReturnType<typeof createUsageView> {
    const items = carvePrompt(fakePrompt(), PROMPT_SLICE, TOOL_SLICES);
    const snapshot = classifyUsage({
      items,
      messages: FAKE_MESSAGES,
      reported: { tokens: 43_800, contextWindow: 200_000, percent: 22 },
    });
    return createUsageView({ snapshot, fg: FAKE_FG, done });
  }

  it("renders the map, dotted-leader legend, and free space", () => {
    const view = freshView(() => {});
    const out = view.render(80).join("\n");
    expect(out).toContain("context — 44k/200k (22%)");
    expect(out).toContain("user messages");
    expect(out).toMatch(/ \.{3,} /); // dotted leader between label and value
    expect(out).toContain("█"); // map cells
    expect(out).toContain("░"); // free map cells

    // the trailing free-space row scrolls into view at the bottom of the legend
    view.handleInput?.("\x1b[6~"); // PageDown
    view.handleInput?.("\x1b[6~");
    expect(view.render(80).join("\n")).toContain("free space");
  });

  it("Enter opens the hovered category's content preview; Esc returns; Esc closes", () => {
    let closed = 0;
    const view = freshView(() => {
      closed += 1;
    });
    view.handleInput?.("\r"); // Enter on the first category (system prompt)
    const preview = view.render(80).join("\n");
    expect(preview).toContain("expert coding assistant"); // base prompt content
    expect(preview).toContain("esc back");
    expect(closed).toBe(0); // preview does not close the board

    view.handleInput?.("\x1b"); // Esc → back to the legend
    expect(view.render(80).join("\n")).toContain("system prompt");
    view.handleInput?.("\x1b"); // Esc from the legend → close
    expect(closed).toBe(1);
  });

  it("moves, previews, scrolls, and returns through pointer regions", () => {
    const regions: UsageRenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const view = freshView(() => {});

    view.render(80, context);
    expect(view.pointerPolicy).toBe("full");
    const surface = regions.find((region) => region.id === "context-usage-surface");
    expect(surface?.clickOnly).toBe(true);
    const wheel = regions.find((region) => region.id === "context-usage-wheel");
    expect(wheel?.wheelOnly).toBe(true);
    wheel?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });

    regions.length = 0;
    expect(view.render(80, context).join("\n")).toMatch(/→ .*system tools/);
    const row = regions.find((region) => region.id === "context-usage-row-1");
    const rowClick = regions.find((region) => region.id === "context-usage-row-1-click");
    expect(row?.activateOnRelease).toBe(true);
    expect(row?.clickOnly).not.toBe(true);
    expect(rowClick?.activateOnRelease).toBe(true);
    expect(rowClick?.clickOnly).toBe(true);
    row?.handlePointer({ kind: "hover", column: 0, row: 0 });
    row?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    rowClick?.handlePointer({ kind: "activate", column: 0, row: 0 });

    regions.length = 0;
    const preview = view.render(80, context).join("\n");
    expect(preview).toContain("↑↓/wheel scroll");
    const previewRegion = regions.find((region) => region.id === "context-preview");
    const previewWheel = regions.find((region) => region.id === "context-preview-wheel");
    expect(previewRegion?.clickOnly).toBe(true);
    expect(previewWheel?.wheelOnly).toBe(true);
    previewWheel?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    previewRegion?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
    expect(view.render(80).join("\n")).toContain("system prompt");
  });

  it("keeps right-click dismissal on passive legend and preview surfaces", () => {
    let closed = 0;
    const regions: UsageRenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const view = freshView(() => {
      closed += 1;
    });

    view.render(80, context);
    regions
      .find((region) => region.id === "context-usage-surface")
      ?.handlePointer({
        kind: "dismiss",
        column: 0,
        row: 0,
      });
    expect(closed).toBe(1);

    view.handleInput?.("\r");
    regions.length = 0;
    view.render(80, context);
    regions
      .find((region) => region.id === "context-preview")
      ?.handlePointer({
        kind: "dismiss",
        column: 0,
        row: 0,
      });
    expect(view.render(80).join("\n")).toContain("system prompt");
  });

  it("the system-prompt preview shows the whole prompt, scrolled, never elided", () => {
    const items = carvePrompt(fakePrompt(), PROMPT_SLICE, TOOL_SLICES);
    const snapshot = classifyUsage({
      items,
      messages: FAKE_MESSAGES,
      reported: { tokens: 43_800, contextWindow: 200_000, percent: 22 },
    });
    const view = createUsageView({
      snapshot: { ...snapshot, systemPrompt: fakePrompt() },
      fg: FAKE_FG,
      done: () => {},
    });
    view.handleInput?.("\r"); // Enter on the first category (system prompt)
    const top = view.render(80).join("\n");
    expect(top).toContain("expert coding assistant"); // prompt head
    // the carved-out footer tail is only reachable in the full prompt render
    expect(top).not.toContain("Current working directory");
    expect(top).not.toContain("EXTENSION ADDITION");
    // no per-entry elision marker on the full prompt
    expect(top).not.toContain("hidden lines");
    // the controlled-by line rides under the preview header
    expect(top).toContain("edit the profile in /settings → profiles");

    // the bottom of the prompt arrives by scrolling, not truncation
    for (let i = 0; i < 6; i += 1) view.handleInput?.("\x1b[6~"); // PageDown
    const bottom = view.render(80).join("\n");
    expect(bottom).toContain("Current working directory: /tmp/proj");
    expect(bottom).toContain("EXTENSION ADDITION");
  });

  it("names what controls each expensive section under the legend rows", () => {
    const view = freshView(() => {});
    // hints wrap at the legend width and sit beside map cells; strip the map
    // glyphs and normalise whitespace before matching
    const flat = view
      .render(80)
      .map((line) => line.replace(/[█▓▒░]/g, ""))
      .join("\n")
      .replace(/\s+/g, " ");
    expect(flat).toContain("edit the profile in /settings → profiles");
    expect(flat).toContain(
      "builtin tools ship with the agent; toggle extension tools in /extensions",
    );
    // custom-tools + system-tools hints both name the same toggle surface
    expect(flat.match(/toggle extension tools in \/extensions/g)).toHaveLength(2);
    expect(flat).toContain("remove or disable servers in /settings → integrations");
    expect(flat).toContain("edit the listed files");
    expect(flat).toContain("edit or remove the listed skill files");
    expect(flat).toContain("start a fresh session to drop conversation tokens");
  });
});

describe("sypi-context spend (view b)", () => {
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
      { type: "custom", customType: "sypi.other", data: {} },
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

describe("sypi-context routing (view f)", () => {
  it("groups only provider/model usage and separates cache components", () => {
    const routing = tokenRouting([
      assistant("openrouter", "large", { input: 100, output: 20, cacheRead: 70, cacheWrite: 3 }),
      assistant("openrouter", "large", { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }),
      assistant("anthropic", "fast", { input: 40, output: 10, cacheRead: 0, cacheWrite: 7 }),
      assistant("", "unknown", { input: 999 }),
    ]);
    expect(routing.rows).toEqual([
      {
        provider: "openrouter",
        model: "large",
        requests: 2,
        input: 110,
        output: 25,
        cacheRead: 70,
        cacheWrite: 3,
      },
      {
        provider: "anthropic",
        model: "fast",
        requests: 1,
        input: 40,
        output: 10,
        cacheRead: 0,
        cacheWrite: 7,
      },
    ]);
    expect(routing.retries).toEqual({ scheduled: 0, succeeded: 0, failed: 0, cancelled: 0 });
  });
});

describe("sypi-context history (view g)", () => {
  it("groups durable usage and retry entries by day without reading message content", () => {
    const history = tokenHistory([
      {
        type: "message",
        timestamp: "2026-08-01T00:00:00.000Z",
        message: { role: "user", content: "private" },
      },
      {
        type: "token_usage",
        timestamp: "2026-08-01T00:01:00.000Z",
        input: 10,
        output: 2,
        cacheRead: 3,
        cacheWrite: 4,
      },
      { type: "retry", timestamp: "2026-08-01T00:02:00.000Z", outcome: "succeeded" },
      {
        type: "token_usage",
        timestamp: "2026-08-02T00:01:00.000Z",
        input: 5,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
      },
      { type: "retry", timestamp: "2026-08-02T00:02:00.000Z", outcome: "failed" },
    ]);
    expect(history.rows).toEqual([
      {
        day: "2026-08-01",
        requests: 1,
        input: 10,
        output: 2,
        cacheRead: 3,
        cacheWrite: 4,
        retries: { scheduled: 0, succeeded: 1, failed: 0, cancelled: 0 },
      },
      {
        day: "2026-08-02",
        requests: 1,
        input: 5,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        retries: { scheduled: 0, succeeded: 0, failed: 1, cancelled: 0 },
      },
    ]);
  });
});

describe("sypi-context buildReport", () => {
  function deps(overrides: Partial<ContextDeps>): ContextDeps {
    return {
      cwd: CWD,
      getContextUsage: () => ({ tokens: 5000, contextWindow: 50_000, percent: 10 }),
      getSystemPrompt: () => fakePrompt(),
      getSystemPromptOptions: () => ({
        cwd: CWD,
        appendSystemPrompt: APPEND,
        contextFiles: [{ path: `${CWD}/CLAUDE.md`, content: CLAUDE_MD }],
        skills: [],
        toolSnippets: { context_report: SNIPPET },
      }),
      getAllTools: () => [
        {
          name: "read",
          description: "read a file",
          parameters: {},
          sourceInfo: { source: "builtin" },
        } as never,
      ],
      getActiveTools: () => ["read"],
      getEntries: () => [
        user("hi"),
        assistant("openrouter", "m", {
          input: 100,
          output: 50,
          cacheRead: 0,
          cost: { total: 0.4 },
        }),
      ],
      getFrozenItems: () => undefined,
      getContextMessages: () => undefined,
      isOAuth: isAnthropicOAuth,
      costOf: () => 0,
      readRtkGain: () => Promise.resolve(RTK_UNAVAILABLE),
      ...overrides,
    };
  }

  it("carves memory files honestly and keeps the host total verbatim", async () => {
    const report = await buildReport(deps({}));
    const files = report.usage.categories.find((c) => c.id === "context-files");
    expect(files?.tokens).toBe(Math.ceil(CLAUDE_MD.length / 4));
    const system = report.usage.categories.find((c) => c.id === "system-prompt");
    expect(system?.tokens).toBeGreaterThan(0);
    // host total verbatim, per-item sum honest — the two are independent
    expect(report.usage.reported?.tokens).toBe(5000);
    const sum = report.usage.categories.reduce((acc, c) => acc + c.tokens, 0);
    expect(report.usage.estimatedTokens).toBe(sum);
    // session-entry fallback classified the user message
    expect(report.usage.categories.some((c) => c.id === "user-messages")).toBe(true);
    expect(report.sessionTokens).toEqual({ input: 100, output: 50, cacheRead: 0, cacheWrite: 0 });
    expect(report.sessionCost).toBeCloseTo(0.4);
    expect(report.turns).toHaveLength(1);
  });
});

// Top-level await: the report build crosses the host's async exec seam, and
// every board case below renders the same one.
const report = await buildReport({
  cwd: CWD,
  getContextUsage: () => ({ tokens: 5000, contextWindow: 50_000, percent: 10 }),
  getSystemPrompt: () => fakePrompt(),
  getSystemPromptOptions: undefined,
  getAllTools: () => [],
  getActiveTools: () => [],
  getEntries: () => [
    user("hi"),
    assistant("openrouter", "m", { input: 100, output: 50, cacheRead: 0, cost: { total: 0.4 } }),
  ],
  getFrozenItems: () => undefined,
  getContextMessages: () => undefined,
  isOAuth: isAnthropicOAuth,
  costOf: () => 0,
  readRtkGain: () => Promise.resolve(RTK_UNAVAILABLE),
});

describe("sypi-context board (Convention A)", () => {
  const visualReport: ContextReport = {
    ...report,
    turns: [{ turn: 1, model: "alpha", input: 12_000, output: 2_000, cacheRead: 6_000, cost: 0.4 }],
    subagents: [
      {
        agent: "scout",
        model: "beta",
        input: 5_000,
        output: 1_000,
        cacheRead: 2_000,
        cacheWrite: 500,
        durationMs: 2400,
        cost: 0.2,
      },
    ],
    audit: {
      totalTokens: 12_000,
      totalTools: 9,
      servers: [
        { server: "atlas", tools: 6, tokens: 8_000 },
        { server: "docs", tools: 3, tokens: 4_000 },
      ],
    },
    savings: {
      totalTokens: 9_000,
      sources: [
        {
          plugin: "rtk",
          tokensSaved: 6_000,
          events: 24,
          measured: true,
          scope: "lifetime",
        },
        {
          plugin: "compaction",
          tokensSaved: 3_000,
          events: 2,
          measured: true,
          scope: "session",
        },
      ],
    },
    metered: {
      total: 0.6,
      rows: [
        {
          provider: "openrouter",
          model: "alpha",
          turns: 2,
          input: 12_000,
          output: 2_000,
          cacheRead: 6_000,
          cost: 0.4,
        },
        {
          provider: "openai",
          model: "beta",
          turns: 1,
          input: 5_000,
          output: 1_000,
          cacheRead: 2_000,
          cost: 0.2,
        },
      ],
    },
    routing: {
      retries: { scheduled: 2, succeeded: 1, failed: 1, cancelled: 0 },
      rows: [
        {
          provider: "openrouter",
          model: "alpha",
          requests: 2,
          input: 12_000,
          output: 2_000,
          cacheRead: 6_000,
          cacheWrite: 1_000,
        },
      ],
    },
    history: {
      rows: [
        {
          day: "2026-08-09",
          requests: 1,
          input: 2_000,
          output: 500,
          cacheRead: 0,
          cacheWrite: 0,
          retries: { scheduled: 0, succeeded: 0, failed: 0, cancelled: 0 },
        },
        {
          day: "2026-08-10",
          requests: 2,
          input: 5_000,
          output: 1_000,
          cacheRead: 2_000,
          cacheWrite: 0,
          retries: { scheduled: 1, succeeded: 1, failed: 0, cancelled: 0 },
        },
        {
          day: "2026-08-11",
          requests: 3,
          input: 9_000,
          output: 2_000,
          cacheRead: 4_000,
          cacheWrite: 1_000,
          retries: { scheduled: 1, succeeded: 0, failed: 1, cancelled: 0 },
        },
      ],
    },
  };

  it("mounts the map/legend composition view and cycles to the list views on 'v'", () => {
    let closed = 0;
    const board = createContextBoard("composition", report, FAKE_LIST_THEME, FAKE_FG, () => {
      closed += 1;
    });
    const first = board.render(80).join("\n");
    expect(first).toContain("context — 5.0k/50k (10%)"); // host total verbatim in the header
    expect(first).toContain("enter/click preview");

    // 'v' cycles composition → spend in place.
    board.handleInput?.("v");
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const second = board.render(80, context).join("\n");
    expect(second).toContain("spend ranking");
    expect(second).toContain(BOARD_HINT);
    expect(board.pointerPolicy).toBe("full");
    expect(regions.length).toBeGreaterThan(0);
    expect(closed).toBe(0);
    regions
      .find((region) => region.id === "select-item-0")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(closed).toBe(1);
  });

  it("framed (hint ref) routes the per-view legend to the footer, not inline", () => {
    const hint: HintRef = { text: "" };
    const board = createContextBoard(
      "composition",
      report,
      FAKE_LIST_THEME,
      FAKE_FG,
      () => {},
      hint,
    );
    // composition render feeds the ref its legend and drops the inline row
    const comp = board.render(80).join("\n");
    expect(hint.text).toBe(USAGE_HINT);
    expect(comp).not.toContain(USAGE_HINT);
    // cycling to a list view swaps the footer legend to the board hint
    board.handleInput?.("v");
    const spend = board.render(80).join("\n");
    expect(hint.text).toBe(BOARD_HINT);
    expect(spend).not.toContain(BOARD_HINT);
    board.render(20);
    expect(hint.text).toContain("esc");
    expect(visibleWidth(hint.text)).toBeLessThanOrEqual(20);
    for (let i = 0; i < 4; i += 1) board.handleInput?.("v");
    expect(board.render(80).join("\\n")).toContain("token routing");
  });

  it("advertises no key the handlers do not bind (legend-vs-handler agreement)", () => {
    expect(USAGE_HINT).not.toMatch(/\bq\b/);
    expect(BOARD_HINT).not.toMatch(/\bq\b/);

    let closed = 0;
    const board = createContextBoard("composition", report, FAKE_LIST_THEME, FAKE_FG, () => {
      closed += 1;
    });
    // "q" used to sit beside esc in both hints, but neither the composition
    // view's handleInput nor a list view's cancel binding accepts it.
    board.handleInput?.("q");
    expect(closed).toBe(0);
    board.handleInput?.("v"); // composition -> spend, a SelectList-backed view
    board.handleInput?.("q");
    expect(closed).toBe(0);
    // the key the hints do claim still closes the board.
    board.handleInput?.("\x1b"); // Esc closes the composition view (and the board)
    expect(closed).toBe(1);
  });

  it("composition lays the map and legend side-by-side in a wide frame", () => {
    const board = createContextBoard("composition", report, FAKE_LIST_THEME, FAKE_FG, () => {});
    const rows = board.render(90);
    // a body row carries map cells on the left and a dotted-leader label on the right
    const sideBySide = rows.find((r) => /[█▓▒░]/.test(r) && /\.{3,}/.test(r));
    expect(sideBySide).toBeDefined();
  });

  it("renders a chart for every secondary view and stays usable at 20 columns", () => {
    const board = createContextBoard("spend", visualReport, FAKE_LIST_THEME, FAKE_FG, () => {});
    const views = [
      ["spend ranking", "cost share"],
      ["mcp standing surface", "standing share"],
      ["savings leaderboard", "saved share"],
      ["metered spend", "cost share"],
      ["token routing", "traffic mix"],
      ["token history", "daily volume"],
    ] as const;

    for (const [heading, chart] of views) {
      const wide = board.render(80).join("\n");
      expect(wide).toContain(heading);
      expect(wide).toContain(chart);
      expect(wide).toMatch(/[█▓▒░▁▂▃▄▅▆▇]/u);
      expect(board.render(20).every((line) => visibleWidth(line) <= 20)).toBe(true);
      board.handleInput?.("v");
    }
  });

  it("uses token load when any subagent cost is unknown", () => {
    const subagent = visualReport.subagents[0];
    if (subagent === undefined) throw new Error("missing visual subagent fixture");
    const board = createContextBoard(
      "spend",
      { ...visualReport, subagents: [{ ...subagent, cost: undefined }] },
      FAKE_LIST_THEME,
      FAKE_FG,
      () => {},
    );

    const rendered = board.render(80).join("\n");
    expect(rendered).toContain("token load");
    expect(rendered).not.toContain("cost share");
  });
});

describe("sypi-context extension wiring", () => {
  function fixtureDeps(): ContextDeps {
    return {
      cwd: CWD,
      getContextUsage: () => ({ tokens: 5000, contextWindow: 50_000, percent: 10 }),
      getSystemPrompt: () => fakePrompt(),
      getSystemPromptOptions: undefined,
      getAllTools: () => [],
      getActiveTools: () => [],
      getEntries: () => [
        user("hi"),
        assistant("openrouter", "m", {
          input: 100,
          output: 50,
          cacheRead: 0,
          cost: { total: 0.4 },
        }),
      ],
      getFrozenItems: () => undefined,
      getContextMessages: () => undefined,
      isOAuth: isAnthropicOAuth,
      costOf: () => 0,
      readRtkGain: () => Promise.resolve(RTK_UNAVAILABLE),
    };
  }

  it("registers /tokens and keeps /context as a hidden compatibility alias", async () => {
    const harness = createHarness();
    await harness.load((api) => {
      register(api, () => fixtureDeps());
    });
    expect([...harness.tools.keys()]).toEqual(["context_report"]);
    expect(harness.commands.has("tokens")).toBe(true);
    expect(harness.commands.has("context")).toBe(true);
    expect(harness.commands.get("tokens")?.hidden).toBeUndefined();
    expect(harness.commands.get("context")?.hidden).toBe(true);
  });

  it("the default export wires against a live pi/ctx without throwing", async () => {
    const harness = createHarness();
    await harness.load(contextExtension);
    expect(harness.tools.has("context_report")).toBe(true);
  });

  it("reads the immutable session-owned runtime snapshot", async () => {
    const harness = createHarness();
    harness.contextRuntimeSnapshot = Object.freeze({
      systemPrompt: fakePrompt(),
      systemPromptOptions: { cwd: CWD, contextFiles: [], skills: [] },
      messages: Object.freeze(SNAPSHOT_MESSAGES),
    });
    await harness.load(contextExtension);

    const result = await harness.callTool("context_report", { op: "composition" });
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("user messages");
    expect(text).toContain("tool output");
    expect(text).toContain("custom tools");
  });

  it("op:composition and op:spend return the right details; bad op fails closed", async () => {
    const harness = createHarness();
    await harness.load((api) => register(api, () => fixtureDeps()));

    const comp = await harness.callTool("context_report", { op: "composition" });
    expect(comp.isError ?? false).toBe(false);
    expect((comp.details as { op: string }).op).toBe("composition");
    expect(comp.content[0]?.text).toContain("context — 5.0k/50k (10%)");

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

    const routing = await harness.callTool("context_report", { op: "routing" });
    expect((routing.details as { op: string }).op).toBe("routing");
    expect(routing.content[0]?.text).toContain("retries: 0 scheduled");

    const bad = await harness.callTool("context_report", { op: "bogus" });
    expect(bad.isError).toBe(true);
    expect(bad.details).toBeUndefined();
  });

  it("bare /context mounts a centered overlay board; /context spend selects view b", async () => {
    initTheme(); // the factory calls getSelectListTheme() internally
    const harness = createHarness();
    await harness.load((api) => register(api, () => fixtureDeps()));
    const command = harness.commands.get("context");
    expect(command).toBeDefined();

    // Identity theme so the framed card paints headless.
    const fakeTheme = {
      fg: (_c: unknown, t: string): string => t,
      bg: (_r: unknown, t: string): string => t,
      bold: (t: string): string => t,
    };
    const captured: unknown[] = [];
    const fakeCtx = {
      mode: "tui",
      hasUI: true,
      cwd: CWD,
      ui: {
        theme: fakeTheme,
        runBoard: (options: unknown): Promise<{ route: "overlay"; value: undefined }> => {
          captured.push(options);
          return Promise.resolve({ route: "overlay", value: undefined });
        },
        notify: (): void => {},
      },
    } as unknown as ExtensionContext;

    await command?.handler("spend", fakeCtx);
    expect(captured).toHaveLength(1);
    const options = captured[0] as {
      factory: (
        tui: unknown,
        theme: unknown,
        keybindings: unknown,
        done: (r: unknown) => void,
      ) => { render: (w: number) => string[] };
      frame: { title: string; size?: string };
    };
    expect(options.frame.title).toBe("tokens");
    // mounted at a fixed large size so the board never reflows or clips
    expect(options.frame.size).toBe("large");
    const board = options.factory(undefined, fakeTheme, undefined, () => {});
    const rendered = board.render(80).join("\n");
    // fast-path arg jumped straight to the spend view, inside the titled frame
    expect(rendered).toContain("spend ranking");
  });

  it("non-TUI /tokens notifies a text report covering every section", async () => {
    const harness = createHarness();
    harness.hasUI = false;
    harness.mode = "print";
    await harness.load((api) => register(api, () => fixtureDeps()));
    await harness.runCommand("tokens", "");
    expect(harness.notifications).toHaveLength(1);
    const msg = harness.notifications[0]?.message ?? "";
    expect(msg).toContain("context — 5.0k/50k (10%)");
    expect(msg).toContain("free space");
    expect(msg).toContain("per-turn spend");
    expect(msg).toContain("mcp standing surface");
    expect(msg).toContain("savings leaderboard");
    expect(msg).toContain("metered spend");
    expect(msg).toContain("token routing");
    expect(msg).toContain("retries: 0 scheduled");
  });
});

interface ExecCall {
  command: string;
  args: readonly string[];
  timeout: number | undefined;
}

type FakeExec = (
  command: string,
  args: readonly string[],
  options?: { timeout?: number },
) => Promise<ExecResult>;

/** Load the real extension with the host's exec seam replaced, recording every call. */
async function loadWithExec(exec: FakeExec): Promise<{ harness: Harness; calls: ExecCall[] }> {
  const calls: ExecCall[] = [];
  const recording: FakeExec = (command, args, options) => {
    calls.push({ command, args, timeout: options?.timeout });
    return exec(command, args, options);
  };
  const harness = createHarness();
  await harness.load((api) => {
    // The extension only ever reaches the OS through `api.exec`; swapping it
    // out is enough to keep the suite hermetic, which is the whole point.
    contextExtension({ ...api, exec: recording } as unknown as ExtensionAPI);
  });
  return { harness, calls };
}

/** An exec seam that ran the command and returned this output and exit code. */
function ran(stdout: string, code = 0): FakeExec {
  return () => Promise.resolve({ stdout, stderr: "", code, killed: false });
}

const GAIN_JSON = JSON.stringify({
  summary: { total_saved: 25_000_000, total_commands: 27_000 },
});

/** The rtk row out of an `op:savings` report. */
async function rtkLine(exec: FakeExec): Promise<{ line: string; calls: ExecCall[] }> {
  const { harness, calls } = await loadWithExec(exec);
  const result = await harness.callTool("context_report", { op: "savings" });
  expect(result.isError).toBeUndefined();
  const line = (result.content[0]?.text ?? "").split("\n").find((l) => l.includes("rtk")) ?? "";
  return { line, calls };
}

describe("sypi-context rtk tally via the host exec seam", () => {
  it("reads the tally through api.exec rather than spawning rtk itself", async () => {
    const { line, calls } = await rtkLine(ran(GAIN_JSON));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("rtk");
    expect(calls[0]?.args).toEqual(["gain", "-f", "json"]);
    // bounded, so a wedged CLI cannot hold the report open
    expect(calls[0]?.timeout).toBeGreaterThan(0);
    expect(line).toContain("25.0M");
  });

  it("a refused exec leaves the row unmeasured and the rest of the report standing", async () => {
    const { harness, calls } = await loadWithExec(() =>
      Promise.reject(new Error("command execution is not permitted")),
    );
    const result = await harness.callTool("context_report", { op: "savings" });
    expect(calls).toHaveLength(1);
    expect(result.isError).toBeUndefined();
    const text = result.content[0]?.text ?? "";
    const line = text.split("\n").find((l) => l.includes("rtk")) ?? "";
    expect(line).toContain("exec refused");
    // the saved column is a dash and an empty meter — never a 0 that reads as measured
    expect(line).toMatch(/^\s+rtk\s+—\s+░+/u);
    // and the denial does not take the rest of the report with it
    expect(text).toContain("savings leaderboard");
    expect(text).toContain("compaction");
  });

  it("a non-zero exit reads as no tally, not as a refusal", async () => {
    const { line } = await rtkLine(ran("", 127));
    expect(line).toContain("run `rtk gain`");
  });

  it("output without the tally never becomes a savings number", async () => {
    const { line } = await rtkLine(ran("not json at all"));
    expect(line).toContain("run `rtk gain`");
    const { line: noSummary } = await rtkLine(ran(JSON.stringify({ summary: { other: 1 } })));
    expect(noSummary).toContain("run `rtk gain`");
  });

  it("caches the reading, so repeated reports do not re-run the CLI", async () => {
    const { harness, calls } = await loadWithExec(ran(GAIN_JSON));
    await harness.callTool("context_report", { op: "savings" });
    await harness.callTool("context_report", { op: "composition" });
    await harness.runCommand("tokens", "savings");
    expect(calls).toHaveLength(1);
  });
});

describe("sypi-context MCP standing-surface audit (view c)", () => {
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
});

describe("sypi-context savings leaderboard (view d)", () => {
  it("folds rtk + compaction + toolresult into one tally, honest about unmeasured", () => {
    const entries = [
      // sypi-compaction tool-result truncation marker (`…[N chars truncated]…`)
      { type: "message", message: { role: "tool", content: "head…[4000 chars truncated]…tail" } },
      // Coding-agent policy truncation note, whose stats clause states both sizes
      {
        type: "message",
        message: {
          role: "tool",
          content:
            "grep summary\n[sypi: 820 lines elided - kept 60 of 880 lines, " +
            "1.0 kB of 9.0 kB - full output: /tmp/abcdef012345.txt - grep it or " +
            "read a line range from that file]",
        },
      },
    ];
    const ledger = buildSavings({
      entries,
      rtk: { measured: true, tokensSaved: 25_000_000, events: 27_000 },
    });
    const rtk = ledger.sources.find((s) => s.plugin === "rtk");
    const compaction = ledger.sources.find((s) => s.plugin === "compaction");
    const toolresult = ledger.sources.find((s) => s.plugin === "toolresult");
    expect(rtk?.measured).toBe(true);
    expect(rtk?.tokensSaved).toBe(25_000_000);
    // compaction: 4000 chars / 4 = 1000 tokens
    expect(compaction?.measured).toBe(true);
    expect(compaction?.tokensSaved).toBe(1000);
    // toolresult: (9216 original − 1024 kept) bytes / 4 = 2048 tokens
    expect(toolresult?.measured).toBe(true);
    expect(toolresult?.tokensSaved).toBe(2048);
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
    const ledger = buildSavings({ entries: [], rtk: RTK_UNAVAILABLE });
    const rtk = ledger.sources.find((s) => s.plugin === "rtk");
    expect(rtk?.measured).toBe(false);
    expect(rtk?.tokensSaved).toBe(0);
    expect(rtk?.note).toContain("unavailable");
  });

  it("names a refused exec rather than reporting rtk as having saved nothing", () => {
    const ledger = buildSavings({ entries: [], rtk: { measured: false, reason: "refused" } });
    const rtk = ledger.sources.find((s) => s.plugin === "rtk");
    expect(rtk?.measured).toBe(false);
    expect(rtk?.tokensSaved).toBe(0);
    expect(rtk?.note).toBe("exec refused — tally unavailable");
    // an unmeasured row renders as a dash, never as a 0 that reads like a measurement
    expect(renderSavingsLines(ledger).find((line) => line.includes("rtk"))).toContain("—");
  });
});

describe("sypi-context metered-spend sub-ledger (view e)", () => {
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
