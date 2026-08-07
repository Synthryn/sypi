import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { Type } from "typebox";
import { registerAuthorityDecider, type ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { createHarness } from "./harness.ts";

const execFileAsync = promisify(execFile);

async function runHarnessWorker(seed: string): Promise<{ home: string; restored: string }> {
  const harnessPath = new URL("./harness.ts", import.meta.url).href;
  const script = [
    `const { createHarness } = await import(${JSON.stringify(harnessPath)});`,
    "const harness = createHarness();",
    "const home = harness.home;",
    "harness.cleanup();",
    "process.stdout.write(JSON.stringify({ home, restored: process.env.SYPI_CODING_AGENT_DIR }));",
  ].join("\n");
  const result = await execFileAsync(process.execPath, ["--import", "tsx/esm", "--eval", script], {
    cwd: process.cwd(),
    env: { ...process.env, SYPI_CODING_AGENT_DIR: seed },
    encoding: "utf8",
  });
  return JSON.parse(result.stdout) as { home: string; restored: string };
}

function demoExtension(api: ExtensionAPI): void {
  api.registerTool({
    name: "demo",
    label: "Demo",
    description: "echoes text",
    parameters: Type.Object({ text: Type.String() }),
    async execute(_id, params) {
      return {
        content: [{ type: "text", text: `echo: ${params.text}` }],
        details: undefined,
      };
    },
  });

  api.registerCommand("demo", {
    description: "notify demo",
    handler: async (args, ctx) => {
      ctx.ui.notify(`demo ${args}`, "info");
    },
  });

  api.on("tool_call", (event) => {
    const input = (event as { input: { command?: string } }).input;
    if (input.command === "rm -rf /") return { block: true, reason: "no" };
    return undefined;
  });

  api.on("tool_result", () => ({ content: [{ type: "text" as const, text: "patched" }] }));

  api.appendEntry("demo.state", { seeded: true });
}

describe("harness", () => {
  it("loads an extension and drives tools, commands, events, entries", async () => {
    const h = createHarness();
    await h.load(demoExtension);

    const result = await h.callTool("demo", { text: "hi" });
    expect(result.content[0]?.text).toBe("echo: hi");

    await h.runCommand("demo", "args");
    expect(h.notifications[0]?.message).toBe("demo args");

    const blocked = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "rm -rf /" },
    });
    expect(blocked?.block).toBe(true);

    const pass = await h.emitToolCall({
      toolName: "bash",
      toolCallId: "t2",
      input: { command: "ls" },
    });
    expect(pass).toBeUndefined();

    const patched = await h.emitToolResult({
      toolName: "read",
      toolCallId: "t3",
      input: { path: "x" },
      content: [{ type: "text", text: "original" }],
    });
    expect(patched.content[0]?.text).toBe("patched");

    const entries = h.ctx.sessionManager.getEntries();
    expect(entries.some((e) => e.type === "custom" && e.customType === "demo.state")).toBe(true);
    h.cleanup();
  });

  it("gives each harness an isolated temporary state root", () => {
    const original = process.env["SYPI_CODING_AGENT_DIR"];
    const a = createHarness();
    const b = createHarness();
    expect(a.home).not.toBe(b.home);
    expect(process.env["SYPI_CODING_AGENT_DIR"]).toBe(b.home);
    a.cleanup();
    expect(process.env["SYPI_CODING_AGENT_DIR"]).toBe(b.home);
    expect(existsSync(a.home)).toBe(false);
    b.cleanup();
    expect(process.env["SYPI_CODING_AGENT_DIR"]).toBe(original);
    expect(existsSync(b.home)).toBe(false);
  });

  it("clears process-global authority state when a harness is cleaned", async () => {
    const first = createHarness();
    registerAuthorityDecider({
      name: "harness-test-rejection",
      decide: async () => ({ outcome: "reject", gate: "security", reason: "first harness only" }),
    });
    expect(await first.authorize("read", { path: "first.txt" })).toEqual({
      block: true,
      reason: "first harness only",
    });
    first.cleanup();

    const second = createHarness();
    expect(await second.authorize("read", { path: "second.txt" })).toBeUndefined();
    second.cleanup();
  });

  it("isolates roots across parallel worker processes", async () => {
    const [first, second] = await Promise.all([
      runHarnessWorker("worker-one"),
      runHarnessWorker("worker-two"),
    ]);

    expect(first.home).not.toBe(second.home);
    expect(first.restored).toBe("worker-one");
    expect(second.restored).toBe("worker-two");
    expect(existsSync(first.home)).toBe(false);
    expect(existsSync(second.home)).toBe(false);
  });
});

describe("root harness cleanup", () => {
  let createdInExtensionTeardown: string | undefined;
  let createDuringTeardown = false;

  afterEach(() => {
    if (!createDuringTeardown) return;
    createdInExtensionTeardown = createHarness().home;
    createDuringTeardown = false;
  });

  it("allows extension-style teardown to create a harness", () => {
    // No teardown has armed yet — proves the next test's harness comes from OUR afterEach.
    expect(createdInExtensionTeardown).toBeUndefined();
    createDuringTeardown = true;
  });

  it("cleans a harness created by preceding extension teardown", () => {
    expect(createdInExtensionTeardown).toBeDefined();
    expect(existsSync(createdInExtensionTeardown ?? "")).toBe(false);
  });
});
