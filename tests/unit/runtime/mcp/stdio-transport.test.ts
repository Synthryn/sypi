import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { startOwnedSession } from "../../../../packages/runtime/src/commands/process-runner.ts";
import { CurrentMcpCatalogue } from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";
import { openMcpStdioTransport } from "../../../../packages/runtime/src/mcp/stdio-transport.ts";

const node = realpathSync(process.execPath);
const cwd = realpathSync(tmpdir());
const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));

it("owned stdio negotiates and calls a real MCP peer before draining cleanup", async () => {
  const transport = openMcpStdioTransport({
    launch: async (onStdout, signal) =>
      startOwnedSession({
        executable: node,
        argv: [fixture, "2025-11-25"],
        cwd,
        env: {},
        signal,
        deadlineMs: 120_000,
        maxStdoutBytes: 8192,
        maxStderrBytes: 4096,
        maxPendingStdinBytes: 8192,
        onStdout,
      }),
  });
  const catalogue = new CurrentMcpCatalogue("tools");
  try {
    const entries = await catalogue.enable({
      source: "controlled-peer",
      context: "profile-a",
      account: "fixture",
      version: "2025-11-25",
      generation: 1,
      enabled: true,
      signal: new AbortController().signal,
      isCurrentAuthority: () => true,
      createTransport: async () => {
        await transport.ready;
        return transport;
      },
      timeoutMs: 30_000,
    });
    expect(entries.map((entry) => entry.provenance.name)).toEqual(["echo"]);
    const entry = entries[0];
    if (!entry) throw new Error("controlled peer did not list echo");
    const response = await catalogue.invokeTool({
      entry,
      arguments: {},
      authorizeInvocation: () => true,
    });
    expect(response).toEqual({
      status: "completed",
      value: {
        content: [{ type: "text", text: "2025-11-25" }],
        structuredContent: { revision: "2025-11-25" },
      },
    });
  } finally {
    catalogue.disable();
    transport.close();
    const result = await transport.completed;
    expect(result.cleanup).toMatchObject({
      status: "complete",
      groupEmpty: true,
      stdioClosed: true,
      detachedDescendants: "not_certified",
    });
  }
}, 5000);

it("owned stdio retains a complete final frame after peer exit", async () => {
  const frame = {
    jsonrpc: "2.0",
    id: "final",
    result: { content: [{ type: "text", text: "finished" }] },
  };
  const transport = openMcpStdioTransport({
    launch: async (onStdout, signal) =>
      startOwnedSession({
        executable: node,
        argv: ["-e", `process.stdout.write(${JSON.stringify(JSON.stringify(frame) + "\n")})`],
        cwd,
        env: {},
        signal,
        deadlineMs: 120_000,
        maxStdoutBytes: 8192,
        maxStderrBytes: 4096,
        maxPendingStdinBytes: 8192,
        onStdout,
      }),
  });
  try {
    const completed = await transport.completed;
    expect(completed.cleanup.status).toBe("complete");
    expect(parseRpcEnvelope(await transport.receive())).toMatchObject({
      kind: "response",
      id: "final",
      result: frame.result,
    });
    await expect(transport.receive()).rejects.toThrow("exited");
  } finally {
    transport.close();
    await transport.completed;
  }
}, 5000);

it("owned stdio refuses nonprotocol output and completes owned cleanup", async () => {
  const transport = openMcpStdioTransport({
    launch: async (onStdout, signal) =>
      startOwnedSession({
        executable: node,
        argv: ["-e", "process.stdout.write('not protocol\\n');process.stdin.resume()"],
        cwd,
        env: {},
        signal,
        deadlineMs: 120_000,
        maxStdoutBytes: 8192,
        maxStderrBytes: 4096,
        maxPendingStdinBytes: 8192,
        onStdout,
      }),
  });
  try {
    await expect(transport.receive()).rejects.toThrow("invalid or excessive");
    const completed = await transport.completed;
    expect(completed.cleanup).toMatchObject({
      status: "complete",
      groupEmpty: true,
      stdioClosed: true,
    });
  } finally {
    transport.close();
    await transport.completed;
  }
}, 5000);
