import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { Type } from "typebox";
import { registerAuthorityDecider, type ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { createHarness } from "./harness.ts";

function demoExtension(pi: ExtensionAPI): void {
  pi.registerTool({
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

  pi.registerCommand("demo", {
    description: "notify demo",
    handler: async (args, ctx) => {
      ctx.ui.notify(`demo ${args}`, "info");
    },
  });

  pi.on("tool_call", (event) => {
    const input = (event as { input: { command?: string } }).input;
    if (input.command === "rm -rf /") return { block: true, reason: "no" };
    return undefined;
  });

  pi.on("tool_result", () => ({ content: [{ type: "text" as const, text: "patched" }] }));

  pi.appendEntry("demo.state", { seeded: true });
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
    createDuringTeardown = true;
    expect(createDuringTeardown).toBe(true);
  });

  it("cleans a harness created by preceding extension teardown", () => {
    expect(createdInExtensionTeardown).toBeDefined();
    expect(existsSync(createdInExtensionTeardown ?? "")).toBe(false);
  });
});
