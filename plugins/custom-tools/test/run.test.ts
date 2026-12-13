import { describe, expect, it, vi } from "vitest";
import { matchesToolSchema } from "../../../packages/protocol/src/plugin-customization-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { listTools, runCustom } from "../src/run.ts";
import { lint, sandbox } from "./helpers.ts";

const spawned = vi.hoisted(() => vi.fn<(...args: unknown[]) => unknown>());
vi.mock("node:child_process", () => ({
  spawn: spawned,
  spawnSync: spawned,
  exec: spawned,
  execSync: spawned,
  execFile: spawned,
  execFileSync: spawned,
  fork: spawned,
}));

function setup() {
  const box = sandbox();
  box.putWorkspace("lint.tool.json", { ...lint, timeoutSeconds: 30 });
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const reply = { status: "completed", text: "all clean" };
  const nested = async (name: string, argumentsJson: string) => {
    calls.push({ name, input: JSON.parse(argumentsJson) });
    return reply;
  };
  return { box, calls, reply, nested };
}

describe("runCustom", () => {
  it("makes exactly one nested command call with the rendered argv", async () => {
    const { box, calls, nested } = setup();
    const result = await runCustom(
      box,
      true,
      { name: "lint", arguments: '{"path":"src/a b.ts","n":2}' },
      nested,
    );
    expect(result).toEqual({ ok: true, status: "completed", text: "all clean" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.name).toBe("command");
    expect(calls[0]?.input).toMatchObject({
      executable: "scripts/lint.sh",
      argv: ["--fix", "src/a b.ts", "--count=2"],
      cwd: ".",
      timeoutSeconds: 30,
    });
  });

  it("surfaces a denied or failed command as not ok", async () => {
    const { box } = setup();
    const result = await runCustom(
      box,
      true,
      { name: "lint", arguments: '{"path":"p"}' },
      async () => ({
        status: "denied",
        text: "user said no",
      }),
    );
    expect(result).toEqual({ ok: false, status: "denied", text: "user said no" });
  });

  it.each([
    [{ name: "nope" }, /No drop-in tool named/u],
    [{ name: "lint" }, /missing required argument path/u],
    [{ name: "lint", arguments: "{oops" }, /JSON text/u],
    [{ name: "lint", arguments: '{"path":"p","n":"1"}' }, /must be a integer/u],
  ])("runs nothing for %j", async (input, reason) => {
    const { box, calls, nested } = setup();
    const result = await runCustom(box, true, input, nested);
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(reason);
    expect(calls).toEqual([]);
  });

  it("never starts a process itself, only asks the session's command tool", async () => {
    const { box, calls, nested } = setup();
    await runCustom(box, true, { name: "lint", arguments: '{"path":"p"}' }, nested);
    expect(calls).toHaveLength(1);
    expect(spawned).not.toHaveBeenCalled();
  });

  it("runs nothing while switched off", async () => {
    const { box, calls, nested } = setup();
    expect(
      (await runCustom(box, false, { name: "lint", arguments: '{"path":"p"}' }, nested)).ok,
    ).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("listTools", () => {
  it("marks workspace tools as untrusted and gives the schema as JSON text", () => {
    const { box } = setup();
    const listed = listTools(box, true) as {
      tools: { description: string; properties: string; required: string[] }[];
    };
    expect(listed.tools[0]?.description).toBe("(workspace-defined) Lint a path");
    expect(JSON.parse(listed.tools[0]?.properties ?? "")).toMatchObject({
      path: { type: "string" },
    });
    expect(listed.tools[0]?.required).toEqual(["path"]);
    expect((listTools(box, false) as { tools: unknown[] }).tools).toEqual([]);
  });
});

describe("custom.list against its declared output schema", () => {
  const schema = manifest.tools.find((tool) => tool.contributionId === "custom.list")
    ?.outputSchema as Parameters<typeof matchesToolSchema>[0];

  it("accepts an ordinary listing", () => {
    const { box } = setup();
    expect(matchesToolSchema(schema, listTools(box, true))).toBe(true);
  });

  it("still validates for a hostile directory: many files, long names, long clashes, many required names", () => {
    const box = sandbox();
    const long = "n".repeat(240);
    const dup = "d".repeat(64);
    box.putHome("a.tool.json", { ...lint, name: dup });
    for (let i = 0; i < 120; i += 1) box.putHome(`h${i}.tool.json`, "{");
    // The first twelve clash with each other (long messages); the rest are hidden by the home tool.
    for (let i = 0; i < 12; i += 1)
      box.putWorkspace(`a${long}${i}.tool.json`, { ...lint, name: "e".repeat(64) });
    for (let i = 0; i < 100; i += 1)
      box.putWorkspace(`n${long}${i}.tool.json`, { ...lint, name: dup });
    const names = Array.from({ length: 64 }, (_, i) => `p${"x".repeat(60)}`.slice(0, 61) + i);
    box.putWorkspace("many.tool.json", {
      ...lint,
      name: "many",
      args: [],
      inputSchema: Object.fromEntries(names.map((n) => [n, { type: "string", maxLength: 1 }])),
      required: names,
    });
    const listed = listTools(box, true) as { errors: { error: string }[] };
    expect(listed.errors.length).toBeGreaterThan(0);
    expect(matchesToolSchema(schema, listed)).toBe(true);
  });
});
