import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@synthryn/sypi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@synthryn/sypi-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { installLoopGuard } from "../src/core/loop-guard.ts";
import { ToolAuthority, type AuthorityRequest } from "../src/core/tool-authority.ts";
import { createHarness, getMessageText } from "./suite/harness.ts";

const temporaryDirectories: string[] = [];

function createAgentDir(profile: Record<string, unknown>): string {
  const agentDir = mkdtempSync(join(tmpdir(), "sypi-loopguard-"));
  temporaryDirectories.push(agentDir);
  mkdirSync(join(agentDir, "profiles"));
  writeFileSync(join(agentDir, "profiles", "personal.json"), JSON.stringify(profile));
  return agentDir;
}

function request(tool: string, args: Record<string, unknown>, cwd: string): AuthorityRequest {
  return { tool, toolCallId: "call", args, cwd, notify: () => {} };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("core loop guard", () => {
  it("blocks the configured repeat and resets with its session authority", async () => {
    const agentDir = createAgentDir({ loopguard: { window: 4, repeatLimit: 3 } });
    const authority = new ToolAuthority();
    installLoopGuard(authority, {
      agentDir,
      getSessionEntries: () => [],
      isUsingOAuth: () => false,
    });
    const call = request("bash", { command: "pwd" }, agentDir);

    expect(await authority.authorize(call)).toEqual({ authorized: true });
    expect(await authority.authorize(call)).toEqual({ authorized: true });
    expect(await authority.authorize(call)).toMatchObject({
      authorized: false,
      reason: expect.stringContaining("repeats"),
    });

    authority.resetSession();
    expect(await authority.authorize(call)).toEqual({ authorized: true });
  });

  it("halts all tools once the active profile budget is reached", async () => {
    const agentDir = createAgentDir({ loopguard: { budgetUsd: 0.25 } });
    const authority = new ToolAuthority();
    const entries = [
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "test",
          model: "model",
          usage: { cost: { total: 0.25 } },
        },
      },
    ];
    installLoopGuard(authority, {
      agentDir,
      getSessionEntries: () => entries,
      isUsingOAuth: () => false,
    });

    expect(
      await authority.authorize(request("read", { path: "README.md" }, agentDir)),
    ).toMatchObject({
      authorized: false,
      reason: expect.stringContaining("$0.25"),
    });
  });

  it("runs before public policy and cannot be replaced by it", async () => {
    const agentDir = createAgentDir({ loopguard: { window: 4, repeatLimit: 3 } });
    const authority = new ToolAuthority();
    let publicCalls = 0;
    authority.registerDecider({
      name: "permissions",
      decide: async () => {
        publicCalls += 1;
        return { outcome: "allow" };
      },
    });
    installLoopGuard(authority, {
      agentDir,
      getSessionEntries: () => [],
      isUsingOAuth: () => false,
    });
    authority.registerDecider({ name: "loopguard", decide: async () => ({ outcome: "allow" }) });
    const call = request("bash", { command: "pwd" }, agentDir);

    expect(await authority.authorize(call)).toEqual({ authorized: true });
    expect(await authority.authorize(call)).toEqual({ authorized: true });
    expect(await authority.authorize(call)).toMatchObject({ authorized: false });
    expect(publicCalls).toBe(2);
  });

  it("preserves the third-call boundary in a zero-extension session", async () => {
    const runs: string[] = [];
    const tool: AgentTool = {
      name: "repeat",
      label: "Repeat",
      description: "Record a repeated call",
      parameters: Type.Object({ value: Type.String() }),
      execute: async (_toolCallId, params) => {
        const value =
          typeof params === "object" && params !== null && "value" in params
            ? String(params.value)
            : "";
        runs.push(value);
        return { content: [{ type: "text", text: value }], details: undefined };
      },
    };
    const harness = await createHarness({ tools: [tool] });

    try {
      harness.setResponses([
        fauxAssistantMessage(fauxToolCall("repeat", { value: "same" }), { stopReason: "toolUse" }),
        fauxAssistantMessage(fauxToolCall("repeat", { value: "same" }), { stopReason: "toolUse" }),
        fauxAssistantMessage(fauxToolCall("repeat", { value: "same" }), { stopReason: "toolUse" }),
        fauxAssistantMessage("done"),
      ]);

      await harness.session.prompt("repeat it");

      expect(runs).toEqual(["same", "same"]);
      const results = harness.session.messages.filter((message) => message.role === "toolResult");
      expect(results).toHaveLength(3);
      expect(getMessageText(results[2])).toContain("repeats");
    } finally {
      harness.cleanup();
    }
  });
});
