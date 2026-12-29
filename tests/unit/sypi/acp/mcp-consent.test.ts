import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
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
const model =
  (given: Record<string, unknown>) =>
  async (body: string): Promise<Response> => {
    const { messages, tools } = JSON.parse(body) as {
      messages: { role: string; content: unknown }[];
      tools?: { function: { name: string } }[];
    };
    const name = tools?.find((tool) => tool.function.name.includes("echo"))?.function.name;
    if (!messages.some((message) => message.role === "tool") && name !== undefined)
      return toolCall(name, given, "call_echo");
    return sse({ content: "done" }, "stop");
  };

async function open(permission: Permission, given: Record<string, unknown> = { text: "hi" }) {
  const runtime = await start({ fetcher: model(given) });
  const e = await editor(runtime, {
    args: ["--config-file", config],
    env: { SYPI_HOME: root },
    permission,
  });
  await init(e);
  return { e, runtime };
}

/** A new session with the editor's server attached. */
async function session(e: Editor, url = server.endpoint): Promise<string> {
  const { sessionId } = await e.call<{ sessionId: string }>("session/new", {
    cwd: e.workspace(),
    mcpServers: [{ type: "http", name: "docs", url, headers: [] }],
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

/** The fixture behind a gate: its requests wait until `release()`. */
async function gated() {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let reached = 0;
  const forward = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    reached += 1;
    const body: Buffer[] = [];
    for await (const chunk of request) body.push(chunk as Buffer);
    await released;
    const headers = Object.entries(request.headers).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" &&
        !["host", "connection", "content-length"].includes(entry[0]),
    );
    if (request.method === "GET") return void response.writeHead(405).end();
    const answer = await fetch(server.endpoint, {
      method: request.method ?? "POST",
      headers,
      body: Buffer.concat(body),
    });
    const type = answer.headers.get("content-type");
    response.writeHead(answer.status, type === null ? {} : { "content-type": type });
    response.end(Buffer.from(await answer.arrayBuffer()));
  };
  const http = createServer((request, response) => void forward(request, response));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    release,
    reached: () => reached,
    close: () => {
      release();
      http.closeAllConnections();
      http.close();
    },
  };
}

describe("sypi acp MCP consent", () => {
  it("a prompt sent while the server is still connecting gets its tool", async () => {
    const before = called();
    const slow = await gated();
    const { e } = await open(choose("once"));
    const id = await session(e, slow.url);
    const prompt = go(e, id);
    await eventually(() => expect(slow.reached()).toBeGreaterThan(0));
    // Long enough for a turn that does not wait to have asked the model without the tool; a turn
    // that waits passes however long this is.
    // test-lint-allow no-real-sleep: proves that nothing happens while the server is held, which gives no event
    await new Promise((resolve) => setTimeout(resolve, 500));
    slow.release();
    await expect(prompt).resolves.toEqual({ stopReason: "end_turn" });
    expect(called() - before).toBe(1);
    await e.close();
    slow.close();
  });

  it("a cancel ends a prompt that waits for a server, and starts no turn", async () => {
    const slow = await gated();
    const { e } = await open(choose("once"));
    const id = await session(e, slow.url);
    const prompt = go(e, id);
    await eventually(() => expect(slow.reached()).toBeGreaterThan(0));
    e.notify("session/cancel", { sessionId: id });
    await expect(prompt).resolves.toEqual({ stopReason: "cancelled" });
    expect(e.text()).toBe("");
    await e.close();
    slow.close();
  });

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
      title: 'MCP tool "echo" on server "docs"',
      rawInput: { tool: "echo", arguments: '{"text":"hi"}' },
    });
    expect(called() - before).toBe(calls);
    await e.close();
  });

  it.each([
    ["completed", { text: "hi" }],
    ["failed", { text: "hi", fail: true }],
  ] as const)("the call's card names the tool and ends %s with its text", async (status, given) => {
    const { e } = await open(choose("once"), given);
    const id = await session(e);
    await go(e, id);
    const card = e.updates.filter((update) => String(update["toolCallId"]).endsWith("call_echo"));
    // The consent question is about this card, not a second one.
    expect(consents(e)[0]?.toolCall).toMatchObject({ toolCallId: card[0]?.["toolCallId"] });
    expect(card[0]).toMatchObject({
      sessionUpdate: "tool_call",
      toolCallId: expect.stringContaining("call_echo"),
      title: "docs.echo",
    });
    expect(card.at(-1)).toMatchObject({ status, rawOutput: "2025-11-25" });
    expect(JSON.stringify(card)).not.toContain("Tool result");
    await e.close();
  });

  it.each([
    ["an error answer", { text: "hi", rpcError: true }],
    ["a dropped connection", { text: "hi", crash: true }],
  ] as const)("a call that ends in %s shows as failed in the editor", async (_, given) => {
    const { e } = await open(choose("once"), given);
    // A dropped connection leaves the outcome unknown, so the turn itself is answered with an error.
    await go(e, await session(e)).catch(() => undefined);
    const card = e.updates.filter((update) => String(update["toolCallId"]).endsWith("call_echo"));
    expect(card.at(-1)).toMatchObject({ status: "failed" });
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
    // The editor's own launch question is the only one before the server starts.
    await eventually(() => expect(e.permissions).toHaveLength(1));
    expect(e.permissions[0]).toMatchObject({ toolCall: { title: 'Start MCP server "local"' } });
    // The server connects after the approval, so an early turn does not have its tool yet.
    await eventually(async () => {
      await expect(go(e, sessionId)).resolves.toEqual({ stopReason: "end_turn" });
      expect(consents(e)).toHaveLength(1);
    });
    expect(readFileSync(calls, "utf8")).toContain('"name":"echo"');
    expect(e.permissions.map((asked) => JSON.stringify(asked))).not.toContainEqual(
      expect.stringContaining('"title":"command"'),
    );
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
