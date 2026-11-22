import { afterEach, describe, expect, it } from "vitest";
import { Slot } from "../../slots/slot.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import { toolCards } from "./index.tsx";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

interface Tool {
  readonly id: string;
  readonly name: string;
  readonly input: string;
  readonly output?: string;
  readonly ok?: boolean;
}

const slotOf = (name: string): string =>
  `tool.card.${name.toLowerCase().replace(/[^a-z0-9-]+/gu, "-")}`;

/** Mounts the cards of `tools` the way the transcript draws them: one slot per call with its id. */
/** The frame row holding `text`. */
const rowWith = (frame: string, text: string): string =>
  frame.split("\n").find((row) => row.includes(text)) ?? "";

async function mount(
  tools: readonly Tool[],
  settings: Record<string, Record<string, unknown>> = {},
) {
  const m = await mountFeature(toolCards, ["stop"], { settings });
  mounted = m;
  m.client.switchSession("s1");
  let seq = 0;
  m.emit({
    type: "message.started",
    sessionId: "s1",
    seq: ++seq,
    messageId: "m1",
    role: "assistant",
  });
  for (const tool of tools) {
    m.emit({
      type: "toolcall.started",
      sessionId: "s1",
      seq: ++seq,
      messageId: "m1",
      toolCallId: tool.id,
      name: tool.name,
      input: tool.input,
    });
    if (tool.output !== undefined) {
      m.emit({
        type: "toolcall.output",
        sessionId: "s1",
        seq: ++seq,
        toolCallId: tool.id,
        text: tool.output,
      });
    }
    if (tool.ok !== undefined) {
      m.emit({
        type: "toolcall.finished",
        sessionId: "s1",
        seq: ++seq,
        toolCallId: tool.id,
        ok: tool.ok,
      });
    }
  }
  m.slots.register({
    slot: "stop",
    owner: "test",
    op: { kind: "add" },
    render: () => (
      <>
        {tools.map((tool) => (
          <Slot key={tool.id} id={slotOf(tool.name)} props={{ toolCallId: tool.id }} />
        ))}
      </>
    ),
  });
  await m.settle();
  return m;
}

const numbered = (n: number, word = "line"): string =>
  Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join("\n");

const toggle = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};

describe("tool cards", () => {
  it("starts a read collapsed, opens on press and closes again", async () => {
    const m = await mount([
      {
        id: "c1",
        name: "read",
        input: JSON.stringify({ path: "src/app.ts", range: { offset: 0, length: 4096 } }),
        output: "export const greeting = 'hi';\nexport const n = 1;\n",
        ok: true,
      },
    ]);
    expect(m.view.frame()).toContain("src/app.ts [0-4096]");
    expect(m.view.frame()).not.toContain("greeting");
    await toggle(m, /read/u);
    expect(m.view.frame()).toContain("export const greeting");
    expect(m.view.frame()).toContain("bytes 0-4096");
    await toggle(m, /read/u);
    expect(m.view.frame()).not.toContain("greeting");
  });

  it("shows a read's line window from title-only input too", async () => {
    const m = await mount([
      {
        id: "c1",
        name: "read",
        input: JSON.stringify({ path: "a.py", offset: 9, limit: 5 }),
        output: "x = 1\n",
        ok: true,
      },
      { id: "c2", name: "read", input: "read src/app.ts", output: "y\n", ok: true },
    ]);
    expect(m.view.frame()).toContain("a.py:10-14");
    expect(m.view.frame()).toContain("src/app.ts");
    expect(m.view.frame()).not.toContain("read read");
  });

  it("lists search matches", async () => {
    const m = await mount(
      [
        {
          id: "c1",
          name: "workspace_search",
          input: JSON.stringify({
            query: "greeting",
            excludes: [],
            maxFiles: 10,
            maxBytes: 100,
            maxResults: 5,
          }),
          output: "src/app.ts:1: export const greeting\nsrc/util.ts:7: greeting()\n",
          ok: true,
        },
      ],
      { tools: { collapsedSearch: false } },
    );
    expect(m.view.frame()).toContain("greeting");
    expect(m.view.frame()).toContain("src/app.ts:1: export const greeting");
    expect(m.view.frame()).toContain("src/util.ts:7: greeting()");
  });

  it("draws an edit as a diff from old and new text, and from a plain replacement", async () => {
    const m = await mount([
      {
        id: "c1",
        name: "edit",
        input: JSON.stringify({
          path: "src/app.ts",
          oldText: "const a = 1;",
          newText: "const a = 2;",
        }),
        ok: true,
      },
      {
        id: "c2",
        name: "edit",
        input: JSON.stringify({
          path: "b.ts",
          expectedRevision: "sha256:x",
          replacement: "export {};\n",
        }),
        ok: true,
      },
    ]);
    expect(m.view.frame()).toContain("- const a = 1;");
    expect(m.view.frame()).toContain("+ const a = 2;");
    expect(m.view.frame()).toContain("+ export {};");
  });

  it("draws an edit side by side when the diff layout setting is split", async () => {
    const edit = {
      id: "c1",
      name: "edit",
      input: JSON.stringify({ path: "a.ts", oldText: "const a = 1;", newText: "const a = 2;" }),
      ok: true,
    };
    const m = await mount([edit], { tools: { diffMode: "split" } });
    expect(rowWith(m.view.frame(), "const a = 1;")).toContain("const a = 2;");
  });

  it("shows a write's content with its path", async () => {
    const m = await mount(
      [
        {
          id: "c1",
          name: "write",
          input: JSON.stringify({
            path: "notes.md",
            mode: "create",
            expectedRevision: "target-absent",
            content: "# Notes\nhello\n",
          }),
          ok: true,
        },
      ],
      { tools: { collapsedWrite: false } },
    );
    expect(m.view.frame()).toContain("notes.md");
    expect(m.view.frame()).toContain("hello");
    expect(m.view.frame()).toContain("create");
  });

  it("shows a command, keeps the output tail and the exit code, and marks failure", async () => {
    const m = await mount(
      [
        {
          id: "c1",
          name: "command",
          input: JSON.stringify({
            executable: "/usr/bin/make",
            argv: ["test", "-j2"],
            cwd: ".",
            why: "run tests",
          }),
          output: `${numbered(9)}\nexit code: 2`,
          ok: false,
        },
      ],
      { tools: { bodyRows: 3 } },
    );
    const frame = m.view.frame();
    expect(frame).toContain("/usr/bin/make test -j2");
    expect(frame).toContain("\u2717");
    expect(frame).toContain("line 9");
    expect(frame).not.toContain("line 2");
    expect(frame).toContain("exit 2");
    expect(frame).toContain("show 7 more rows");
    await toggle(m, /show 7 more rows/u);
    expect(m.view.frame()).toContain("line 2");
    expect(m.view.frame()).toContain("show less");
  });

  it("shows an MCP call by server and tool with JSON arguments and result", async () => {
    const m = await mount(
      [
        {
          id: "c1",
          name: "mcp__plane__list_issues",
          input: JSON.stringify({ project: "SYPI" }),
          output: '{"count":2}',
          ok: true,
        },
      ],
      { tools: { collapsedMcp: false } },
    );
    expect(m.view.frame()).toContain("plane/list_issues");
    expect(m.view.frame()).toContain('"project": "SYPI"');
    expect(m.view.frame()).toContain('"count": 2');
  });

  it("shows web and skill calls and falls back for unknown tools", async () => {
    const m = await mount(
      [
        {
          id: "c1",
          name: "web_fetch",
          input: JSON.stringify({ url: "https://example.com/doc" }),
          output: "Example Domain",
          ok: true,
        },
        {
          id: "c2",
          name: "read_skill_resource",
          input: JSON.stringify({ skillId: "release", path: "notes.md" }),
          output: "steps",
          ok: true,
        },
        {
          id: "c3",
          name: "teleport",
          input: JSON.stringify({ to: "mars" }),
          output: "arrived",
          ok: true,
        },
      ],
      { tools: { collapsedWeb: false, collapsedSkill: false, collapsedOther: false } },
    );
    const frame = m.view.frame();
    expect(frame).toContain("https://example.com/doc");
    expect(frame).toContain("Example Domain");
    expect(frame).toContain("release");
    expect(frame).toContain("steps");
    expect(frame).toContain("teleport");
    expect(frame).toContain('"to": "mars"');
    expect(frame).toContain("arrived");
  });

  it("a plugin replacement of tool.card.bash wins", async () => {
    const m = await mount([{ id: "c1", name: "bash", input: "bash ls", output: "x", ok: true }]);
    m.slots.register({
      slot: "tool.card.bash",
      owner: "plugin",
      op: { kind: "replace" },
      render: () => <span>custom bash card</span>,
    });
    await m.settle();
    expect(m.view.frame()).toContain("custom bash card");
    expect(m.view.frame()).not.toContain("ls");
  });

  it("body rows, titles and the elapsed time follow settings", async () => {
    const m = await mount(
      [{ id: "c1", name: "search", input: "search needle", output: numbered(8, "hit"), ok: true }],
      { tools: { collapsedSearch: false, bodyRows: 2 } },
    );
    m.emit({
      type: "tool.started",
      sessionId: "s1",
      seq: 90,
      callId: "c1",
      tool: "search",
      startedAt: 1,
    });
    m.emit({
      type: "tool.finished",
      sessionId: "s1",
      seq: 91,
      callId: "c1",
      elapsedMs: 1500,
      outcome: "completed",
    });
    await m.settle();
    expect(m.view.frame()).toContain("hit 2");
    expect(m.view.frame()).not.toContain("hit 3");
    expect(m.view.frame()).toContain("1.5s");
    m.config.set(
      configWith({
        tools: { collapsedSearch: false, bodyRows: 5, showElapsed: false, titleSearch: "grep" },
      }),
    );
    await m.settle();
    expect(m.view.frame()).toContain("hit 5");
    expect(m.view.frame()).not.toContain("hit 6");
    expect(m.view.frame()).not.toContain("1.5s");
    expect(m.view.frame()).toContain("grep");
  });

  it("the expand-last action opens the newest card", async () => {
    const m = await mount([
      { id: "c1", name: "read", input: "read a.ts", output: "const secret = 1;\n", ok: true },
    ]);
    expect(m.view.frame()).not.toContain("secret");
    await m.actions.run("tool.expandLast");
    await m.settle();
    expect(m.view.frame()).toContain("const secret");
  });
});
