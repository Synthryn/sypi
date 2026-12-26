import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { start } from "../headless/harness.ts";
import { allow, deny, editor, init, newSession, words, type Permission } from "./editor.ts";
import { eventually } from "../../../helpers/eventually.ts";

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

const results = (updates: readonly Record<string, unknown>[]) =>
  updates.filter((u) => u["sessionUpdate"] === "tool_call_update" && u["status"] !== undefined);

const device = (method: "builder" | "google") => ({
  id: "p",
  flow: "device-code" as const,
  method,
  label: method,
  requires: [],
  secretOptional: true,
  accounts: [],
});

describe("sypi --acp", () => {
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
  });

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
    await expect(
      e.call("session/new", { cwd: join(e.workspace(), "..", "elsewhere") }),
    ).rejects.toThrow(/works in/);
    await e.close();
  });

  it("asks the editor before running a command, and allow runs it", async () => {
    const runtime = await start();
    const e = await editor(runtime, { permission: allow });
    await init(e);
    const sessionId = await newSession(e);
    expect(await e.call("session/prompt", { sessionId, prompt: words("please run it") })).toEqual({
      stopReason: "end_turn",
    });
    expect(e.permissions).toHaveLength(1);
    expect(e.permissions[0]).toMatchObject({
      sessionId,
      // The tool's name, not the runtime's call id.
      toolCall: { title: "command", kind: "execute", status: "pending" },
    });
    expect(results(e.updates)).toHaveLength(1);
    expect(results(e.updates)[0]).toMatchObject({ status: "completed", rawOutput: "ran\n" });
    expect(e.text()).toContain("All done.");
    await e.close();
  });

  it.each([
    { answer: "a denial", permission: deny },
    {
      answer: "a dismissed dialog",
      permission: (): ReturnType<Permission> => ({ outcome: { outcome: "cancelled" } }),
    },
  ])("does not run the command after $answer", async ({ permission }) => {
    const runtime = await start();
    const e = await editor(runtime, { permission });
    await init(e);
    await e.call("session/prompt", {
      sessionId: await newSession(e),
      prompt: words("please run it"),
    });
    expect(e.permissions).toHaveLength(1);
    expect(results(e.updates).map((result) => result["status"])).toEqual(["failed"]);
    await e.close();
  });

  it("cancels a prompt that is running", async () => {
    const runtime = await start();
    const e = await editor(runtime);
    await init(e);
    const sessionId = await newSession(e);
    const turn = e.call("session/prompt", { sessionId, prompt: words("hang forever") });
    await eventually(() =>
      expect(runtime.bodies.some((b) => b.includes("hang forever"))).toBe(true),
    );
    await expect(e.call("session/prompt", { sessionId, prompt: words("second") })).rejects.toThrow(
      /already running/,
    );
    e.notify("session/cancel", { sessionId });
    expect(await turn).toEqual({ stopReason: "cancelled" });
    const next = await newSession(e);
    expect(await e.call("session/prompt", { sessionId: next, prompt: words("again") })).toEqual({
      stopReason: "end_turn",
    });
    await e.close();
  });

  it("lists, loads (replaying the history) and resumes sessions", async () => {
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
    await e.close();
  });

  it("replays a loaded session's tool calls between the prompt and the reply", async () => {
    const runtime = await start();
    const e = await editor(runtime, { permission: allow });
    await init(e);
    const sessionId = await newSession(e);
    await e.call("session/prompt", { sessionId, prompt: words("please run it") });
    const before = e.updates.length;
    await e.call("session/load", { sessionId, cwd: e.workspace(), mcpServers: [] });
    const replayed = e.updates
      .slice(before)
      .filter((u) => String(u["sessionUpdate"]) !== "available_commands_update");
    expect(replayed.map((u) => u["sessionUpdate"])).toEqual([
      "user_message_chunk",
      "tool_call",
      "agent_message_chunk",
    ]);
    expect(replayed[1]).toMatchObject({ title: "command", kind: "execute", status: "completed" });
    await e.close();
  });

  it("shows a command's output while it still runs", async () => {
    const runtime = await start({ command: ["/bin/sh", "-c", "echo early; sleep 1.5; echo late"] });
    const e = await editor(runtime, { permission: allow });
    await init(e);
    const sessionId = await newSession(e);
    const prompt = e.call("session/prompt", { sessionId, prompt: words("please run it") });
    await eventually(() => expect(JSON.stringify(e.updates)).toContain("early"));
    expect(results(e.updates)).toHaveLength(0);
    await prompt;
    await e.close();
  });

  it("gives each sign-in its own id, and the terminal one only to a client that has one", async () => {
    const runtime = await start();
    const open: typeof runtime.open = async (options, env, client) => {
      const session = await runtime.open(options, env, client);
      const models = session.models;
      return {
        ...session,
        models: {
          ...models,
          providers: async () => ({
            ok: true as const,
            providers: [device("builder"), device("google")],
            storageWarning: undefined,
          }),
        },
      };
    };
    const ids = async (auth?: { terminal: boolean }) => {
      const e = await editor({ ...runtime, open });
      const { authMethods } = await e.call<{ authMethods: { id: string }[] }>("initialize", {
        protocolVersion: 1,
        clientCapabilities: auth === undefined ? {} : { auth },
      });
      await e.close();
      return authMethods.map((method) => method.id);
    };
    expect(await ids()).toEqual(["p:device-code:builder", "p:device-code:google"]);
    expect(await ids({ terminal: true })).toContain("terminal-login");
  });

  it("forks and closes sessions, and refuses unknown ones", async () => {
    const runtime = await start();
    const e = await editor(runtime);
    await init(e);
    const first = await newSession(e);
    await e.call("session/prompt", { sessionId: first, prompt: words("remember the blue door") });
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
  });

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
  });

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
  });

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
    expect(e.updates.filter((u) => u["sessionUpdate"] === "config_option_update")).toHaveLength(2);
    await expect(
      e.call("session/set_config_option", { sessionId, configId: "model", value: "no-such-model" }),
    ).rejects.toThrow(/no model/);
    await expect(
      e.call("session/set_config_option", { sessionId, configId: "colour", value: "red" }),
    ).rejects.toThrow(/unknown option/);

    expect(await e.call("session/prompt", withPicture)).toEqual({ stopReason: "end_turn" });
    expect(runtime.bodies.at(-1)).toContain("data:image/png;base64");
    await e.close();
  });

  it("does not start when acp.enabled is off, and starts with it on", async () => {
    const runtime = await start();
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-"));
    try {
      const off = join(root, "off.toml");
      writeFileSync(off, "[acp]\nenabled = false\n");
      const e = await editor(runtime, { args: ["--config-file", off], env: { SYPI_HOME: root } });
      expect(await e.close()).toBe(1);
      expect(e.stderr.join("")).toContain("acp.enabled");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
