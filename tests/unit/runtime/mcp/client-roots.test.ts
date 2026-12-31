import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { MAX_ACTIVITY_TEXT } from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { PluginHostDialogValue } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import {
  createMcpClientHandlers,
  type McpClientServices,
} from "../../../../packages/runtime/src/mcp/client-handlers.ts";
import {
  DEFAULT_MCP_CLIENT_POLICY,
  type McpClientPolicy,
} from "../../../../packages/runtime/src/mcp/client-policy.ts";
import type { CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import { CurrentMcpCatalogue } from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";

type Answer = PluginHostDialogValue | "cancelled";
const yes: Answer = {
  outcome: "answered",
  selected: ["Share folders"],
  text: null,
  confirmed: true,
};
const no: Answer = {
  outcome: "answered",
  selected: ["Do not share"],
  text: null,
  confirmed: false,
};
const late: Answer = { outcome: "timed-out", selected: [], text: null, confirmed: false };

function services(
  over: Partial<McpClientPolicy>,
  answers: Answer[],
  delayMs = 0,
  folders: readonly string[] = ["/work/app", "/work/lib"],
) {
  const asked: string[] = [];
  const value: McpClientServices = {
    policy: () => ({ ...DEFAULT_MCP_CLIENT_POLICY, ...over }),
    folders: () => Promise.resolve(folders),
    dialog: async (serverId, spec) => {
      asked.push(`${serverId}: ${spec.title}\n${spec.message ?? ""}`);
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return answers.shift() ?? late;
    },
    rootsConsent: new Map(),
  };
  return { value, asked };
}
const server = {
  id: "srv",
  name: "Docs server",
  transport: { kind: "stdio" as const, command: "/bin/docs", argv: [] },
};
const signal = new AbortController().signal;

it("tells a server the folders only after the person agrees, once per server", async () => {
  const run = services({ roots: "ask" }, [yes]);
  const client = createMcpClientHandlers("p", server, run.value);
  expect(client.sharesRoots()).toBe(false);
  const first = await client.handle("roots/list", undefined, signal);
  expect(first).toEqual({
    result: {
      roots: [
        { uri: pathToFileURL("/work/app").href, name: "app" },
        { uri: pathToFileURL("/work/lib").href, name: "lib" },
      ],
    },
  });
  expect(run.asked).toHaveLength(1);
  expect(run.asked[0]).toContain("Docs server");
  expect(run.asked[0]).toContain("/work/lib");
  expect(await client.handle("roots/list", undefined, signal)).toEqual(first);
  expect(run.asked).toHaveLength(1);
  expect(client.sharesRoots()).toBe(true);
});

it("answers an empty list when the person declines, and does not ask that server again", async () => {
  const run = services({ roots: "ask" }, [no, yes]);
  const client = createMcpClientHandlers("p", server, run.value);
  expect(await client.handle("roots/list", undefined, signal)).toEqual({ result: { roots: [] } });
  expect(await client.handle("roots/list", undefined, signal)).toEqual({ result: { roots: [] } });
  expect(run.asked).toHaveLength(1);
  expect(client.sharesRoots()).toBe(false);
  // Another server is its own question.
  const other = createMcpClientHandlers("p", { ...server, id: "other", name: "Other" }, run.value);
  expect(await other.handle("roots/list", undefined, signal)).toMatchObject({
    result: { roots: [{ name: "app" }, { name: "lib" }] },
  });
});

it("shares nothing when the question times out, and asks again next time", async () => {
  const run = services({ roots: "ask" }, [late, yes]);
  const client = createMcpClientHandlers("p", server, run.value);
  expect(await client.handle("roots/list", undefined, signal)).toEqual({ result: { roots: [] } });
  expect(await client.handle("roots/list", undefined, signal)).toMatchObject({
    result: { roots: [{ name: "app" }, { name: "lib" }] },
  });
  expect(run.asked).toHaveLength(2);
});

describe("many long folder paths", () => {
  const folders = Array.from(
    { length: 60 },
    (_, at) => `/work/${"nested-folder/".repeat(6)}project-${String(at).padStart(2, "0")}`,
  );

  it("are all shown, on cards a client can show, before the server is told", async () => {
    const answers = Array.from({ length: 20 }, () => yes);
    const run = services({ roots: "ask" }, answers, 0, folders);
    const client = createMcpClientHandlers("p", server, run.value);
    const told = await client.handle("roots/list", undefined, signal);
    expect(told).toMatchObject({ result: { roots: { length: folders.length } } });
    const cards = run.asked.map((card) => card.slice("srv: ".length));
    expect(cards.length).toBeGreaterThan(1);
    for (const card of cards) expect(card.length).toBeLessThanOrEqual(MAX_ACTIVITY_TEXT);
    const lines = cards.flatMap((card) => card.split("\n"));
    for (const folder of folders) expect(lines).toContain(folder);
  });

  it("tell the server nothing when a later card is refused", async () => {
    const run = services({ roots: "ask" }, [yes, no], 0, folders);
    const client = createMcpClientHandlers("p", server, run.value);
    expect(await client.handle("roots/list", undefined, signal)).toEqual({ result: { roots: [] } });
    expect(run.asked).toHaveLength(2);
    expect(client.sharesRoots()).toBe(false);
  });
});

it("on answers without asking; off advertises nothing and answers nothing", async () => {
  const on = services({ roots: "on", elicitation: false }, []);
  const shared = createMcpClientHandlers("p", server, on.value);
  expect(shared.capabilities).toEqual({ roots: { listChanged: true } });
  expect(await shared.handle("roots/list", undefined, signal)).toMatchObject({
    result: { roots: [{ name: "app" }, { name: "lib" }] },
  });
  expect(on.asked).toHaveLength(0);

  const off = services({ roots: "off", elicitation: false }, [yes]);
  const hidden = createMcpClientHandlers("p", server, off.value);
  expect(hidden.capabilities).toEqual({});
  expect(await hidden.handle("roots/list", undefined, signal)).toBeUndefined();
  expect(off.asked).toHaveLength(0);
});

class Wire implements CurrentMcpTransport {
  readonly sent: RpcEnvelope[] = [];
  readonly #queue: Uint8Array[] = [];
  readonly #waiting: ((frame: Uint8Array) => void)[] = [];
  onSend: (message: RpcEnvelope) => void = () => {};
  readonly #watchers = new Set<() => void>();
  send(frame: Uint8Array): Promise<void> {
    const message = parseRpcEnvelope(frame);
    this.sent.push(message);
    this.onSend(message);
    for (const look of this.#watchers) look();
    return Promise.resolve();
  }
  receive(): Promise<Uint8Array> {
    const frame = this.#queue.shift();
    if (frame) return Promise.resolve(frame);
    return new Promise((resolve) => this.#waiting.push(resolve));
  }
  close(): void {}
  push(frame: Uint8Array): void {
    const waiter = this.#waiting.shift();
    if (waiter) waiter(frame);
    else this.#queue.push(frame);
  }
  sentWhere(predicate: (message: RpcEnvelope) => boolean, from = 0): Promise<RpcEnvelope> {
    let resolve!: (message: RpcEnvelope) => void;
    const promise = new Promise<RpcEnvelope>((done) => (resolve = done));
    const look = () => {
      const found = this.sent.slice(from).find(predicate);
      if (!found) return;
      this.#watchers.delete(look);
      resolve(found);
    };
    this.#watchers.add(look);
    look();
    return promise;
  }
}

// The longest the catalogue allows: an in-memory peer must not be timed out by a slow machine.
async function connected(client: ReturnType<typeof createMcpClientHandlers>, timeoutMs = 30_000) {
  const wire = new Wire();
  let lists = 0;
  wire.onSend = (message) => {
    if (message.kind !== "request") return;
    if (message.method === "initialize")
      wire.push(
        encodeRpcResponse(message.id, {
          result: {
            protocolVersion: "2025-11-25",
            serverInfo: { name: "peer", version: "1" },
            capabilities: { tools: {} },
          },
        }),
      );
    else if (message.method === "tools/list" && lists++ === 0)
      wire.push(encodeRpcResponse(message.id, { result: { tools: [] } }));
  };
  const catalogue = new CurrentMcpCatalogue("tools");
  await catalogue.enable({
    source: "srv",
    context: "p",
    account: "a",
    version: "1",
    generation: "g",
    enabled: true,
    signal: new AbortController().signal,
    isCurrentAuthority: () => true,
    createTransport: () => wire,
    timeoutMs,
    client,
  });
  return { wire, catalogue };
}

it("advertises roots at initialize, answers roots/list on the wire and announces a change", async () => {
  const run = services({ roots: "on" }, []);
  const { wire, catalogue } = await connected(createMcpClientHandlers("p", server, run.value));
  const init = wire.sent.find((m) => m.kind === "request" && m.method === "initialize");
  expect(init).toMatchObject({ params: { capabilities: { roots: { listChanged: true } } } });
  wire.push(encodeRpcRequest("roots/list", "r1"));
  const reply = await wire.sentWhere((m) => m.kind === "response" && m.id === "r1");
  expect(reply).toMatchObject({ result: { roots: [{ name: "app" }, { name: "lib" }] } });
  catalogue.notify("notifications/roots/list_changed");
  expect(wire.sent.at(-1)).toMatchObject({ method: "notifications/roots/list_changed" });
  catalogue.disable();
});

it("a server that sends a request nobody answers gets the standard refusal", async () => {
  const run = services({ roots: "off" }, []);
  const { wire, catalogue } = await connected(createMcpClientHandlers("p", server, run.value));
  const init = wire.sent.find((m) => m.kind === "request" && m.method === "initialize");
  expect(init).toMatchObject({ params: { capabilities: {} } });
  wire.push(encodeRpcRequest("roots/list", "r2"));
  const reply = await wire.sentWhere((m) => m.kind === "response" && m.id === "r2");
  expect(reply).toMatchObject({ error: { code: -32601 } });
  catalogue.disable();
});

it("the time a person takes to answer is not the server's delay, but plain silence still times out", async () => {
  // Only the advances below move the catalogue's deadlines and the person's answer.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(performance, "now").mockReturnValue(performance.now());
  try {
    const run = services({ roots: "ask" }, [yes], 150);
    const { wire, catalogue } = await connected(
      createMcpClientHandlers("p", server, run.value),
      60,
    );
    // The server asks for the folders in the middle of listing its tools, then finishes listing.
    const before = wire.sent.length;
    const listing = catalogue.refresh();
    const request = await wire.sentWhere(
      (m) => m.kind === "request" && m.method === "tools/list",
      before,
    );
    if (request.kind !== "request") throw new Error("tools/list missing");
    wire.push(encodeRpcRequest("roots/list", "r3"));
    // Well past the 60 ms deadline, all of it spent by the person.
    await vi.advanceTimersByTimeAsync(150);
    wire.push(encodeRpcResponse(request.id, { result: { tools: [] } }));
    await expect(listing).resolves.toEqual([]);
    expect(run.asked).toHaveLength(1);

    const silent = await connected(
      createMcpClientHandlers("p", server, services({ roots: "on" }, []).value),
      60,
    );
    await Promise.all([
      expect(silent.catalogue.refresh()).rejects.toThrow("timed out"),
      vi.advanceTimersByTimeAsync(60),
    ]);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

const form = {
  message: "Which repo?",
  requestedSchema: {
    type: "object",
    properties: { repo: { type: "string" }, count: { type: "integer", minimum: 1 } },
    required: ["repo"],
  },
};
const typedAnswer = (text: string): Answer => ({ outcome: "answered", selected: [], text });
const accept: Answer = { outcome: "answered", selected: ["Answer"], text: null, confirmed: true };
const decline: Answer = {
  outcome: "answered",
  selected: ["Decline"],
  text: null,
  confirmed: false,
};

it("asks a form field by field, naming the server, and returns the answers", async () => {
  const run = services({}, [accept, typedAnswer("sypi"), typedAnswer("zero"), typedAnswer("3")]);
  const client = createMcpClientHandlers("p", server, run.value);
  expect(client.capabilities).toMatchObject({ elicitation: { form: {} } });
  const reply = await client.handle("elicitation/create", form, signal);
  expect(reply).toEqual({ result: { action: "accept", content: { repo: "sypi", count: 3 } } });
  expect(run.asked).toHaveLength(4);
  expect(run.asked.every((entry) => entry.includes("Docs server"))).toBe(true);
  expect(run.asked[3]).toContain("whole number");
});

it("declines, cancels and refuses other modes; off answers nothing", async () => {
  const declined = createMcpClientHandlers("p", server, services({}, [decline]).value);
  expect(await declined.handle("elicitation/create", form, signal)).toEqual({
    result: { action: "decline" },
  });
  const timedOut = createMcpClientHandlers("p", server, services({}, [late]).value);
  expect(await timedOut.handle("elicitation/create", form, signal)).toEqual({
    result: { action: "cancel" },
  });
  const run = services({}, []);
  const url = createMcpClientHandlers("p", server, run.value);
  expect(await url.handle("elicitation/create", { ...form, mode: "url" }, signal)).toMatchObject({
    error: { code: -32602 },
  });
  expect(run.asked).toHaveLength(0);
  const off = createMcpClientHandlers("p", server, services({ elicitation: false }, []).value);
  expect(off.capabilities).toEqual({ roots: { listChanged: true } });
  expect(await off.handle("elicitation/create", form, signal)).toBeUndefined();
});

it("asks again when the same server id is saved with a different launch command", async () => {
  const run = services({ roots: "ask" }, [yes, yes]);
  await createMcpClientHandlers("p", server, run.value).handle("roots/list", undefined, signal);
  // Control: the same definition is remembered.
  await createMcpClientHandlers("p", { ...server }, run.value).handle(
    "roots/list",
    undefined,
    signal,
  );
  expect(run.asked).toHaveLength(1);
  const changed = { ...server, transport: { ...server.transport, command: "/bin/other" } };
  const client = createMcpClientHandlers("p", changed, run.value);
  expect(client.sharesRoots()).toBe(false);
  await client.handle("roots/list", undefined, signal);
  expect(run.asked).toHaveLength(2);
});

const schema = (count: number, required: string[] = []) => ({
  message: "m",
  requestedSchema: {
    type: "object",
    properties: { count: { type: "integer", minimum: 1, default: count } },
    required,
  },
});

it("a blank answer takes the server's default only when it would be a valid typed answer", async () => {
  const blank = typedAnswer("");
  const ask = async (params: ControlObject, answers: Answer[]) => {
    const run = services({}, [accept, ...answers]);
    const client = createMcpClientHandlers("p", server, run.value);
    return { reply: await client.handle("elicitation/create", params, signal), run };
  };
  // Valid default is used.
  expect((await ask(schema(5), [blank])).reply).toEqual({
    result: { action: "accept", content: { count: 5 } },
  });
  // Out-of-bounds default is no default: optional field stays unanswered, nothing is sent.
  const invalid = await ask(schema(0), [blank]);
  expect(invalid.reply).toEqual({ result: { action: "accept", content: {} } });
  expect(invalid.run.asked[1]).not.toContain("Default");
  // A required field with an invalid default asks again instead of sending it.
  const required = await ask(schema(0, ["count"]), [blank, typedAnswer("2")]);
  expect(required.reply).toEqual({ result: { action: "accept", content: { count: 2 } } });
  expect(required.run.asked[2]).toContain("An answer is needed");
});
