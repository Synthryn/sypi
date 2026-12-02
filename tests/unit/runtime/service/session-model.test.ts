import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { parseSessionState } from "../../../../packages/runtime/src/sessions/session-state.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

type Messages = Extract<PrivateRuntimeProvider, { readonly kind: "messages" }>;

function object(value: unknown): ControlObject {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}

const sse = (type: string, fields: ControlObject): string =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
const answer = (): Response =>
  new Response(
    sse("message_start", {
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model: "x",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }) +
      sse("content_block_start", { index: 0, content_block: { type: "text", text: "ok" } }) +
      sse("content_block_stop", { index: 0 }) +
      sse("message_delta", {
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      }) +
      sse("message_stop", {}),
    { headers: { "content-type": "text/event-stream" } },
  );

/** Three accounts the runtime can route to; the model each request names says which one served it. */
async function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-session-model-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const served: string[] = [];
  let hold: { gate: Promise<void>; started: () => void } | undefined;
  const account = (name: string): Messages => ({
    kind: "messages",
    label: `Account ${name}`,
    credentialReference: `cred-${name}`,
    modelReference: `ref-${name}`,
    selection: {
      accountId: `acct-${name}`,
      apiKey: `key-${name}-0123456789`,
      model: `model-${name}`,
    },
    maxOutputTokens: 32,
    fetcher: async (_input, init) => {
      served.push((JSON.parse(init?.body as string) as { model: string }).model);
      if (hold) {
        const current = hold;
        hold = undefined;
        current.started();
        await current.gate;
      }
      return answer();
    },
  });
  let application: PrivateRuntimeApplication;
  const clients: PrivateLocalConnection[] = [];
  let requestId = 0;
  const start = async (names: readonly string[]) => {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: account("a"),
      additionalProviders: names.map(account),
    });
  };
  await start(["b", "c"]);
  async function raw(client: PrivateLocalConnection, method: string, params: ControlObject = {}) {
    return parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `model-${++requestId}`, params)),
    );
  }
  async function rpc(client: PrivateLocalConnection, method: string, params: ControlObject = {}) {
    const value = await raw(client, method, params);
    if (value.kind !== "response" || "error" in value) throw new Error(JSON.stringify(value));
    return object(value.result);
  }
  async function connect() {
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "session-model",
    });
    clients.push(client);
    return client;
  }
  const idle = async (client: PrivateLocalConnection) => {
    for (let i = 0; i < 200; i++) {
      const rows = (await rpc(client, "client.queue.snapshot"))["rows"] as ControlObject[];
      if (
        rows.every((row) => ["completed", "failed", "cancelled"].includes(row["state"] as string))
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("the queue did not settle");
  };
  let sequence = 0;
  /** Sends a message in the selected session and returns the raw answer. */
  async function send(client: PrivateLocalConnection, snapshot: ControlObject) {
    return raw(client, "client.session.submit", {
      sequenceId: `seq-${++sequence}`,
      payload: { text: `hello ${sequence}` },
      selectionRevision: snapshot["selectionRevision"],
    });
  }
  const choose = (client: PrivateLocalConnection, sessionId: string, name: string) =>
    rpc(client, "client.session.model.select", {
      sessionId,
      credentialReference: `cred-${name}`,
      modelReference: `ref-${name}`,
    });
  const sessionOf = (snapshot: ControlObject) => object(snapshot["session"]);
  async function reopen(names: readonly string[]) {
    for (const client of clients.splice(0)) await client.close();
    await application.waitForActiveDispatches();
    await application.close();
    await start(names);
  }
  async function close() {
    for (const client of clients) await client.close();
    await application.waitForActiveDispatches();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
  return {
    raw,
    rpc,
    connect,
    idle,
    send,
    choose,
    sessionOf,
    reopen,
    close,
    workspaceDirectory,
    served,
    holdNext() {
      let release!: () => void;
      let started!: () => void;
      const began = new Promise<void>((resolve) => (started = resolve));
      hold = { gate: new Promise<void>((resolve) => (release = resolve)), started };
      return { release, began };
    },
  };
}

/** One message in `snapshot`'s session, sent and finished; returns the model that served it. */
async function said(
  f: Awaited<ReturnType<typeof fixture>>,
  client: PrivateLocalConnection,
  snapshot: ControlObject,
) {
  const before = f.served.length;
  const sent = await f.send(client, snapshot);
  expect(sent.kind === "response" && !("error" in sent), JSON.stringify(sent)).toBe(true);
  await f.idle(client);
  expect(f.served).toHaveLength(before + 1);
  return f.served[before];
}

it("two sessions of one profile keep their own models across a restart", async () => {
  const f = await fixture();
  try {
    let client = await f.connect();
    const first = await f.rpc(client, "client.runtime.open");
    const profileId = object(first["profile"])["id"] as string;
    const s1 = f.sessionOf(first)["id"] as string;
    expect(await said(f, client, first)).toBe("model-a"); // the profile's default
    const picked = await f.choose(client, s1, "b");
    expect(f.sessionOf(picked)["model"]).toMatchObject({ credentialReference: "cred-b" });
    expect(await said(f, client, picked)).toBe("model-b");

    const second = await f.rpc(client, "client.session.create", { profileId });
    const s2 = f.sessionOf(second)["id"] as string;
    expect(s2).not.toBe(s1);
    expect(f.sessionOf(second)["model"]).toBeUndefined();
    const other = await f.choose(client, s2, "c");
    expect(await said(f, client, other)).toBe("model-c");

    await f.reopen(["b", "c"]);
    client = await f.connect();
    const back1 = await f.rpc(client, "client.session.open", { sessionId: s1 });
    expect(f.sessionOf(back1)["model"]).toMatchObject({ modelReference: "ref-b" });
    expect(await said(f, client, back1)).toBe("model-b");
    const back2 = await f.rpc(client, "client.session.open", { sessionId: s2 });
    expect(f.sessionOf(back2)["model"]).toMatchObject({ modelReference: "ref-c" });
    expect(await said(f, client, back2)).toBe("model-c");
  } finally {
    await f.close();
  }
}, 60_000);

it("a model chosen in a session with no message is still there after a restart", async () => {
  const f = await fixture();
  try {
    let client = await f.connect();
    const first = await f.rpc(client, "client.runtime.open");
    const profileId = object(first["profile"])["id"] as string;
    await said(f, client, first);
    const second = await f.rpc(client, "client.session.create", { profileId });
    const empty = f.sessionOf(second)["id"] as string;
    await f.choose(client, empty, "b"); // no message is sent in this session
    await f.reopen(["b"]);
    client = await f.connect();
    const resumed = await f.rpc(client, "client.runtime.open");
    expect(f.sessionOf(resumed)).toMatchObject({
      id: empty,
      model: { credentialReference: "cred-b" },
    });
    expect(await said(f, client, resumed)).toBe("model-b");
  } finally {
    await f.close();
  }
}, 60_000);

it("a later message in another session wins over an earlier model choice in an empty one", async () => {
  const f = await fixture();
  try {
    let client = await f.connect();
    const first = await f.rpc(client, "client.runtime.open");
    const profileId = object(first["profile"])["id"] as string;
    const s1 = f.sessionOf(first)["id"] as string;
    const second = await f.rpc(client, "client.session.create", { profileId });
    await f.choose(client, f.sessionOf(second)["id"] as string, "b"); // empty, but chosen first
    const back = await f.rpc(client, "client.session.open", { sessionId: s1 });
    await said(f, client, back); // the last thing the user did
    await f.reopen(["b"]);
    client = await f.connect();
    expect(f.sessionOf(await f.rpc(client, "client.runtime.open"))["id"]).toBe(s1);
  } finally {
    await f.close();
  }
}, 60_000);

it("a session keeps the directory it first worked in, with its model, across a restart", async () => {
  const f = await fixture();
  try {
    let client = await f.connect();
    const first = await f.rpc(client, "client.runtime.open");
    const id = f.sessionOf(first)["id"] as string;
    expect(f.sessionOf(first)["cwd"]).toBe(f.workspaceDirectory);
    await said(f, client, first);
    const picked = await f.choose(client, id, "b");
    expect(f.sessionOf(picked)["cwd"]).toBe(f.workspaceDirectory);
    await f.reopen(["b"]);
    client = await f.connect();
    const back = await f.rpc(client, "client.session.open", { sessionId: id });
    expect(f.sessionOf(back)).toMatchObject({
      cwd: f.workspaceDirectory,
      model: { credentialReference: "cred-b" },
    });
  } finally {
    await f.close();
  }
}, 60_000);

it("a damaged model in a session's state leaves its directory readable", () => {
  expect(
    parseSessionState('{"version":1,"cwd":"/work","model":{"credentialReference":""}}'),
  ).toEqual({
    version: 1,
    cwd: "/work",
  });
  expect(parseSessionState('{"version":2,"cwd":"/work"}')).toEqual({ version: 1 });
});

it("an admitted message keeps the model it was admitted under", async () => {
  const f = await fixture();
  try {
    const client = await f.connect();
    const opened = await f.rpc(client, "client.runtime.open");
    const sessionId = f.sessionOf(opened)["id"] as string;
    const running = f.holdNext();
    expect((await f.send(client, opened)).kind).toBe("response");
    await running.began;
    expect((await f.send(client, opened)).kind).toBe("response"); // queued behind the first
    await f.choose(client, sessionId, "b");
    running.release();
    await f.idle(client);
    expect(f.served).toEqual(["model-a", "model-a"]);
    const after = await f.rpc(client, "client.runtime.open");
    expect(await said(f, client, after)).toBe("model-b"); // control: a later message follows the change
  } finally {
    await f.close();
  }
}, 60_000);

it("a session whose account is gone is refused with a reason, never served by another", async () => {
  const f = await fixture();
  try {
    let client = await f.connect();
    const first = await f.rpc(client, "client.runtime.open");
    const profileId = object(first["profile"])["id"] as string;
    const s1 = f.sessionOf(first)["id"] as string;
    const gone = await f.choose(client, s1, "c");
    await said(f, client, gone);
    const second = await f.rpc(client, "client.session.create", { profileId });
    const kept = await f.choose(client, f.sessionOf(second)["id"] as string, "b");
    await said(f, client, kept);

    await f.reopen(["b"]); // account c is no longer available
    client = await f.connect();
    const refusedSnapshot = await f.rpc(client, "client.session.open", { sessionId: s1 });
    const before = f.served.length;
    const refused = await f.send(client, refusedSnapshot);
    expect(refused.kind === "response" && "error" in refused ? refused.error.message : "").toMatch(
      /no longer available/,
    );
    expect(f.served).toHaveLength(before);
    const control = await f.rpc(client, "client.session.open", {
      sessionId: f.sessionOf(second)["id"] as string,
    });
    expect(await said(f, client, control)).toBe("model-b");
  } finally {
    await f.close();
  }
}, 60_000);

it("saving the profile leaves a session's model alone, and saving as default changes only new sessions", async () => {
  const f = await fixture();
  try {
    const client = await f.connect();
    const opened = await f.rpc(client, "client.runtime.open");
    const profileId = object(opened["profile"])["id"] as string;
    const sessionId = f.sessionOf(opened)["id"] as string;
    await f.choose(client, sessionId, "b");
    await f.rpc(client, "client.profile.authReferences.select", {
      profileId,
      credentialReference: "cred-c",
      modelReference: "ref-c",
    });
    await f.rpc(client, "client.profile.save", { profileId });
    const same = await f.rpc(client, "client.runtime.open");
    expect(await said(f, client, same)).toBe("model-b");
    const fresh = await f.rpc(client, "client.session.create", { profileId });
    expect(await said(f, client, fresh)).toBe("model-c"); // the profile's new default

    await f.rpc(client, "client.session.open", { sessionId });
    const saved = await f.rpc(client, "client.session.model.default", { sessionId });
    expect(f.sessionOf(saved)["model"]).toMatchObject({ credentialReference: "cred-b" });
    const next = await f.rpc(client, "client.session.create", { profileId });
    expect(await said(f, client, next)).toBe("model-b");
  } finally {
    await f.close();
  }
}, 60_000);
