import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { sse, start, toolCall } from "../headless/harness.ts";
import { editor, init, words, type Permission } from "./editor.ts";

type Editor = Awaited<ReturnType<typeof editor>>;
type Request = { toolCall: { title: string; rawInput: unknown } };

const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-consent-"));
const config = join(root, "config.toml");
let server: Awaited<ReturnType<typeof httpRevisionFixture>>;

beforeAll(async () => {
  writeFileSync(config, '[acp]\nmcpPassthrough = "all"\n');
  server = await httpRevisionFixture("2025-11-25");
});
afterAll(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

/** A model that calls the editor's `echo` tool, and answers once it has a result. */
const fetcher = async (body: string): Promise<Response> => {
  const { messages, tools } = JSON.parse(body) as {
    messages: { role: string; content: unknown }[];
    tools?: { function: { name: string } }[];
  };
  const name = tools?.find((tool) => tool.function.name.includes("echo"))?.function.name;
  if (!messages.some((message) => message.role === "tool") && name !== undefined)
    return toolCall(name, { text: "hi" }, "call_echo");
  return sse({ content: "done" }, "stop");
};

async function open(permission: Permission) {
  const runtime = await start({ fetcher });
  const e = await editor(runtime, {
    args: ["--config-file", config],
    env: { SYPI_HOME: root },
    permission,
  });
  await init(e);
  return { e, runtime };
}

/** A new session with the editor's server attached. */
async function session(e: Editor): Promise<string> {
  const { sessionId } = await e.call<{ sessionId: string }>("session/new", {
    cwd: e.workspace(),
    mcpServers: [{ type: "http", name: "docs", url: server.endpoint, headers: [] }],
  });
  return sessionId;
}
const go = (e: Editor, sessionId: string) =>
  e.call("session/prompt", { sessionId, prompt: words("go") });
const called = () =>
  server.messages.filter((message) => (message as { method?: string }).method === "tools/call")
    .length;
const consents = (e: Editor) =>
  (e.permissions as unknown as Request[]).filter((request) =>
    request.toolCall.title.startsWith("MCP tool"),
  );
const choose =
  (optionId: string): Permission =>
  () => ({ outcome: { outcome: "selected", optionId } });

describe("sypi acp MCP consent", () => {
  it.each([
    ["once", 1],
    ["deny", 0],
  ] as const)("the editor's answer %s reaches the server", async (answer, calls) => {
    const before = called();
    const { e } = await open(choose(answer));
    const id = await session(e);
    await expect(go(e, id)).resolves.toEqual({ stopReason: "end_turn" });
    expect(consents(e)).toHaveLength(1);
    expect(consents(e)[0]?.toolCall).toMatchObject({
      title: 'MCP tool "echo"',
      rawInput: { tool: "echo", arguments: '{"text":"hi"}' },
    });
    expect(called() - before).toBe(calls);
    await e.close();
  });

  it("asks about a command server's launch, then about its tool, and runs the call", async () => {
    const calls = join(root, "calls.jsonl");
    const { e } = await open(choose("once"));
    const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
    const { sessionId } = await e.call<{ sessionId: string }>("session/new", {
      cwd: e.workspace(),
      mcpServers: [
        {
          name: "local",
          command: process.execPath,
          args: [fixture, "2025-11-25", join(root, "started"), "plain", calls],
          env: [],
        },
      ],
    });
    // The editor's own launch question, then the runtime's; neither belongs to a turn.
    await eventually(() => expect(e.permissions).toHaveLength(2));
    expect(e.permissions[1]).toMatchObject({ toolCall: { title: "command" } });
    // The server connects after the approval, so an early turn does not have its tool yet.
    await eventually(async () => {
      await expect(go(e, sessionId)).resolves.toEqual({ stopReason: "end_turn" });
      expect(consents(e)).toHaveLength(1);
    });
    expect(readFileSync(calls, "utf8")).toContain('"name":"echo"');
    await e.close();
  });

  it.each(["session/cancel", "$/cancel_request"])(
    "%s during a pending consent ends the prompt, runs nothing and leaves the next one working",
    async (method) => {
      const before = called();
      let held = true;
      const never = new Promise<never>(() => undefined);
      const { e } = await open(() =>
        held ? never : { outcome: { outcome: "selected", optionId: "once" } },
      );
      const first = await session(e);
      const prompt = e.call("session/prompt", { sessionId: first, prompt: words("go") });
      await eventually(() => expect(consents(e)).toHaveLength(1));
      if (method === "session/cancel") e.notify(method, { sessionId: first });
      // The third request of this editor: initialize, session/new, session/prompt.
      else e.notify(method, { requestId: 3 });
      await expect(prompt).resolves.toEqual({ stopReason: "cancelled" });
      expect(called() - before).toBe(0);
      held = false;
      const second = await session(e);
      await expect(go(e, second)).resolves.toEqual({ stopReason: "end_turn" });
      expect(called() - before).toBe(1);
      await e.close();
    },
  );

  it("an editor that disconnects during a pending consent runs nothing and frees the runtime", async () => {
    const before = called();
    const { e, runtime } = await open(() => new Promise<never>(() => undefined));
    void go(e, await session(e)).catch(() => undefined);
    await eventually(() => expect(consents(e)).toHaveLength(1));
    await expect(e.close()).resolves.toBe(0);
    expect(called() - before).toBe(0);

    const next = await editor(runtime, {
      args: ["--config-file", config],
      env: { SYPI_HOME: root },
      permission: choose("once"),
    });
    await init(next);
    await expect(go(next, await session(next))).resolves.toEqual({ stopReason: "end_turn" });
    expect(called() - before).toBe(1);
    await next.close();
  });
});
