import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createBridge, noSpend, type EffectResult } from "../src/bridges.ts";
import { DEFAULTS } from "../src/config.ts";
import { Kernel } from "../src/kernel.ts";
import { launchFor } from "../src/launch.ts";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "sypi-eval-bridge-")));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
const on = { ...DEFAULTS, bridges: true };
const signal = new AbortController().signal;

/** A host that grants `granted` tools and answers every model call with the same text. */
const host = (granted: string[], answer = "pong") => {
  const effects: string[] = [];
  const run = async (effect: { kind: string; [key: string]: unknown }): Promise<EffectResult> => {
    effects.push(effect.kind);
    if (effect.kind === "tool.catalog")
      return {
        status: "completed",
        value: { tools: granted.map((name) => ({ name })) },
      };
    if (effect.kind === "tool.nested")
      return granted.includes(String(effect["name"]))
        ? {
            status: "completed",
            value: { status: "completed", text: '{"n":1}' },
          }
        : {
            status: "completed",
            value: { status: "denied", text: "needs approval" },
          };
    if (effect.kind === "model.background")
      return {
        status: "completed",
        value: {
          text: answer,
          usage: { inputTokens: 10, outputTokens: 5, costMicroUsd: 10000 },
        },
      };
    return { status: "refused", reason: "not granted" };
  };
  return { effects, run: run as Parameters<typeof createBridge>[1] };
};

describe("bridge grants", () => {
  it("is closed unless the switch is on, and per bridge", () => {
    expect(createBridge(DEFAULTS, host([]).run, "r", noSpend()).ops).toEqual([]);
    const some = createBridge(
      { ...on, bridgeAgents: false, bridgeJudge: false },
      host([]).run,
      "r",
      noSpend(),
    );
    expect(some.ops).toEqual(["tool", "completion"]);
  });

  it("refuses a tool the session does not offer, and runs one it does", async () => {
    const denied = createBridge(on, host([]).run, "r", noSpend());
    await expect(denied.handle("tool", { name: "write", arguments: {} }, signal)).rejects.toThrow(
      /not a tool of this session/,
    );
    const spend = noSpend();
    const allowed = createBridge(on, host(["write"]).run, "r", spend);
    await expect(allowed.handle("tool", { name: "write", arguments: {} }, signal)).resolves.toEqual(
      { n: 1 },
    );
    expect(spend.tools).toBe(1);
  });

  it("surfaces a nested call the host denied", async () => {
    const bridge = createBridge(on, host(["a"]).run, "r", noSpend());
    const refusing = host(["a"]);
    const denies = createBridge(
      on,
      async (effect, abort) => {
        const done = await refusing.run(effect, abort);
        return effect.kind === "tool.nested"
          ? {
              status: "completed",
              value: { status: "denied", text: "no grant" },
            }
          : done;
      },
      "r",
      noSpend(),
    );
    await expect(denies.handle("tool", { name: "a", arguments: {} }, signal)).rejects.toThrow(
      /denied/,
    );
    await expect(bridge.handle("tool", { name: "a", arguments: {} }, signal)).resolves.toEqual({
      n: 1,
    });
  });

  it("refuses a model call the host refuses, and counts one it allows", async () => {
    const refusing = createBridge(
      on,
      async () => ({ status: "refused", reason: "no model grant" }),
      "r",
      noSpend(),
    );
    await expect(refusing.handle("completion", { prompt: "hi" }, signal)).rejects.toThrow(
      /no model grant/,
    );
    const spend = noSpend();
    const bridge = createBridge(on, host([]).run, "r", spend);
    await expect(bridge.handle("completion", { prompt: "hi" }, signal)).resolves.toBe("pong");
    expect(spend).toMatchObject({
      modelCalls: 1,
      inputTokens: 10,
      outputTokens: 5,
      costMicroUsd: 10000,
    });
  });

  it("reads a judge's verdict and counts it as a model call", async () => {
    const spend = noSpend();
    const bridge = createBridge(on, host([], '{"verdict":"yes","reason":"ok"}').run, "r", spend);
    await expect(
      bridge.handle("judge", { question: "is it?", subject: "x" }, signal),
    ).resolves.toEqual({
      verdict: true,
      reason: "ok",
    });
    expect(spend.modelCalls).toBe(1);
  });

  it("stops at the per-cell call limit", async () => {
    const bridge = createBridge({ ...on, bridgeMaxCalls: 1 }, host([]).run, "r", noSpend());
    await bridge.handle("completion", { prompt: "a" }, signal);
    await expect(bridge.handle("completion", { prompt: "b" }, signal)).rejects.toThrow(
      /limit of 1/,
    );
  });

  it("runs no more calls at once than the concurrency setting", async () => {
    let now = 0;
    let peak = 0;
    const bridge = createBridge(
      { ...on, bridgeConcurrency: 2 },
      async () => {
        peak = Math.max(peak, ++now);
        await new Promise((go) => setTimeout(go, 10));
        now--;
        return { status: "completed", value: { text: "x" } };
      },
      "r",
      noSpend(),
    );
    await Promise.all(
      Array.from({ length: 6 }, () => bridge.handle("completion", { prompt: "a" }, signal)),
    );
    expect(peak).toBe(2);
  });
});

describe("bridges inside a Python cell", () => {
  it("calls tools and models from the cell and raises when a bridge is closed", async () => {
    const launch = launchFor("python", DEFAULTS, cwd);
    if ("problem" in launch) throw new Error(launch.problem);
    const kernel = new Kernel("python");
    const base = {
      timeoutMs: 15000,
      maxOutputBytes: 4000,
      maxRows: 50,
      maxColumns: 20,
      launch,
      idleMs: 0,
    };
    try {
      const bridge = createBridge(on, host(["read"]).run, "r", noSpend());
      const open = await kernel.run({
        ...base,
        code: 'print(tool.read(path="a"), completion("hi"))',
        bridge,
      });
      expect(open.stdout).toContain("{'n': 1} pong");
      const closed = await kernel.run({ ...base, code: 'completion("hi")' });
      expect(closed.ok).toBe(false);
      expect(closed.error).toMatch(/completion is off/);
    } finally {
      await kernel.stop();
    }
  });
});

describe("bridges inside a JavaScript cell", () => {
  it("reaches the host from the cell and reports a closed bridge as an error", async () => {
    const launch = launchFor("javascript", DEFAULTS, cwd);
    if ("problem" in launch) throw new Error(launch.problem);
    const kernel = new Kernel("javascript");
    const base = {
      timeoutMs: 15000,
      maxOutputBytes: 4000,
      maxRows: 50,
      maxColumns: 20,
      launch,
      idleMs: 0,
    };
    try {
      const bridge = createBridge(on, host(["read"]).run, "r", noSpend());
      const open = await kernel.run({
        ...base,
        code: '(async () => console.log(await tool.read({ path: "a" }), await completion("hi")))()',
        bridge,
      });
      expect(open.error + open.stdout).toContain("{ n: 1 } pong");
      const closed = await kernel.run({
        ...base,
        code: '(async () => completion("hi"))()',
      });
      expect(closed.ok).toBe(false);
      expect(closed.error).toMatch(/completion is off/);
    } finally {
      await kernel.stop();
    }
  });
});

const recorder = () => {
  const calls: { name: unknown; args: unknown }[] = [];
  const run = (async (effect: { kind: string; [key: string]: unknown }) => {
    if (effect.kind === "tool.catalog")
      return {
        status: "completed",
        value: { tools: ["command", "read", "write", "wait"].map((name) => ({ name })) },
      };
    calls.push({ name: effect["name"], args: JSON.parse(String(effect["argumentsJson"])) });
    return { status: "completed", value: { status: "completed", text: "ok" } };
  }) as Parameters<typeof createBridge>[1];
  return { calls, run };
};
describe("cell helpers sh, read, write, output and wait", () => {
  const expected = [
    {
      name: "command",
      args: {
        executable: realpathSync("/bin/sh"),
        argv: ["-c", "ls"],
        cwd: ".",
        why: "cell sh()",
        background: null,
        interactive: null,
        timeoutSeconds: 5,
        nonInteractive: null,
      },
    },
    { name: "read", args: { path: "a", range: { offset: 2, length: 10 } } },
    { name: "read", args: { path: "a", range: null } },
    {
      name: "write",
      args: { path: "b", mode: "create", expectedRevision: "target-absent", content: "x" },
    },
    {
      name: "write",
      args: { path: "b", mode: "replace", expectedRevision: "sha256:r", content: "y" },
    },
    { name: "read", args: { path: "@jobs/j1/streams/stderr", range: null } },
    { name: "wait", args: { jobs: ["j1"], timeoutSeconds: 3, until: "all" } },
    { name: "wait", args: { jobs: null, timeoutSeconds: null, until: null } },
  ];
  const sources = {
    python: [
      'sh("ls", timeout=5)',
      'read("a", 2, 10)',
      'read("a")',
      'write("b", "x")',
      'write("b", "y", revision="sha256:r")',
      'output("j1", "stderr")',
      'wait(["j1"], timeout=3, until="all")',
      "wait()",
    ].join("\n"),
    javascript: `(async () => {
      await sh("ls", { timeout: 5 });
      await read("a", { offset: 2, limit: 10 });
      await read("a");
      await write("b", "x");
      await write("b", "y", { revision: "sha256:r" });
      await output("j1", { stream: "stderr" });
      await wait({ jobs: ["j1"], timeout: 3, until: "all" });
      await wait();
    })()`,
  } as const;

  for (const language of ["python", "javascript"] as const) {
    it(`sends the tool bridge's arguments and is refused without bridgeTools (${language})`, async () => {
      const launch = launchFor(language, DEFAULTS, cwd);
      if ("problem" in launch) throw new Error(launch.problem);
      const kernel = new Kernel(language);
      const base = {
        timeoutMs: 15000,
        maxOutputBytes: 4000,
        maxRows: 50,
        maxColumns: 20,
        launch,
        idleMs: 0,
        code: sources[language],
      };
      try {
        const seen = recorder();
        const open = await kernel.run({
          ...base,
          bridge: createBridge(on, seen.run, "r", noSpend()),
        });
        expect(open.error ?? "").toBe("");
        expect(seen.calls).toEqual(expected);
        const shut = recorder();
        const refused = await kernel.run({
          ...base,
          code: language === "python" ? 'sh("ls")' : '(async () => sh("ls"))()',
          bridge: createBridge({ ...on, bridgeTools: false }, shut.run, "r", noSpend()),
        });
        expect(refused.ok).toBe(false);
        expect(refused.error).toMatch(/tool is off/);
        expect(shut.calls).toEqual([]);
      } finally {
        await kernel.stop();
      }
    });
  }
});
