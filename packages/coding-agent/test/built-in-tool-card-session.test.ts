import { join } from "node:path";
import type { TUI } from "@synthryn/sypi-tui";
import { beforeAll, expect, it } from "vitest";
import type { ToolDefinition } from "../src/core/extensions/types.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { createHarness } from "./suite/harness.ts";

function fakeTui(): TUI {
  return { requestRender: () => {} } as unknown as TUI;
}

function settledCard(
  definition: ToolDefinition,
  cwd: string,
  args: Record<string, unknown>,
  text: string,
  isError = false,
  details?: unknown,
): string {
  const component = new ToolExecutionComponent(
    definition.name,
    `card-${definition.name}`,
    args,
    {},
    definition,
    fakeTui(),
    cwd,
  );
  component.markExecutionStarted();
  component.updateResult({ content: [{ type: "text", text }], isError, details });
  return stripAnsi(component.render(160).join("\n"));
}

beforeAll(() => initTheme("dark"));

it("keeps package cards active in a zero-extension session across reload", async () => {
  const harness = await createHarness({ extensionFactories: [] });
  const cases = [
    {
      name: "read",
      verb: "reading",
      args: { path: "notes.ts" },
      text: "one\ntwo",
      receipt: "2 lines",
    },
    {
      name: "write",
      verb: "writing",
      args: { path: "notes.ts", content: "one" },
      text: "Wrote 12 bytes",
      receipt: "12 b",
    },
    { name: "bash", verb: "running", args: { command: "npm test" }, text: "done", receipt: "done" },
    {
      name: "grep",
      verb: "searching",
      args: { pattern: "needle", path: "src" },
      text: "src/a.ts:1:needle",
      receipt: "1 match · 1 file",
    },
    {
      name: "find",
      verb: "finding",
      args: { pattern: "*.ts", path: "src" },
      text: "src/a.ts",
      receipt: "1 file",
    },
    {
      name: "ls",
      verb: "listing",
      args: { path: "src" },
      text: "a.ts\nb.ts",
      receipt: "2 entries",
    },
  ] as const;

  try {
    for (const pass of ["initial", "reload"] as const) {
      if (pass === "reload") await harness.session.reload();
      for (const fixture of cases) {
        const definition = harness.session.getToolDefinition(fixture.name);
        if (definition === undefined) throw new Error(`missing built-in ${fixture.name}`);
        expect(definition.renderShell).toBe("self");
        expect(definition.activity?.verb).toBe(fixture.verb);
        const rendered = settledCard(definition, harness.tempDir, fixture.args, fixture.text);
        expect(rendered).toContain(fixture.name);
        expect(rendered).toContain(fixture.receipt);
      }
    }
  } finally {
    harness.cleanup();
  }
});

it("counts find and ls data instead of empty-state and limit notices", async () => {
  const harness = await createHarness({ extensionFactories: [] });
  const cases = [
    {
      name: "find",
      args: { pattern: "*.ts" },
      text: "No files found matching pattern",
      details: undefined,
      receipt: "0 files",
    },
    {
      name: "ls",
      args: { path: "src" },
      text: "(empty directory)",
      details: undefined,
      receipt: "0 entries",
    },
    {
      name: "find",
      args: { pattern: "*.ts", limit: 1 },
      text: "index.ts\n\n[1 results limit reached]",
      details: { resultLimitReached: 1 },
      receipt: "1 file",
    },
    {
      name: "ls",
      args: { path: "src", limit: 1 },
      text: "index.ts\n\n[1 entries limit reached]",
      details: { entryLimitReached: 1 },
      receipt: "1 entry",
    },
  ] as const;

  try {
    for (const fixture of cases) {
      const definition = harness.session.getToolDefinition(fixture.name);
      if (definition === undefined) throw new Error(`missing built-in ${fixture.name}`);
      const rendered = settledCard(
        definition,
        harness.tempDir,
        fixture.args,
        fixture.text,
        false,
        fixture.details,
      );
      expect(rendered).toContain(fixture.receipt);
    }
  } finally {
    harness.cleanup();
  }
});

it("counts read data instead of continuation notices and summaries", async () => {
  const harness = await createHarness({ extensionFactories: [] });
  const cases = [
    {
      text: "one\ntwo\n\n[3 more lines in file. Use offset=3 to continue.]",
      details: undefined,
      receipt: "2 lines",
    },
    {
      text: "one\ntwo\n\n[Showing lines 1-2 of 5. Use offset=3 to continue.]",
      details: { truncation: { outputLines: 2 } },
      receipt: "2 lines",
    },
    {
      text: "[Structural summary: src/a.ts (200 lines)]\nL1: export function one()",
      details: { structuralSummary: { totalLines: 200 } },
      receipt: "200 lines",
    },
  ] as const;

  try {
    const definition = harness.session.getToolDefinition("read");
    if (definition === undefined) throw new Error("missing built-in read");
    for (const fixture of cases) {
      const rendered = settledCard(
        definition,
        harness.tempDir,
        { path: "src/a.ts" },
        fixture.text,
        false,
        fixture.details,
      );
      expect(rendered).toContain(fixture.receipt);
    }
  } finally {
    harness.cleanup();
  }
});

it("reports UTF-8 bytes consistently through write and its settled card", async () => {
  const harness = await createHarness({ extensionFactories: [] });

  try {
    const definition = harness.session.getToolDefinition("write");
    if (definition === undefined) throw new Error("missing built-in write");
    const path = join(harness.tempDir, "unicode.txt");
    const result = await definition.execute(
      "write-unicode",
      { path, content: "é\n" },
      undefined,
      undefined,
      undefined as never,
    );
    const text = result.content.find((block) => block.type === "text")?.text ?? "";
    expect(text).toContain("Successfully wrote 3 bytes");
    expect(settledCard(definition, harness.tempDir, { path, content: "é\n" }, text)).toContain(
      "3 b",
    );
  } finally {
    harness.cleanup();
  }
});

it("preserves grep counts for empty, raw, and condensed results", async () => {
  const harness = await createHarness({ extensionFactories: [] });
  const cases = [
    { text: "No matches found", receipt: "0 matches · 0 files" },
    { text: "src/a.ts:1:one\nsrc/a.ts:2:two\nsrc/b.ts:3:three", receipt: "3 matches · 2 files" },
    {
      text: "34 matches across 3 files:\nsrc/a.ts — 20 matches\nsrc/b.ts — 13 matches\nlib/c.ts — 1 match",
      receipt: "34 matches · 3 files",
    },
    { text: "5 matches across 1 file:\nsrc/a.ts — 5 matches", receipt: "5 matches · 1 file" },
  ] as const;

  try {
    const definition = harness.session.getToolDefinition("grep");
    if (definition === undefined) throw new Error("missing built-in grep");
    for (const fixture of cases) {
      const rendered = settledCard(
        definition,
        harness.tempDir,
        { pattern: "needle", path: "src" },
        fixture.text,
      );
      expect(rendered).toContain(fixture.receipt);
    }
  } finally {
    harness.cleanup();
  }
});

it("keeps one actionable detail in zero-extension failure cards", async () => {
  const harness = await createHarness({ extensionFactories: [] });
  const cases = [
    { name: "read", args: { path: "notes.ts" }, error: "read denied", summary: "failed" },
    {
      name: "write",
      args: { path: "notes.ts", content: "one" },
      error: "write denied",
      summary: "failed",
    },
    {
      name: "grep",
      args: { pattern: "needle", path: "src" },
      error: "grep denied",
      summary: "failed",
    },
    {
      name: "find",
      args: { pattern: "*.ts", path: "src" },
      error: "find denied",
      summary: "failed",
    },
    { name: "ls", args: { path: "src" }, error: "ls denied", summary: "failed" },
    {
      name: "bash",
      args: { command: "npm test" },
      error: "Process exited with code 7",
      summary: "exit 7",
    },
  ] as const;

  try {
    for (const fixture of cases) {
      const definition = harness.session.getToolDefinition(fixture.name);
      if (definition === undefined) throw new Error(`missing built-in ${fixture.name}`);
      const rendered = settledCard(definition, harness.tempDir, fixture.args, fixture.error, true);
      expect(rendered).toContain(fixture.summary);
      expect(rendered.split(fixture.error)).toHaveLength(2);
    }
  } finally {
    harness.cleanup();
  }
});
