import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prepareSession } from "../../../../apps/sypi/src/headless/session.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { eventually } from "../../../helpers/eventually.ts";
import { mount } from "../features/approvals/harness.tsx";
import { sse, start, toolCall } from "../headless/harness.ts";

/** A key and a character that reverses what follows it: the card must mask one and mark the other. */
const KEY = "sk-live-1234567890abcdefghij";
const ARGUMENT = `API_KEY=${KEY} \u202Ehi`;

let server: Awaited<ReturnType<typeof httpRevisionFixture>>;
beforeAll(async () => {
  server = await httpRevisionFixture("2025-11-25");
});
afterAll(async () => {
  await server.close();
});

/** A model that calls the server's `echo` tool, and answers once it has a result. */
const model = async (body: string): Promise<Response> => {
  const { messages, tools } = JSON.parse(body) as {
    messages: { role: string }[];
    tools?: { function: { name: string } }[];
  };
  const name = tools?.find((tool) => tool.function.name.includes("echo"))?.function.name;
  if (!messages.some((message) => message.role === "tool") && name !== undefined)
    return toolCall(name, { text: ARGUMENT }, "call_echo");
  return sse({ content: "done" }, "stop");
};

const called = () =>
  server.messages.filter((message) => (message as { method?: string }).method === "tools/call")
    .length;

/** The described request that waits in `client`. */
const asked = (client: ReturnType<typeof createClientStore>) =>
  eventually(() => {
    client.flush();
    const found = Object.values(client.get().entities.approvals).find(
      (approval) => approval.status === "pending" && approval.detail !== undefined,
    );
    expect(found).toBeDefined();
    if (found === undefined) throw new Error("no approval is waiting");
    return found;
  });

const NEW_SESSION = {
  continue: undefined,
  profile: undefined,
  model: undefined,
  effort: undefined,
};

describe("an MCP server's tool in the app", () => {
  it.each([
    ["once", 1],
    ["deny", 0],
  ] as const)(
    "shows what is asked, and answering %s reaches the runtime",
    async (choice, calls) => {
      const runtime = await start({ fetcher: model });
      const client = createClientStore();
      const session = await runtime.open({} as never, {}, client);
      try {
        // A session this connection opened itself can be handed servers.
        const { sessionId: id } = await prepareSession(session, client, NEW_SESSION);
        await session.mcp.attachAcpServers?.(
          id,
          [{ type: "http", name: "docs", url: server.endpoint, headers: [] }],
          [],
        );
        const before = called();
        expect((await session.control.send("go")).ok).toBe(true);
        const waiting = await asked(client);
        expect(waiting.detail).toMatchObject({
          tool: "docs.echo",
          arguments: `text: API_KEY=${KEY} \u27E8U+202E\u27E9hi`,
          everyCall: true,
        });
        const card = await mount({}, 40, 100);
        await card.ask("a1", waiting.detail);
        const frame = card.view.frame();
        await card.view.unmount();
        expect(frame).toContain("docs.echo");
        expect(frame).toContain("U+202E");
        expect(frame).not.toContain(KEY);
        // Nothing lasting is offered, and nothing ran while it waited.
        expect((await session.control.approve(waiting.id, "session")).ok).toBe(false);
        expect(called()).toBe(before);
        expect(await session.control.approve(waiting.id, choice)).toEqual({ ok: true });
        await eventually(() => {
          client.flush();
          expect(Object.values(client.get().entities.runs).map((run) => run.status)).toEqual([
            "done",
          ]);
        });
        expect(called() - before).toBe(calls);
      } finally {
        client.dispose();
        await session.close();
      }
    },
  );

  it("is asked again of a client that attaches while it waits, which can answer it", async () => {
    const runtime = await start({ fetcher: model });
    const client = createClientStore();
    const later = createClientStore();
    const session = await runtime.open({} as never, {}, client);
    let second: typeof session | undefined;
    try {
      const { sessionId: id } = await prepareSession(session, client, NEW_SESSION);
      await session.mcp.attachAcpServers?.(
        id,
        [{ type: "http", name: "docs", url: server.endpoint, headers: [] }],
        [],
      );
      const before = called();
      expect((await session.control.send("go")).ok).toBe(true);
      const { id: approvalId } = await asked(client);
      second = await runtime.open({} as never, {}, later);
      const again = await asked(later);
      expect(again).toMatchObject({ id: approvalId, detail: { tool: "docs.echo" } });
      expect(await second.control.approve(approvalId, "once")).toEqual({ ok: true });
      await eventually(() => expect(called() - before).toBe(1));
    } finally {
      client.dispose();
      later.dispose();
      await second?.close();
      await session.close();
    }
  });
});
