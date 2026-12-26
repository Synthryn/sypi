import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import { eventually } from "../../../helpers/eventually.ts";

interface Held {
  readonly app: PrivateRuntimeApplication;
  readonly session: RuntimeSession;
  readonly client: ClientStore;
  readonly requests: string[];
  /** Holds the next provider reply until `release` runs. */
  hold(): () => void;
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const chunk = (content: string): string =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "qwen-3.8-27b",
    choices: [{ index: 0, delta: { reasoning: "ok", content }, finish_reason: "stop" }],
  })}\n\ndata: [DONE]\n\n`;

/** A real runtime over a throwaway state directory whose model answers "answer N" to request N. */
async function start(): Promise<Held> {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-fork-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const requests: string[] = [];
  let gate: Promise<void> | undefined;
  const fetcher: typeof fetch = async (_input, init) => {
    requests.push(typeof init?.body === "string" ? init.body : "");
    await gate;
    return new Response(chunk(`answer ${requests.length}`), {
      headers: { "content-type": "text/event-stream" },
    });
  };
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "chat-completions",
      service: "cerebras",
      cerebras: { reasoningEffort: "low", clearThinking: true },
      label: "Offline",
      credentialReference: "resume-credential",
      modelReference: "resume-model",
      selection: { accountId: "resume-account", apiKey: "resume-key", model: "qwen-3.8-27b" },
      fetcher,
    },
  });
  const client = createClientStore({ schedule: () => () => undefined });
  const session = await connectRuntime(
    { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
    workspaceDirectory,
    client,
  );
  cleanup.push(async () => {
    await session.close();
    await app.waitForActiveDispatches();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    app,
    session,
    client,
    requests,
    hold() {
      const { promise, resolve } = deferred();
      gate = promise;
      return () => {
        gate = undefined;
        resolve();
      };
    },
  };
}

const textsOf = (client: ClientStore, sessionId: string): string[] => {
  client.flush();
  const { entities } = client.get();
  return (entities.sessions[sessionId]?.messageIds ?? []).flatMap((id) =>
    (entities.messages[id]?.blockIds ?? []).map((block) => entities.blocks[block]?.text ?? ""),
  );
};

async function ask(held: Held, sessionId: string, text: string, answer: string): Promise<void> {
  expect(await held.session.control.send(text)).toEqual({
    ok: true,
    submissionId: expect.any(String),
  });
  await eventually(() => expect(textsOf(held.client, sessionId)).toContain(answer));
  // The reply streams in before the run ends; a switch is only allowed once it has.
  await eventually(() => {
    held.client.flush();
    expect(
      Object.values(held.client.get().entities.runs).filter((run) => run.status === "running"),
    ).toEqual([]);
  });
}

function ids(held: Held, sessionId: string): string[] {
  held.client.flush();
  return [...(held.client.get().entities.sessions[sessionId]?.messageIds ?? [])];
}

describe("forking a session against a real runtime", () => {
  it("copies the history through the chosen reply, continues it alone and leaves the original", async () => {
    const held = await start();
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "first question", "answer 1");
    await ask(held, first, "second question", "answer 2");
    const [, firstReply] = ids(held, first);
    if (firstReply === undefined) throw new Error("no reply to fork from");
    const providerCalls = held.requests.length;

    const forked = await held.session.control.fork?.fork({
      messageId: firstReply,
      name: "Fork of first",
      excerptChars: 40,
    });
    if (forked === undefined || !forked.ok) throw new Error(JSON.stringify(forked));
    expect(forked.excerpt).toBe("answer 1");
    expect(forked.sessionId).not.toBe(first);
    expect(held.session.sessionId).toBe(forked.sessionId);
    // Forking is a copy, not a request: the model is not asked anything and nothing is replayed.
    expect(held.requests).toHaveLength(providerCalls);
    expect(textsOf(held.client, forked.sessionId)).toEqual(["first question", "answer 1"]);

    await ask(held, forked.sessionId, "third question", "answer 3");
    expect(held.requests[providerCalls]).toContain("first question");
    expect(held.requests[providerCalls]).toContain("answer 1");
    expect(held.requests[providerCalls]).not.toContain("second question");
    expect(textsOf(held.client, forked.sessionId)).toEqual([
      "first question",
      "answer 1",
      "third question",
      "answer 3",
    ]);

    const links = await held.session.control.fork?.links();
    expect(links).toEqual([
      {
        sessionId: forked.sessionId,
        parentSessionId: first,
        messageId: firstReply,
        excerpt: "answer 1",
      },
    ]);
    const listed = await held.session.control.library?.list();
    expect(listed?.find((item) => item.id === forked.sessionId)?.title).toBe("Fork of first");

    // The original session is exactly what it was, and continues without the fork's third question.
    expect(await held.session.control.library?.resume?.({ id: first, title: null })).toEqual({
      ok: true,
      sessionId: first,
    });
    expect(textsOf(held.client, first)).toEqual([
      "first question",
      "answer 1",
      "second question",
      "answer 2",
    ]);
    await ask(held, first, "fourth question", "answer 4");
    expect(held.requests.at(-1)).toContain("second question");
    expect(held.requests.at(-1)).not.toContain("third question");
  });

  it("forks from the last finished reply when no message is named", async () => {
    const held = await start();
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "only question", "answer 1");
    const forked = await held.session.control.fork?.fork({ name: "Fork", excerptChars: 40 });
    if (forked === undefined || !forked.ok) throw new Error(JSON.stringify(forked));
    expect(textsOf(held.client, forked.sessionId)).toEqual(["only question", "answer 1"]);
  });

  it("refuses while a run is active and keeps no half-made session behind", async () => {
    const held = await start();
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "one", "answer 1");
    const release = held.hold();
    expect(await held.session.control.send("slow one")).toEqual({
      ok: true,
      submissionId: expect.any(String),
    });
    await eventually(() => expect(held.requests).toHaveLength(2));
    const before = (await held.session.control.library?.list())?.length;
    await eventually(async () => {
      const refused = await held.session.control.fork?.fork({ name: "Nope", excerptChars: 40 });
      expect(refused).toEqual({ ok: false, reason: expect.stringContaining("run is active") });
    });
    expect(held.session.sessionId).toBe(first);
    release();
    await eventually(() => expect(textsOf(held.client, first)).toContain("answer 2"));
    expect((await held.session.control.library?.list())?.length).toBe(before);
  });

  it("refuses a message that is not part of the session and leaves no profile behind", async () => {
    const held = await start();
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "one", "answer 1");
    const refused = await held.session.control.fork?.fork({
      messageId: "assistant-nope",
      name: "Nope",
      excerptChars: 40,
    });
    expect(refused).toEqual({ ok: false, reason: "that message is not part of this session" });
    expect(held.session.sessionId).toBe(first);
    expect(await held.session.control.fork?.links()).toEqual([]);
  });
});
