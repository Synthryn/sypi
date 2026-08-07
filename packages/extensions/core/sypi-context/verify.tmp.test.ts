import { describe, expect, it } from "vitest";
import { carvePrompt, type PromptOptionsSlice, type ToolSlice } from "./measure.ts";
import { classifyUsage, type UsageSnapshot } from "./usage.ts";
import { createUsageView, USAGE_HINT, usageHeaderLine, renderUsageLines } from "./view.ts";
import { buildUsageSnapshot } from "./composition.ts";
import type { ContextDeps } from "./report.ts";

/** Identity Fg so views render headless without an initialized theme. */
const FAKE_FG = (_color: unknown, text: string): string => text;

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

function baseSnapshot(): UsageSnapshot {
  const items = carvePrompt(fakePrompt(), PROMPT_SLICE, TOOL_SLICES);
  return classifyUsage({
    items,
    messages: FAKE_MESSAGES,
    reported: { tokens: 43_800, contextWindow: 200_000, percent: 22 },
  });
}

describe("verify sypi-context full-prompt + hints (blocked main-suite stand-in)", () => {
  it("system-prompt preview shows the whole prompt, scrolled, never elided", () => {
    const snapshot = { ...baseSnapshot(), systemPrompt: fakePrompt() };
    const view = createUsageView({ snapshot, fg: FAKE_FG, done: () => {} });
    view.handleInput?.("\r"); // Enter on the first category (system prompt)
    const top = view.render(80).join("\n");
    expect(top).toContain("expert coding assistant");
    expect(top).not.toContain("Current working directory");
    expect(top).not.toContain("EXTENSION ADDITION");
    expect(top).not.toContain("hidden lines");
    expect(top).toContain("edit the profile in /settings → profiles");

    for (let i = 0; i < 6; i += 1) view.handleInput?.("\x1b[6~"); // PageDown
    const bottom = view.render(80).join("\n");
    expect(bottom).toContain("Current working directory: /tmp/proj");
    expect(bottom).toContain("EXTENSION ADDITION");
  });

  it("legend names what controls each expensive section", () => {
    const view = createUsageView({ snapshot: baseSnapshot(), fg: FAKE_FG, done: () => {} });
    // hints wrap at the legend width; normalise whitespace before matching
    const flat = view.render(80).join("\n").replace(/\s+/g, " ");
    expect(flat).toContain("edit the profile in /settings → profiles");
    expect(flat).toContain(
      "builtin tools ship with the agent; toggle extension tools in /extensions",
    );
    expect(flat.match(/toggle extension tools in \/extensions/g)).toHaveLength(2);
    expect(flat).toContain("remove or disable servers in /settings → integrations");
    expect(flat).toContain("edit the listed files");
    expect(flat).toContain("edit or remove the listed skill files");
    expect(flat).toContain("start a fresh session to drop conversation tokens");
    expect(flat).toContain(USAGE_HINT);
  });

  it("preview shows the controlled-by line and keeps the scroll hint", () => {
    const snapshot = { ...baseSnapshot(), systemPrompt: fakePrompt() };
    const view = createUsageView({ snapshot, fg: FAKE_FG, done: () => {} });
    view.handleInput?.("\r");
    const out = view.render(80).join("\n");
    expect(out).toContain("esc back");
    expect(out).toContain("pgup/pgdn");
  });

  it("buildUsageSnapshot carries the full system prompt on the snapshot", () => {
    const deps: ContextDeps = {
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
      getEntries: () => [],
      getFrozenItems: () => undefined,
      getContextMessages: () => undefined,
      isOAuth: () => true,
      costOf: () => 0,
      readRtkGain: () => Promise.resolve({ measured: false, reason: "unavailable" }),
    };
    const snapshot = buildUsageSnapshot(deps);
    expect(snapshot.systemPrompt).toBe(fakePrompt());
    expect(snapshot.categories.map((c) => c.id)).toContain("system-prompt");
  });

  it("plain renderers stay intact", () => {
    const snapshot = baseSnapshot();
    expect(usageHeaderLine(snapshot)).toContain("context —");
    expect(renderUsageLines(snapshot).join("\n")).toContain("system prompt");
  });
});
