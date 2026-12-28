import { describe, expect, it, vi } from "vitest";
import {
  acpMcp,
  CONNECT_WAIT_MS,
  mcpCapabilities,
  type McpPassthrough,
} from "../../../../apps/sypi/src/acp/mcp.ts";
import type { RuntimeSession } from "../../../../apps/sypi/src/runtime/connect-shared.ts";

const http = { type: "http", name: "docs", url: "https://docs.example/mcp", headers: [] };
const stdio = { name: "fs", command: "/bin/server", args: ["--root", "/tmp x"], env: [] };

function harness(mode: McpPassthrough, answer = "once") {
  const events: string[] = [];
  const asked: Record<string, unknown>[] = [];
  const sent: { servers: unknown[]; stdioApproved: readonly string[] }[] = [];
  const session = {
    mcp: {
      attachAcpServers: async (_id: string, servers: unknown[], stdioApproved: string[]) => {
        events.push("attach");
        sent.push({ servers, stdioApproved });
        return { connected: [], failed: [] };
      },
      detachAcpServers: async (id: string) => void events.push(`detach ${id}`),
    },
  } as unknown as RuntimeSession;
  const peer = {
    request: async (_method: string, params: unknown) => {
      events.push("ask");
      asked.push(params as Record<string, unknown>);
      return { outcome: { outcome: "selected", optionId: answer } };
    },
  };
  const notices: string[] = [];
  const update = (_id: string, body: Record<string, unknown>) => notices.push(JSON.stringify(body));
  return { mcp: acpMcp(session, mode, peer, update), events, asked, sent, notices };
}

describe("sypi --acp: editor MCP servers", () => {
  it("sends the attach queued for a request only once its reply has gone out", async () => {
    const h = harness("remote");
    const params = { mcpServers: [http] };
    h.mcp.attachAfterReply("s1", params);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.events).toEqual([]);
    h.mcp.replied(params);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.events).toEqual(["attach"]);
  });

  it("a launch question nobody answers holds a prompt only for the limit", async () => {
    vi.useFakeTimers();
    try {
      const peer = { request: () => new Promise<never>(() => undefined) };
      const source = { mcp: { attachAcpServers: async () => ({ connected: [], failed: [] }) } };
      const mcp = acpMcp(source as unknown as RuntimeSession, "all", peer, vi.fn());
      const params = { mcpServers: [stdio] };
      mcp.attachAfterReply("s1", params);
      mcp.replied(params);
      let waited = false;
      void mcp.connected("s1", new AbortController().signal).then(() => (waited = true));
      await vi.advanceTimersByTimeAsync(CONNECT_WAIT_MS - 1);
      expect(waited).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(waited).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("advertises a transport only when the setting lets a session use it", () => {
    expect(mcpCapabilities("off")).toEqual({ http: false, sse: false });
    expect(mcpCapabilities("remote")).toEqual({ http: true, sse: true });
    expect(mcpCapabilities("all")).toEqual({ http: true, sse: true });
  });

  it("ignores every server while off", async () => {
    const h = harness("off");
    await h.mcp.attach("s1", { mcpServers: [http, stdio] });
    expect(h.events).toEqual([]);
  });

  it("connects remote servers and refuses stdio under remote, naming the server", async () => {
    const h = harness("remote");
    await h.mcp.attach("s1", { mcpServers: [http, stdio] });
    expect(h.asked).toEqual([]);
    expect(h.sent[0]).toEqual({ servers: [http], stdioApproved: [] });
    expect(h.notices.join()).toContain('MCP server \\"fs\\" was not started');
  });

  it("names the environment variables a stdio server gets, never their values", async () => {
    const h = harness("all");
    const env = [{ name: "API_TOKEN", value: "s3cret" }];
    await h.mcp.attach("s1", { mcpServers: [{ ...stdio, env }] });
    expect(JSON.stringify(h.asked[0])).toContain("With environment variables: API_TOKEN");
    expect(JSON.stringify(h.asked[0])).not.toContain("s3cret");
  });

  it("shows the exact command and arguments before it spawns, once per session", async () => {
    const h = harness("all");
    await h.mcp.attach("s1", { mcpServers: [stdio] });
    expect(h.events).toEqual(["ask", "attach"]);
    expect(JSON.stringify(h.asked[0])).toContain('\\"/bin/server\\" \\"--root\\" \\"/tmp x\\"');
    expect(h.sent[0]?.stdioApproved).toEqual(["fs"]);
    await h.mcp.attach("s1", { mcpServers: [stdio] });
    expect(h.asked).toHaveLength(1); // the same launch in the same session is not asked again
    await h.mcp.attach("s2", { mcpServers: [stdio] });
    expect(h.asked).toHaveLength(2);
  });

  it("does not spawn what the person refused", async () => {
    const h = harness("all", "deny");
    await h.mcp.attach("s1", { mcpServers: [http, stdio] });
    expect(h.sent[0]).toEqual({ servers: [http], stdioApproved: [] });
    expect(h.notices.join()).toContain("you refused its command");
  });

  it("drops a session's servers when it closes", async () => {
    const h = harness("remote");
    await h.mcp.attach("s1", { mcpServers: [http] });
    await h.mcp.detach("s1");
    expect(h.events).toEqual(["attach", "detach s1"]);
  });
});
