import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, test } from "vitest";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const cliPath = join(repoRoot, "src", "cli.ts");

/** Join the text content of a tool result (SDK result typing resolves content as unknown for this call shape). */
function toolResultText(result: unknown): string {
  const parsed = CallToolResultSchema.parse(result);
  return parsed.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}

const clients: Client[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    await client.close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Spawn `sypi mcp-serve` for a temp cwd and handshake over an SDK stdio client.
 *
 * The permission policy must be hermetic: a real `~/.sypi` personal ruleset
 * blanket-allows, which would silently turn the "deny" assertion into an
 * execution. A temp agent dir carries no rules, so an unapproved mutating
 * call resolves to the no-prompt denial this suite asserts.
 */
async function startMcpClient(cwd: string): Promise<Client> {
  const agentDir = mkdtempSync(join(tmpdir(), "sypi-mcp-agent-"));
  tempDirs.push(agentDir);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", cliPath, "mcp-serve", "--cwd", cwd],
    cwd: repoRoot,
    env: {
      ...process.env,
      HOME: agentDir,
      SYPI_CODING_AGENT_DIR: agentDir,
    },
  });
  const client = new Client({ name: "mcp-test", version: "1.0.0" });
  clients.push(client);
  await client.connect(transport);
  return client;
}

describe("mcp-serve over an in-process stdio pair", () => {
  test("announces sypi and lists the exposed tools with JSON Schema input schemas", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-mcp-list-"));
    tempDirs.push(cwd);
    const client = await startMcpClient(cwd);

    const version = client.getServerVersion();
    expect(version?.name).toBe("sypi-mcp");
    expect(version?.version).toMatch(/^\d+\.\d+\.\d+/u);

    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name).toSorted();
    expect(names).toEqual(["bash", "edit", "find", "grep", "ls", "read", "write"]);

    const read = tools.find((tool) => tool.name === "read");
    expect(read?.inputSchema.type).toBe("object");
    expect(read?.inputSchema.required).toEqual(["path"]);
    expect(read?.inputSchema.properties).toHaveProperty("path");

    const edit = tools.find((tool) => tool.name === "edit");
    expect(edit?.inputSchema.type).toBe("object");
    expect(edit?.inputSchema.anyOf).toHaveLength(2);
  });

  test("read tool round-trips file content", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-mcp-read-"));
    tempDirs.push(cwd);
    writeFileSync(join(cwd, "sample.txt"), "line one\nline two\n", "utf-8");
    const client = await startMcpClient(cwd);

    const result = await client.callTool({
      name: "read",
      arguments: { path: "sample.txt" },
    });
    expect(result.isError).toBeUndefined();
    const text = toolResultText(result);
    expect(text).toContain("line one");
    expect(text).toContain("line two");
  });

  test("tool failure returns an error result, not a process crash", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-mcp-fail-"));
    tempDirs.push(cwd);
    const client = await startMcpClient(cwd);

    const missing = await client.callTool({
      name: "read",
      arguments: { path: "does-not-exist.txt" },
    });
    expect(missing.isError).toBe(true);
    expect(toolResultText(missing)).not.toBe("");

    // The server must survive the failure and still answer the next call.
    writeFileSync(join(cwd, "after.txt"), "still alive", "utf-8");
    const after = await client.callTool({
      name: "read",
      arguments: { path: "after.txt" },
    });
    expect(after.isError).toBeUndefined();
    expect(toolResultText(after)).toContain("still alive");
  });

  test("schema-mismatched arguments are rejected before execution", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-mcp-args-"));
    tempDirs.push(cwd);
    writeFileSync(join(cwd, "sample.txt"), "line one\n", "utf-8");
    const client = await startMcpClient(cwd);

    const result = await client.callTool({
      name: "read",
      arguments: { path: ["sample.txt"] },
    });
    expect(result.isError).toBe(true);
    const text = toolResultText(result);
    expect(text).toContain('tool "read"');
    expect(text).toContain("path");

    // The server survives and the next valid call still works.
    const after = await client.callTool({
      name: "read",
      arguments: { path: "sample.txt" },
    });
    expect(after.isError).toBeUndefined();
    expect(toolResultText(after)).toContain("line one");
  });

  test("unapproved mutating calls are denied by permission policy, not executed", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-mcp-perm-"));
    tempDirs.push(cwd);
    const client = await startMcpClient(cwd);

    // Default approval posture is "suggest"; a headless MCP server cannot
    // prompt, so bash fails closed with a remedy instead of executing.
    const result = await client.callTool({
      name: "bash",
      arguments: { command: "echo mcp-permission-check" },
    });
    expect(result.isError).toBe(true);
    const text = toolResultText(result);
    expect(text).toContain("sypi permission");
  });
});
