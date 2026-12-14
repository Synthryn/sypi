import { afterEach, describe, expect, it, vi } from "vitest";
import { onFrame } from "../../../../../apps/sypi/src/state/frame.ts";
import { configWith } from "../testing.tsx";
import { mount, numbered, rowWith, toggle, unmountCards } from "./harness.tsx";

afterEach(async () => {
  vi.useRealTimers();
  await unmountCards();
});

describe("tool cards", () => {
  it("draws an unconfirmed outcome with the warning mark, not the success or failure one", async () => {
    const m = await mount([
      { id: "c1", name: "bash", input: "run a", output: "x", ok: true },
      { id: "c2", name: "bash", input: "run b", output: "y", ok: false },
      { id: "c3", name: "bash", input: "run c", output: "z", ok: false, unknown: true },
    ]);
    const frame = m.view.frame();
    expect(rowWith(frame, "run a")).toContain("\u2713");
    expect(rowWith(frame, "run b")).toContain("\u2717");
    expect(rowWith(frame, "run c")).toContain("\u25B2");
    expect(rowWith(frame, "run c")).not.toMatch(/\u2713|\u2717/u);
  });

  it("turns the running spinner, and holds its first glyph under reduced motion", async () => {
    // The cards turn at the one spinner interval the activity line uses.
    const spinner = { tools: { spinnerFrames: "\u25d0\u25d3" }, intent: { spinnerMs: 400 } };
    const run = { id: "c1", name: "bash", input: "run a" };
    // Only the ticker's interval is faked: the frame it schedules and the render settle stay real.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const moving = await mount([run], spinner);
    vi.advanceTimersByTime(399);
    await new Promise<void>((resolve) => onFrame(resolve));
    await moving.settle();
    expect(rowWith(moving.view.frame(), "run a")).toContain("\u25d0");
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => expect(rowWith(moving.view.frame(), "run a")).toContain("\u25d3"));
    await unmountCards();
    const still = await mount([run], { ...spinner, progress: { reduceMotion: true } });
    vi.advanceTimersByTime(1200);
    // Frame jobs run in order, so any tick the interval queued has landed once this one does.
    await new Promise<void>((resolve) => onFrame(resolve));
    await still.settle();
    expect(rowWith(still.view.frame(), "run a")).toContain("\u25d0");
  });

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

  it("marks a card with one disclosure chevron that follows the open and closed settings", async () => {
    const tool = { id: "c1", name: "read", input: "read src/app.ts", output: "y\n", ok: true };
    const m = await mount([tool]);
    expect(rowWith(m.view.frame(), "src/app.ts")).toMatch(/^[│▐\s]*\u25b8\s+(\S+\s+)?read/u);
    await toggle(m, /read/u);
    expect(rowWith(m.view.frame(), "src/app.ts")).toMatch(/^[│▐\s]*\u25be\s+(\S+\s+)?read/u);
    await unmountCards();
    const custom = await mount([tool], {
      tools: { closedGlyph: "OPEN-ME", iconRead: "R" },
    });
    expect(rowWith(custom.view.frame(), "src/app.ts")).toMatch(/OPEN-ME\s+▐R▌\s+read/u);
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

  it("lists a workspace search's matches as path and position, from the runtime's JSON", async () => {
    const m = await mount(
      [
        {
          id: "c1",
          name: "workspace_search",
          input: JSON.stringify({ query: "greeting", excludes: [], maxFiles: 10 }),
          output: JSON.stringify({
            matches: [
              { path: "src/app.ts", offset: 12 },
              { path: "src/util.ts", line: 7 },
            ],
            truncated: true,
          }),
          ok: true,
        },
      ],
      { tools: { collapsedSearch: false } },
    );
    const frame = m.view.frame();
    expect(frame).toContain("greeting");
    expect(frame).toContain("2 matches in 2 files");
    expect(frame).toContain("src/app.ts @12");
    expect(frame).toContain("src/util.ts:7");
    expect(frame).toContain("the tool returned only part of the results");
    expect(frame).not.toContain("{");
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

  it("shows the exit code the runtime reported, also a success the output never mentions", async () => {
    const m = await mount([
      {
        id: "c1",
        name: "command",
        input: JSON.stringify({ executable: "/bin/echo", argv: ["hi"], cwd: "." }),
        output: "hi\n",
        ok: true,
        exitCode: 0,
      },
      {
        id: "c2",
        name: "command",
        input: JSON.stringify({ executable: "/bin/false", argv: [], cwd: "." }),
        output: "",
        ok: false,
        exitCode: 1,
      },
    ]);
    expect(m.view.frame()).toContain("exit 0");
    expect(m.view.frame()).toContain("exit 1");
  });

  it("draws an edit from the diff in its arguments", async () => {
    const m = await mount(
      [
        {
          id: "e1",
          name: "edit",
          input: JSON.stringify({ path: "src/a.ts", diff: "-const a = 1;\n+const a = 2;" }),
          output: "src/a.ts · +1 / -1 · collapsed diff",
          ok: true,
        },
      ],
      { tools: { collapsedEdit: false } },
    );
    expect(m.view.frame()).toContain("const a = 2;");
    expect(m.view.frame()).toContain("const a = 1;");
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
    expect(m.view.frame()).toContain("count 2");
    expect(m.view.frame()).not.toContain('"count"');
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

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("tool card motion", () => {
  const read = [
    {
      id: "c1",
      name: "read",
      input: JSON.stringify({ path: "src/app.ts" }),
      output: "export const greeting = 'hi';\n",
      ok: true,
    },
  ];

  it("turns the marker and grows the body, and lands open", async () => {
    // The animation clock runs fifty times slower, so a loaded machine still sees it half way.
    const real = performance.now.bind(performance);
    let jump = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => real() / 50 + jump);
    try {
      const m = await mount(read, { progress: { cardMotion: true } });
      await toggle(m, /read/u);
      await wait(60);
      await m.settle();
      expect(rowWith(m.view.frame(), "read")).toContain("\u25e2");
      jump = 10_000;
      await wait(100);
      await m.settle();
      expect(rowWith(m.view.frame(), "read")).toContain("\u25be");
      expect(m.view.frame()).toContain("greeting");
    } finally {
      clock.mockRestore();
    }
  });

  it("is instant with reduced motion", async () => {
    const m = await mount(read, { progress: { cardMotion: true, reduceMotion: true } });
    await toggle(m, /read/u);
    expect(rowWith(m.view.frame(), "read")).toContain("\u25be");
    expect(m.view.frame()).toContain("greeting");
    await toggle(m, /read/u);
    expect(m.view.frame()).not.toContain("greeting");
  });
});
