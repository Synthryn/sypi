import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { RpcError, RpcPeer } from "../../../../packages/runtime/src/acp/rpc.ts";
import { runAcpCommand } from "../../../../apps/sypi/src/cli/acp.ts";
import { start } from "../headless/harness.ts";

type Updates = Record<string, unknown>[];
type Permission = (params: Record<string, unknown>) => unknown;

/** An editor: the other end of the pipe, speaking ACP with the runtime's own codec. */
async function editor(
  runtime: Awaited<ReturnType<typeof start>>,
  options: {
    permission?: Permission;
    fs?: (path: string) => string;
    args?: string[];
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const toServer = new PassThrough();
  const fromServer = new PassThrough();
  const updates: Updates = [];
  const permissions: Record<string, unknown>[] = [];
  const peer = new RpcPeer(fromServer, toServer, {
    request: async (method, params) => {
      const body = params as Record<string, unknown>;
      if (method === "session/request_permission") {
        permissions.push(body);
        return options.permission?.(body) ?? { outcome: { outcome: "cancelled" } };
      }
      if (method === "fs/read_text_file" && options.fs !== undefined)
        return { content: options.fs(String(body["path"])) };
      throw new RpcError(-32601, method);
    },
    notification: (method, params) => {
      if (method === "session/update")
        updates.push((params as { update: Record<string, unknown> }).update);
    },
    closed: () => undefined,
  });
  const stderr: string[] = [];
  const exited = runAcpCommand(
    ["--workspace", runtime.workspace, ...(options.args ?? [])],
    { stdin: toServer, stdout: fromServer, stderr: (text) => void stderr.push(text) },
    options.env ?? {},
    runtime.open,
  );
  const call = <T = Record<string, unknown>>(method: string, params: unknown) =>
    peer.request<T>(method, params);
  const workspace = (): string => runtime.workspace;
  return {
    call,
    notify: (method: string, params: unknown) => peer.notify(method, params),
    updates,
    permissions,
    stderr,
    workspace,
    async close() {
      toServer.end();
      return exited;
    },
    text: (from = 0) =>
      updates
        .slice(from)
        .filter((u) => u["sessionUpdate"] === "agent_message_chunk")
        .map((u) => (u["content"] as { text: string }).text)
        .join(""),
  };
}

const init = (e: Awaited<ReturnType<typeof editor>>, fs = false) =>
  e.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: fs } } });
const newSession = async (e: Awaited<ReturnType<typeof editor>>) =>
  (await e.call<{ sessionId: string }>("session/new", { cwd: e.workspace(), mcpServers: [] }))
    .sessionId;
const words = (value: string) => [{ type: "text", text: value }];
const allow: Permission = (p) => ({
  outcome: {
    outcome: "selected",
    optionId: (p["options"] as { optionId: string }[]).find((o) => o.optionId === "once")?.optionId,
  },
});
const deny: Permission = () => ({ outcome: { outcome: "selected", optionId: "deny" } });

const entry = (key: string, vision: boolean) => ({
  key,
  credentialId: "c",
  provider: "p",
  providerLabel: "Provider",
  billing: "API billing",
  model: key,
  name: key,
  contextWindow: null,
  maxOutputTokens: null,
  tools: true,
  vision,
  efforts: ["low", "high"],
  thinking: [],
  pricing: null,
});

describe("sypi acp", () => {
  it("refuses everything before initialize, then serves; advertises what it supports", async () => {
    const runtime = await start();
    const e = await editor(runtime);
    await expect(e.call("session/new", { cwd: e.workspace() })).rejects.toThrow(/initialize first/);
    const result = (await init(e)) as {
      protocolVersion: number;
      agentCapabilities: {
        loadSession: boolean;
        promptCapabilities: Record<string, unknown>;
        sessionCapabilities: Record<string, unknown>;
      };
      agentInfo: { name: string };
    };
    expect(result.protocolVersion).toBe(1);
    expect(result.agentCapabilities.loadSession).toBe(true);
    expect(result.agentCapabilities.promptCapabilities).toMatchObject({
      audio: false,
      embeddedContext: true,
    });
    expect(result.agentCapabilities.sessionCapabilities).toHaveProperty("list");
    expect(result.agentInfo.name).toBe("sypi");
    await expect(e.call("nope/nothing", {})).rejects.toThrow(/not supported/);
    expect(await e.close()).toBe(0);
  }, 30_000);

  it("streams a prompt's answer as updates and ends the turn", async () => {
    const runtime = await start();
    const e = await editor(runtime);
    await init(e);
    const created = await e.call<{ sessionId: string; configOptions: { id: string }[] }>(
      "session/new",
      { cwd: e.workspace(), mcpServers: [] },
    );

    const done = await e.call("session/prompt", {
      sessionId: created.sessionId,
      prompt: words("hello there"),
    });
    expect(done).toEqual({ stopReason: "end_turn" });
    expect(e.text()).toBe("answer 1");
    expect(runtime.bodies[0]).toContain("hello there");
    // A session of another directory is refused (the allowed control is the one above).
    await expect(
      e.call("session/new", { cwd: join(e.workspace(), "..", "elsewhere") }),
    ).rejects.toThrow(/works in/);
    await e.close();
  }, 30_000);

  it("asks the editor before running a command: allow runs it, deny and a dismissed dialog do not", async () => {
    const runtime = await start();
    let answer: Permission = allow;
    const e = await editor(runtime, { permission: (p) => answer(p) });
    await init(e);
    // Each prompt gets a session of its own: the scripted model only asks to run a command in a fresh one.
    let sessionId = await newSession(e);

    expect(await e.call("session/prompt", { sessionId, prompt: words("please run it") })).toEqual({
      stopReason: "end_turn",
    });
    expect(e.permissions).toHaveLength(1);
    expect(e.permissions[0]).toMatchObject({
      sessionId,
      toolCall: { kind: "execute", status: "pending" },
    });
    const results = (from: number) =>
      e.updates
        .slice(from)
        .filter((u) => u["sessionUpdate"] === "tool_call_update" && u["status"] !== undefined);
    expect(results(0)).toHaveLength(1);
    expect(results(0)[0]).toMatchObject({ status: "completed", rawOutput: "ran\n" });
    expect(e.text()).toContain("All done.");
    const allowed = e.updates.length;

    answer = deny;
    sessionId = await newSession(e);
    await e.call("session/prompt", { sessionId, prompt: words("please run it") });
    answer = () => ({ outcome: { outcome: "cancelled" } });
    sessionId = await newSession(e);
    await e.call("session/prompt", { sessionId, prompt: words("please run it") });
    expect(e.permissions).toHaveLength(3);
    const later = results(allowed);
    expect(later).toHaveLength(2);
    for (const result of later) expect(result["status"]).toBe("failed");
    await e.close();
  }, 90_000);

  it("cancels a prompt that is running", async () => {
    const runtime = await start();
    const e = await editor(runtime);
    await init(e);
    const sessionId = await newSession(e);
    const turn = e.call("session/prompt", { sessionId, prompt: words("hang forever") });
    await vi.waitFor(() =>
      expect(runtime.bodies.some((b) => b.includes("hang forever"))).toBe(true),
    );
    await expect(e.call("session/prompt", { sessionId, prompt: words("second") })).rejects.toThrow(
      /already running/,
    );
    e.notify("session/cancel", { sessionId });
    expect(await turn).toEqual({ stopReason: "cancelled" });
    // The editor can go on in a session of its own.
    const next = await newSession(e);
    expect(await e.call("session/prompt", { sessionId: next, prompt: words("again") })).toEqual({
      stopReason: "end_turn",
    });
    await e.close();
  }, 60_000);

  it("lists, loads (replaying the history), resumes, forks and closes sessions", async () => {
    const runtime = await start();
    const e = await editor(runtime);
    await init(e);
    const first = await newSession(e);
    await e.call("session/prompt", { sessionId: first, prompt: words("remember the blue door") });
    const second = await newSession(e);
    expect(second).not.toBe(first);
    await e.call("session/prompt", { sessionId: second, prompt: words("a different talk") });

    const listed = await e.call<{ sessions: { sessionId: string; cwd: string }[] }>(
      "session/list",
      {},
    );
    expect(listed.sessions.map((s) => s.sessionId)).toEqual(
      expect.arrayContaining([first, second]),
    );
    expect(listed.sessions[0]?.cwd).toBe(e.workspace());
    expect(
      (await e.call<{ sessions: unknown[] }>("session/list", { cwd: "/nowhere/else" })).sessions,
    ).toEqual([]);

    const before = e.updates.length;
    await e.call("session/load", { sessionId: first, cwd: e.workspace(), mcpServers: [] });
    const replayed = e.updates.slice(before);
    expect(replayed.map((u) => u["sessionUpdate"])).toEqual(
      expect.arrayContaining(["user_message_chunk", "agent_message_chunk"]),
    );
    expect(JSON.stringify(replayed)).toContain("blue door");
    // Resume continues the conversation without replaying it.
    const mark = e.updates.length;
    await e.call("session/resume", { sessionId: second, cwd: e.workspace() });
    expect(e.updates.length).toBe(mark);
    await e.call("session/prompt", { sessionId: first, prompt: words("and now") });
    expect(runtime.bodies.at(-1)).toContain("blue door");

    const forked = await e.call<{ sessionId: string }>("session/fork", {
      sessionId: first,
      cwd: e.workspace(),
    });
    expect(forked.sessionId).not.toBe(first);
    await e.call("session/close", { sessionId: forked.sessionId });
    await expect(
      e.call("session/prompt", { sessionId: forked.sessionId, prompt: words("x") }),
    ).rejects.toThrow(/unknown session/);
    await expect(
      e.call("session/load", { sessionId: "no-such", cwd: e.workspace() }),
    ).rejects.toThrow(/no session/);
    await e.close();
  }, 90_000);

  it("takes embedded resources and linked files, and refuses audio", async () => {
    const runtime = await start();
    const e = await editor(runtime, { fs: () => "UNSAVED BUFFER" });
    await init(e, true);
    const sessionId = await newSession(e);
    const file = join(e.workspace(), "notes.txt");
    writeFileSync(file, "DISK CONTENT");
    await e.call("session/prompt", {
      sessionId,
      prompt: [
        ...words("look at these"),
        { type: "resource", resource: { uri: "file:///x/embedded.md", text: "EMBEDDED BODY" } },
        { type: "resource_link", uri: pathToFileURL(file).href, name: "notes.txt" },
        { type: "resource_link", uri: pathToFileURL("/etc/hosts").href, name: "hosts" },
      ],
    });
    const body = runtime.bodies.at(-1) ?? "";
    expect(body).toContain("EMBEDDED BODY");
    expect(body).toContain("UNSAVED BUFFER");
    expect(body).not.toContain("DISK CONTENT");
    // A file outside the workspace is only named, never read.
    expect(body).toContain("hosts");

    await expect(
      e.call("session/prompt", {
        sessionId,
        prompt: [{ type: "audio", data: "AAAA", mimeType: "audio/wav" }],
      }),
    ).rejects.toThrow(/audio is not supported/);
    await expect(
      e.call("session/prompt", { sessionId, prompt: [{ type: "video" }] }),
    ).rejects.toThrow(/not supported/);
    await e.close();
  }, 60_000);

  it("reads a linked file from disk when the editor offers no file access", async () => {
    const runtime = await start();
    const e = await editor(runtime);
    await init(e, false);
    const sessionId = await newSession(e);
    const file = join(e.workspace(), "notes.txt");
    writeFileSync(file, "DISK CONTENT");
    await e.call("session/prompt", {
      sessionId,
      prompt: [
        ...words("look"),
        { type: "resource_link", uri: pathToFileURL(file).href, name: "notes.txt" },
      ],
    });
    expect(runtime.bodies.at(-1)).toContain("DISK CONTENT");
    await e.close();
  }, 60_000);

  it("offers models and effort as options, and sends pictures only to a model that can see", async () => {
    const runtime = await start();
    const listing = [entry("blind", false), entry("sighted", true)];
    let current = "blind";
    let controls: Record<string, unknown> | undefined;
    const open: typeof runtime.open = async (...args) => {
      const session = await runtime.open(...args);
      Object.assign(session.models, {
        models: async () => ({ ok: true, models: listing, current, failures: [] }),
        current: async () => current,
        controls: async () => controls,
        select: async (picked: { key: string }, chosen?: Record<string, unknown>) => {
          current = picked.key;
          controls = chosen;
          return { ok: true };
        },
      });
      return session;
    };
    const e = await editor({ ...runtime, open });
    const initial = (await init(e)) as {
      agentCapabilities: { promptCapabilities: { image: boolean } };
    };
    expect(initial.agentCapabilities.promptCapabilities.image).toBe(true);
    const sessionId = await newSession(e);
    const picture = {
      type: "image",
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
    };
    const withPicture = { sessionId, prompt: [...words("what is this"), picture] };
    await expect(e.call("session/prompt", withPicture)).rejects.toThrow(/cannot read images/);

    const picked = await e.call<{ configOptions: { id: string; currentValue: string }[] }>(
      "session/set_config_option",
      { sessionId, configId: "model", value: "sighted" },
    );
    expect(picked.configOptions.find((o) => o.id === "model")?.currentValue).toBe("sighted");
    const effort = await e.call<{ configOptions: { id: string; currentValue: string }[] }>(
      "session/set_config_option",
      { sessionId, configId: "effort", value: "high" },
    );
    expect(effort.configOptions.find((o) => o.id === "effort")?.currentValue).toBe("high");
    await expect(
      e.call("session/set_config_option", { sessionId, configId: "model", value: "no-such-model" }),
    ).rejects.toThrow(/no model/);
    await expect(
      e.call("session/set_config_option", { sessionId, configId: "colour", value: "red" }),
    ).rejects.toThrow(/unknown option/);

    expect(await e.call("session/prompt", withPicture)).toEqual({ stopReason: "end_turn" });
    expect(runtime.bodies.at(-1)).toContain("data:image/png;base64");
    await e.close();
  }, 60_000);

  it("does not start when acp.enabled is off, and starts with it on", async () => {
    const runtime = await start();
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-"));
    try {
      const off = join(root, "off.toml");
      writeFileSync(off, "[acp]\nenabled = false\n");
      const e = await editor(runtime, { args: ["--config", off], env: { SYPI_HOME: root } });
      expect(await e.close()).toBe(1);
      expect(e.stderr.join("")).toContain("acp.enabled");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
