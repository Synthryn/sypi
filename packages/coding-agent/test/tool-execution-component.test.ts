import { join, resolve } from "node:path";
import { resetCapabilitiesCache, setCapabilities, Text, type TUI } from "@synthryn/sypi-tui";
import { Type, type TSchema } from "typebox";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { getReadmePath } from "../src/config.ts";
import type { ToolDefinition } from "../src/core/extensions/types.ts";
import { toolActivity } from "../src/core/tui/activity.ts";
import { type BashOperations, createBashToolDefinition } from "../src/core/tools/bash.ts";
import {
  createReadTool,
  createReadToolDefinition,
  createReadToolRenderer,
} from "../src/core/tools/read.ts";
import { createWriteToolDefinition } from "../src/core/tools/write.ts";
import { createAllToolDefinitions } from "../src/core/tools/index.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

type ExecutionDefinition = ConstructorParameters<typeof ToolExecutionComponent>[4];

const LONG_FIXTURE_CWD = join("/tmp", "sypi-tool-render-fixture", "long-".repeat(32), "project");

function createBaseToolDefinition(name = "custom_tool"): ToolDefinition {
  return {
    name,
    label: name,
    description: "custom tool",
    parameters: Type.Any(),
    execute: async () => ({
      content: [{ type: "text", text: "ok" }],
      details: {},
    }),
  };
}

function createFakeTui(): TUI {
  return {
    requestRender: () => {},
  } as unknown as TUI;
}

function renderText(component: ToolExecutionComponent, width: number): string {
  return stripAnsi(component.render(width).join("\n"));
}

function renderUnwrappedText(component: ToolExecutionComponent, width: number): string {
  return stripAnsi(component.render(width).join(" "));
}

afterEach(() => {
  toolActivity.reset();
  resetCapabilitiesCache();
});

describe("ToolExecutionComponent parity", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  test("bridges declared activity through the tool execution lifecycle", () => {
    const toolDefinition: ToolDefinition = {
      ...createBaseToolDefinition(),
      activity: { verb: "reading", subject: (args) => (args as { path?: string }).path ?? "" },
    };
    const component = new ToolExecutionComponent(
      "custom_tool",
      "activity-tool",
      { path: "first.ts" },
      {},
      toolDefinition,
      createFakeTui(),
      process.cwd(),
    );

    component.markExecutionStarted();
    expect(toolActivity.current()).toMatchObject({
      id: "activity-tool",
      verb: "reading",
      subject: "first.ts",
    });
    component.updateArgs({ path: "second.ts" });
    expect(toolActivity.current()?.subject).toBe("second.ts");
    component.updateResult({ content: [], isError: false });
    expect(toolActivity.current()).toBeUndefined();
  });

  test("demotes oldest inline images before exceeding the renderer budget", () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
    const component = new ToolExecutionComponent(
      "custom_tool",
      "image-budget",
      {},
      { imageMemoryBudgetBytes: 3 },
      createBaseToolDefinition(),
      createFakeTui(),
      process.cwd(),
    );

    component.updateResult(
      {
        content: [
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
        ],
        isError: false,
      },
      false,
    );

    const rendered = renderText(component, 80);
    expect(rendered).toContain("[image: [image/png] 800x600]");
    expect(component.render(80).join("\n")).toContain("\x1b_G");
  });

  test("keeps an inline fallback when Kitty image conversion fails", async () => {
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
    const requestRender = vi.fn<() => void>();
    const component = new ToolExecutionComponent(
      "custom_tool",
      "image-conversion-failure",
      {},
      {},
      createBaseToolDefinition(),
      { requestRender } as unknown as TUI,
      process.cwd(),
    );

    component.updateResult(
      {
        content: [{ type: "image", data: "not-an-image", mimeType: "image/jpeg" }],
        isError: false,
      },
      false,
    );

    await vi.waitFor(() => expect(requestRender).toHaveBeenCalled());
    const rendered = component.render(80).join("\n");
    expect(stripAnsi(rendered)).toContain("[image: [image/jpeg] 800x600]");
    expect(rendered).not.toContain("\x1b_G");
  });

  test("replaces the live call with its result inside one card", () => {
    const toolDefinition: ToolDefinition = {
      ...createBaseToolDefinition(),
      renderCall: () => new Text("custom call", 0, 0),
      renderResult: () => new Text("custom result", 0, 0),
    };

    const component = new ToolExecutionComponent(
      "custom_tool",
      "tool-1",
      {},
      {},
      toolDefinition,
      createFakeTui(),
      process.cwd(),
    );
    expect(stripAnsi(component.render(120).join("\n"))).toContain("custom call");

    component.updateResult(
      {
        content: [{ type: "text", text: "done" }],
        details: {},
        isError: false,
      },
      false,
    );

    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("custom result");
    expect(rendered).not.toContain("custom call");
    expect((rendered.match(/╭─/g) ?? []).length).toBe(1);
    expect((rendered.match(/╰─/g) ?? []).length).toBe(1);
  });

  test("keeps an empty self-rendered tool visible as a command card", () => {
    const toolDefinition: ToolDefinition = {
      ...createBaseToolDefinition(),
      renderShell: "self",
      renderCall: () => new Text("", 0, 0),
      renderResult: () => new Text("", 0, 0),
    };

    const component = new ToolExecutionComponent(
      "custom_tool",
      "tool-empty-self-render",
      {},
      {},
      toolDefinition,
      createFakeTui(),
      process.cwd(),
    );
    expect(stripAnsi(component.render(120).join("\n"))).toContain("custom_tool");

    component.updateResult(
      {
        content: [],
        details: {},
        isError: false,
      },
      false,
    );

    expect(stripAnsi(component.render(120).join("\n"))).toContain("done");
  });

  test("does not promote renderer spacer rows into card height", () => {
    const toolDefinition: ToolDefinition = {
      ...createBaseToolDefinition(),
      renderResult: () => new Text("\nfirst\n\nsecond", 0, 0),
    };
    const component = new ToolExecutionComponent(
      "custom_tool",
      "tool-spacers",
      {},
      {},
      toolDefinition,
      createFakeTui(),
      process.cwd(),
    );

    component.updateResult({ content: [], isError: false });
    const lines = component.render(80).map(stripAnsi);

    expect(lines.filter((line) => line.trim() === "")).toHaveLength(0);
    expect(lines.join("\n")).toContain("first");
    expect(lines.join("\n")).toContain("second");
  });

  test("gives every built-in and generic tool one bordered lifecycle card", () => {
    const cwd = process.cwd();
    const definitions = createAllToolDefinitions(cwd);
    const cases: Array<{
      readonly name: string;
      readonly args: Record<string, unknown>;
      readonly definition?: ExecutionDefinition;
    }> = [
      { name: "read", args: { path: "README.md" }, definition: definitions.read },
      { name: "bash", args: { command: "printf hello" }, definition: definitions.bash },
      {
        name: "edit",
        args: { path: "README.md", edits: [{ oldText: "before", newText: "after" }] },
        definition: definitions.edit,
      },
      {
        name: "write",
        args: { path: "notes.md", content: "hello" },
        definition: definitions.write,
      },
      { name: "grep", args: { pattern: "hello", path: "." }, definition: definitions.grep },
      { name: "find", args: { pattern: "*.ts", path: "." }, definition: definitions.find },
      { name: "ls", args: { path: "." }, definition: definitions.ls },
      { name: "plan", args: { op: "review", steps: ["inspect"] } },
      { name: "scratch", args: { input: "temporary notes" } },
    ];

    for (const scenario of cases) {
      const component = new ToolExecutionComponent(
        scenario.name,
        `card-${scenario.name}`,
        scenario.args,
        {},
        scenario.definition,
        createFakeTui(),
        cwd,
      );
      const running = stripAnsi(component.render(120).join("\n"));
      expect(running).toContain(scenario.name);
      expect((running.match(/╭─/g) ?? []).length).toBe(1);
      expect((running.match(/╰─/g) ?? []).length).toBe(1);

      component.updateResult({ content: [{ type: "text", text: "result" }], isError: false });
      const settled = stripAnsi(component.render(120).join("\n"));
      expect((settled.match(/╭─/g) ?? []).length).toBe(1);
      expect((settled.match(/╰─/g) ?? []).length).toBe(1);
    }
  });

  test("uses built-in rendering for built-in overrides without custom renderers", () => {
    const overrideDefinition: ToolDefinition = {
      ...createBaseToolDefinition("edit"),
    };

    const component = new ToolExecutionComponent(
      "edit",
      "tool-2",
      { path: "README.md", oldText: "before", newText: "after" },
      {},
      overrideDefinition,
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult({
      content: [],
      details: { diff: "+1 after", firstChangedLine: 1 },
      isError: false,
    });
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("edit");
    expect(rendered).toContain("README.md");
    expect(rendered).not.toContain(":1");
  });

  test("preserves legacy file_path rendering compatibility for built-in tools", () => {
    const component = new ToolExecutionComponent(
      "read",
      "tool-3",
      { file_path: "README.md" },
      {},
      undefined,
      createFakeTui(),
      process.cwd(),
    );
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("read");
    expect(rendered).toContain("README.md");
  });

  test("reuses the read renderer without changing its rendered output", () => {
    const args = { path: "README.md" };
    const result = { content: [{ type: "text" as const, text: "one\ntwo" }], isError: false };
    const transferredDefinition: ReturnType<typeof createReadToolDefinition> = {
      ...createReadToolDefinition(process.cwd()),
      ...createReadToolRenderer(),
    };
    const builtIn = new ToolExecutionComponent(
      "read",
      "read-built-in",
      args,
      {},
      createReadToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    const transferred = new ToolExecutionComponent(
      "read",
      "read-transferred",
      args,
      {},
      transferredDefinition,
      createFakeTui(),
      process.cwd(),
    );

    builtIn.updateResult(result);
    transferred.updateResult(result);
    expect(renderText(transferred, 120)).toBe(renderText(builtIn, 120));
  });

  test("canonical cards preserve compact skill read previews", () => {
    const cwd = process.cwd();
    const path = join(cwd, "attio", "SKILL.md");
    const component = new ToolExecutionComponent(
      "read",
      "canonical-read",
      { path },
      {},
      createAllToolDefinitions(cwd).read,
      createFakeTui(),
      cwd,
    );
    expect(renderText(component, 120)).toContain("[skill] attio");
    component.updateResult({ content: [{ type: "text", text: "skill body" }], isError: false });
    expect(renderText(component, 120)).toContain("[skill] attio");
  });

  test("canonical cards preserve compact resource read previews", () => {
    const cwd = process.cwd();
    const component = new ToolExecutionComponent(
      "read",
      "canonical-resource",
      { path: join(cwd, ".sypi", "AGENTS.md") },
      {},
      createAllToolDefinitions(cwd).read,
      createFakeTui(),
      cwd,
    );
    expect(renderText(component, 120)).toContain("read resource .sypi/AGENTS.md");
    component.updateResult({ content: [{ type: "text", text: "resource body" }], isError: false });
    expect(renderText(component, 120)).toContain("resource .sypi/AGENTS.md");
  });

  test("canonical cards preserve incremental write previews", () => {
    const cwd = process.cwd();
    const component = new ToolExecutionComponent(
      "write",
      "canonical-write",
      { path: "notes.ts", content: "const one = 1;" },
      {},
      createAllToolDefinitions(cwd).write,
      createFakeTui(),
      cwd,
    );
    component.updateArgs({ path: "notes.ts", content: "const one = 1;\nconst two = 2;" });
    expect(renderText(component, 120)).toContain("const two = 2;");
  });

  test("bash execute emits an initial empty partial update before output arrives", async () => {
    const updates: Array<{ content: Array<{ type: string; text?: string }>; details?: unknown }> =
      [];
    const operations: BashOperations = {
      exec: async () => {
        await new Promise((done) => setTimeout(done, 10));
        return { exitCode: 0 };
      },
    };
    const tool = createBashToolDefinition(process.cwd(), {
      operations,
      exposeSessionEnvironment: false,
    });
    const promise = tool.execute(
      "tool-bash-1",
      { command: "sleep 10" },
      undefined,
      (update) =>
        updates.push(
          update as { content: Array<{ type: string; text?: string }>; details?: unknown },
        ),
      {} as never,
    );
    expect(updates).toEqual([{ content: [], details: undefined }]);
    await promise;
  });

  test("bash renderer does not duplicate final full output truncation details", async () => {
    const operations: BashOperations = {
      exec: async (_command, _cwd, { onData }) => {
        for (let i = 1; i <= 4000; i++) {
          onData(Buffer.from(`line-${String(i).padStart(4, "0")}\n`));
        }
        return { exitCode: 0 };
      },
    };
    const tool = createBashToolDefinition(process.cwd(), {
      operations,
      exposeSessionEnvironment: false,
    });
    const result = await tool.execute(
      "tool-bash-1b",
      { command: "generate output" },
      undefined,
      undefined,
      {} as never,
    );
    const component = new ToolExecutionComponent(
      "bash",
      "tool-bash-1b",
      { command: "generate output" },
      {},
      tool,
      createFakeTui(),
      process.cwd(),
    );
    component.setExpanded(true);
    component.updateResult({ ...result, isError: false }, false);

    const rendered = stripAnsi(component.render(200).join("\n"));
    expect(rendered.match(/Full output:/g)?.length ?? 0).toBe(1);
    expect(rendered).toContain("line-4000");
    expect(rendered).toContain("Truncated: showing 2000 of 4000 lines");
    expect(rendered).not.toContain("[Showing lines 2001-4000 of 4000. Full output:");
  });

  test("does not duplicate built-in headers when passed the active built-in definition", () => {
    const component = new ToolExecutionComponent(
      "read",
      "tool-4",
      { path: "README.md" },
      {},
      createReadToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "hello" }], details: undefined, isError: false },
      false,
    );
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect((rendered.match(/╭─/g) ?? []).length).toBe(1);
  });

  test("inherits missing built-in result renderer slot from the built-in tool", () => {
    const overrideDefinition: ToolDefinition = {
      ...createBaseToolDefinition("read"),
      renderCall: () => new Text("override call", 0, 0),
    };

    const component = new ToolExecutionComponent(
      "read",
      "tool-4b",
      { path: "notes.txt" },
      {},
      overrideDefinition,
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "hello" }], details: undefined, isError: false },
      false,
    );
    component.setExpanded(true);
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("hello");
    expect(rendered).not.toContain("override call");
  });

  test("inherits missing built-in call renderer slot from the built-in tool", () => {
    const overrideDefinition: ToolDefinition = {
      ...createBaseToolDefinition("read"),
      renderResult: () => new Text("override result", 0, 0),
    };

    const component = new ToolExecutionComponent(
      "read",
      "tool-4c",
      { path: "README.md" },
      {},
      overrideDefinition,
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "hello" }], details: undefined, isError: false },
      false,
    );
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("read");
    expect(rendered).toContain("README.md");
    expect(rendered).toContain("override result");
  });

  test("uses custom renderers for built-in overrides that reuse built-in definition parameters", () => {
    const builtInDefinition = createReadToolDefinition(process.cwd());
    const component = new ToolExecutionComponent(
      "read",
      "tool-4d",
      { path: "README.md" },
      {},
      {
        ...builtInDefinition,
        renderCall: () => new Text("override call", 0, 0),
        renderResult: () => new Text("override result", 0, 0),
      },
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "hello" }], details: undefined, isError: false },
      false,
    );
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("override result");
    expect(rendered).not.toContain("override call");
    expect(rendered).not.toContain("read README.md");
  });

  test("uses custom renderers for built-in overrides that reuse wrapped built-in tool parameters", () => {
    const builtInTool = createReadTool(process.cwd());
    const component = new ToolExecutionComponent(
      "read",
      "tool-4e",
      { path: "README.md" },
      {},
      {
        ...createBaseToolDefinition("read"),
        parameters: builtInTool.parameters,
        renderCall: () => new Text("wrapped override call", 0, 0),
        renderResult: () => new Text("wrapped override result", 0, 0),
      },
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "hello" }], details: undefined, isError: false },
      false,
    );
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("wrapped override result");
    expect(rendered).not.toContain("wrapped override call");
  });

  test("shares renderer state across custom call and result slots", () => {
    type RenderState = { token?: string };
    const toolDefinition: ToolDefinition<TSchema, unknown, RenderState> = {
      ...createBaseToolDefinition(),
      renderCall: (_args, _theme, context) => {
        context.state.token ??= "shared-token";
        return new Text(`custom call ${context.state.token}`, 0, 0);
      },
      renderResult: (_result, _options, _theme, context) => {
        return new Text(`custom result ${context.state.token}`, 0, 0);
      },
    };

    const component = new ToolExecutionComponent(
      "custom_tool",
      "tool-5",
      {},
      {},
      toolDefinition,
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "done" }], details: {}, isError: false },
      false,
    );
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("custom result shared-token");
    expect(rendered).not.toContain("custom call shared-token");
  });

  test("exposes args in render result context", () => {
    const toolDefinition: ToolDefinition = {
      ...createBaseToolDefinition(),
      renderCall: () => new Text("call", 0, 0),
      renderResult: (_result, _options, _theme, context) =>
        new Text(`arg:${(context.args as { foo: string }).foo}`, 0, 0),
    };

    const component = new ToolExecutionComponent(
      "custom_tool",
      "tool-5b",
      { foo: "bar" },
      {},
      toolDefinition,
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "done" }], details: {}, isError: false },
      false,
    );
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("arg:bar");
  });

  test("falls back when custom renderers are absent", () => {
    const toolDefinition: ToolDefinition = {
      ...createBaseToolDefinition(),
    };

    const component = new ToolExecutionComponent(
      "custom_tool",
      "tool-6",
      { foo: "bar" },
      {},
      toolDefinition,
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "done" }], details: {}, isError: false },
      false,
    );
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("custom_tool");
    expect(rendered).toContain("done");
    expect(rendered).toContain("click to expand");
    expect(rendered).not.toContain('"foo"');
  });

  test("trims trailing blank display lines from write previews", () => {
    const component = new ToolExecutionComponent(
      "write",
      "tool-7",
      { path: "README.md", content: "one\ntwo\n" },
      {},
      createWriteToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("one");
    expect(rendered).toContain("two");
    expect(rendered).not.toContain("two\n\n");
  });

  test("trims trailing blank display lines from read results", () => {
    const component = new ToolExecutionComponent(
      "read",
      "tool-8",
      { path: "notes.txt" },
      {},
      createReadToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "one\ntwo\n" }], details: undefined, isError: false },
      false,
    );
    component.setExpanded(true);
    const rendered = stripAnsi(component.render(120).join("\n"));
    expect(rendered).toContain("one");
    expect(rendered).toContain("two");
    expect(rendered).not.toContain("two\n\n");
  });

  test("does not syntax-highlight read errors based on the requested file path", () => {
    const component = new ToolExecutionComponent(
      "read",
      "tool-read-error-highlighting",
      { path: "config.exs", offset: 120, limit: 130 },
      {},
      createReadToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    const error = "Offset 120 is beyond end of file (96 lines total)";
    component.updateResult(
      { content: [{ type: "text", text: error }], details: undefined, isError: true },
      false,
    );

    const rendered = component.render(120).join("\n");
    expect(stripAnsi(rendered)).toContain(error);
    expect(rendered).toContain(theme.fg("toolOutput", error));
  });

  test("collapses ordinary read results until expanded", () => {
    const component = new ToolExecutionComponent(
      "read",
      "tool-ordinary-read-collapsed",
      { path: "notes.txt" },
      {},
      createReadToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    component.updateResult(
      { content: [{ type: "text", text: "hidden content" }], details: undefined, isError: false },
      false,
    );

    const collapsed = stripAnsi(component.render(120).join("\n"));
    expect(collapsed).toContain("read");
    expect(collapsed).toContain("notes.txt");
    expect(collapsed).not.toContain("hidden content");

    component.setExpanded(true);
    const expanded = stripAnsi(component.render(120).join("\n"));
    expect(expanded).toContain("hidden content");
  });

  for (const scenario of [
    {
      title: "SKILL.md",
      path: join(process.cwd(), "attio", "SKILL.md"),
      content: "---\nname: attio\ndescription: CRM helper\n---\n\n# Hidden skill instructions",
      compact: "[skill] attio",
      hidden: "Hidden skill instructions",
      absent: "read skill attio",
    },
    {
      title: "AGENTS.md",
      path: join(process.cwd(), ".pi", "AGENTS.md"),
      content: "Hidden resource instructions",
      compact: "read resource .pi/AGENTS.md",
      hidden: "Hidden resource instructions",
      absent: undefined,
    },
    {
      title: "outside AGENTS.md",
      cwd: LONG_FIXTURE_CWD,
      path: resolve(LONG_FIXTURE_CWD, "..", "AGENTS.md"),
      content: "Hidden outside resource instructions",
      compact: "AGENTS.md",
      hidden: "Hidden outside resource instructions",
      absent: undefined,
    },
    {
      title: "Pi documentation",
      path: getReadmePath(),
      content: "Hidden docs content",
      compact: "read docs README.md",
      hidden: "Hidden docs content",
      absent: undefined,
    },
  ] as const) {
    test(`renders ${scenario.title} read results compactly until expanded`, () => {
      const cwd = scenario.cwd ?? process.cwd();
      const component = new ToolExecutionComponent(
        "read",
        `tool-compact-${scenario.title}`,
        { path: scenario.path },
        {},
        createReadToolDefinition(cwd),
        createFakeTui(),
        cwd,
      );
      component.updateResult(
        { content: [{ type: "text", text: scenario.content }], details: undefined, isError: false },
        false,
      );

      const collapsed = renderText(component, 120);
      const compact = scenario.cwd ? renderUnwrappedText(component, 120) : collapsed;
      expect(compact).toContain(scenario.compact);
      expect(collapsed).not.toContain(scenario.hidden);
      for (const absentText of scenario.absent ? [scenario.absent] : []) {
        expect(collapsed).not.toContain(absentText);
      }

      component.setExpanded(true);
      const expanded = renderText(component, 120);
      expect(expanded).toContain(scenario.hidden);
    });
  }

  for (const scenario of [
    {
      title: "SKILL.md",
      path: join(process.cwd(), "attio", "SKILL.md"),
      compact: "[skill] attio:120-329",
    },
    { title: "Pi documentation", path: getReadmePath(), compact: "read docs README.md:120-329" },
  ] as const) {
    test(`shows the read line range in compact ${scenario.title} reads before the expand hint`, () => {
      const component = new ToolExecutionComponent(
        "read",
        `tool-compact-range-${scenario.title}`,
        { path: scenario.path, offset: 120, limit: 210 },
        {},
        createReadToolDefinition(process.cwd()),
        createFakeTui(),
        process.cwd(),
      );

      const collapsed = stripAnsi(component.render(120).join("\n"));
      expect(collapsed).toContain(scenario.compact);
      expect(collapsed.indexOf(":120-329")).toBeLessThan(collapsed.indexOf("to expand"));
    });
  }
});
