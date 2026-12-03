import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { McpCredentials } from "../../../../packages/runtime/src/mcp/credentials.ts";
import {
  filterMcpTools,
  parseMcpServerSetting,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import { createStatelessHttpTransport } from "../../../../packages/runtime/src/mcp/streamable-http-transport.ts";

const remote = (extra: Record<string, unknown>, transport: Record<string, unknown> = {}) => ({
  id: "docs",
  name: "Docs",
  enabled: true,
  transport: { kind: "remote", url: "https://mcp.example.test/mcp", ...transport },
  ...extra,
});

it("accepts per-server headers, a timeout and a tool filter", () => {
  const parsed = parseMcpServerSetting(
    remote(
      { timeoutSeconds: 45, tools: { include: ["a", "b"], exclude: ["b"] } },
      { headers: ["X-Api-Key", "x-team"] },
    ),
  );
  expect(parsed.timeoutSeconds).toBe(45);
  expect(parsed.tools).toEqual({ include: ["a", "b"], exclude: ["b"] });
  expect(parsed.transport.kind === "remote" && parsed.transport.headers).toEqual([
    "X-Api-Key",
    "x-team",
  ]);
});

it("refuses headers the transport owns, duplicates, and out-of-range limits", () => {
  for (const headers of [["Authorization"], ["Host"], ["Mcp-Session-Id"], ["a b"], ["X-A", "x-a"]])
    expect(() => parseMcpServerSetting(remote({}, { headers }))).toThrow(/header/u);
  expect(() => parseMcpServerSetting(remote({ timeoutSeconds: 0 }))).toThrow("invalid MCP timeout");
  expect(() => parseMcpServerSetting(remote({ timeoutSeconds: 601 }))).toThrow(
    "invalid MCP timeout",
  );
  expect(() => parseMcpServerSetting(remote({ tools: { include: ["a", "a"] } }))).toThrow(
    "duplicate MCP tool filter name",
  );
  // Control: a plain custom header and the limit itself are fine.
  expect(() =>
    parseMcpServerSetting(remote({ timeoutSeconds: 600 }, { headers: ["X-Team"] })),
  ).not.toThrow();
});

it("keeps an include list, then drops what exclude names", () => {
  const names = ["read", "write", "delete"];
  expect(filterMcpTools(names, undefined)).toEqual(names);
  expect(filterMcpTools(names, { exclude: ["delete"] })).toEqual(["read", "write"]);
  expect(filterMcpTools(names, { include: ["read", "delete"], exclude: ["delete"] })).toEqual([
    "read",
  ]);
});

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function vault() {
  root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-headers-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  return new McpCredentials(join(root, "state"), workspace);
}

it("stores header values in the vault, bound to the endpoint's origin", () => {
  const credentials = vault();
  const server = parseMcpServerSetting(remote({}, { headers: ["X-Api-Key"] }));
  expect(credentials.read("p", server)).toBeUndefined();
  credentials.setHeader("p", server, "X-Api-Key", "first-secret");
  const first = credentials.read("p", server);
  expect(first?.authentication.headers).toEqual({ "X-Api-Key": "first-secret" });
  expect(credentials.hasToken("p", server)).toBe(false);
  expect(credentials.hasHeader("p", server, "X-Api-Key")).toBe(true);
  credentials.setHeader("p", server, "X-Api-Key", "second-secret");
  expect(credentials.read("p", server)?.revision).not.toBe(first?.revision);
  // The bearer token rides along with the configured headers.
  credentials.set("p", server, "tok");
  expect(credentials.read("p", server)?.authentication.headers).toEqual({
    authorization: "Bearer tok",
    "X-Api-Key": "second-secret",
  });
  // Pointing the server at another origin leaves the values behind.
  const moved = parseMcpServerSetting(
    remote({}, { headers: ["X-Api-Key"], url: "https://elsewhere.example.test/mcp" }),
  );
  expect(credentials.hasHeader("p", moved, "X-Api-Key")).toBe(false);
  credentials.clearHeaders("p", server);
  expect(credentials.hasHeader("p", server, "X-Api-Key")).toBe(false);
  expect(() => credentials.setHeader("p", server, "X-Other", "v")).toThrow(
    "MCP header values require a declared header of a remote server",
  );
});

it("sends the configured headers and refuses a reply that echoes a secret", async () => {
  const seen: Headers[] = [];
  const send = async (reply: string) => {
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      seen.push(new Headers(init?.headers));
      return new Response(reply, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const transport = createStatelessHttpTransport({
      protocolVersion: "2025-11-25",
      endpoint: "https://mcp.example.test/mcp",
      authentication: {
        origin: "https://mcp.example.test",
        headers: { "X-Api-Key": "very-secret-value" },
      },
      fetch,
      signal: new AbortController().signal,
      isCurrentAuthority: () => true,
      limits: {
        maxResponseBytes: 100_000,
        maxSseEventBytes: 100_000,
        maxSseLineBytes: 50_000,
        maxQueuedFrames: 4,
        maxQueuedBytes: 100_000,
        maxReceivedFrames: 16,
        maxReceivedBytes: 100_000,
        maxActiveRequests: 2,
        maxLifetimeMs: 10_000,
      },
    });
    await transport.send(encodeRpcRequest("ping", "1"));
    try {
      return await transport.receive();
    } finally {
      transport.close();
    }
  };
  await send(JSON.stringify({ jsonrpc: "2.0", id: "1", result: {} }));
  expect(seen[0]?.get("x-api-key")).toBe("very-secret-value");
  await expect(
    send(JSON.stringify({ jsonrpc: "2.0", id: "1", result: { note: "very-secret-value" } })),
  ).rejects.toThrow("MCP response contains a configured credential");
});
