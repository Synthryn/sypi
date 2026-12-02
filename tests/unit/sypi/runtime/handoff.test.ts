import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../apps/sypi/src/state/client-store.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";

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
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-handoff-"));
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
  expect(await held.session.control.send(text)).toEqual({ ok: true });
  await vi.waitFor(() => expect(textsOf(held.client, sessionId)).toContain(answer), {
    timeout: 8000,
  });
  // The reply streams in before the run ends; a switch is only allowed once it has.
  await vi.waitFor(
    () => {
      held.client.flush();
      expect(
        Object.values(held.client.get().entities.runs).filter((run) => run.status === "running"),
      ).toEqual([]);
    },
    { timeout: 20000 },
  );
}

describe("handing a session off against a real runtime", () => {
  it("summarizes on the model, links a new session, seeds it and leaves the original", async () => {
    const held = await start();
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "first question", "answer 1");
    const control = held.session.control;
    if (control.handoff === undefined) throw new Error("no handoff control");
    const calls = held.requests.length;

    const outcome = await control.handoff.summarize("handoff-1", {
      instructions: "Write the handoff summary.",
      material: "User: first question\n\nAssistant: answer 1",
      role: "fast",
    });
    expect(outcome.status).toBe("answered");
    // One request that is not part of the conversation: its own instructions and the material.
    expect(held.requests).toHaveLength(calls + 1);
    const body = held.requests[calls] ?? "";
    expect(body).toContain("Write the handoff summary.");
    expect(body).toContain("User: first question");
    expect(body).not.toContain("side question");

    const started = await control.handoff.start({ name: "Handoff from first", excerpt: "first" });
    if (!started.ok) throw new Error(started.reason);
    expect(started.sessionId).not.toBe(first);
    expect(held.session.sessionId).toBe(started.sessionId);
    expect(textsOf(held.client, started.sessionId)).toEqual([]);

    expect(await control.send("Summary: ship it")).toEqual({ ok: true });
    await vi.waitFor(() => expect(textsOf(held.client, started.sessionId)).toContain("answer 3"), {
      timeout: 8000,
    });
    const seeded = held.requests.at(-1) ?? "";
    expect(seeded).toContain("Summary: ship it");
    expect(seeded).not.toContain("first question");

    expect(await control.fork?.links()).toEqual([
      {
        sessionId: started.sessionId,
        parentSessionId: first,
        messageId: "handoff",
        excerpt: "first",
      },
    ]);
    // The session is listed once it has a message; then it can be named.
    const listed = (await control.library?.list())?.find((item) => item.id === started.sessionId);
    if (listed === undefined) throw new Error("the new session is not listed");
    expect(await control.library?.update(listed, { title: "Handoff from first" })).toMatchObject({
      ok: true,
    });

    await vi.waitFor(() => {
      held.client.flush();
      expect(
        Object.values(held.client.get().entities.runs).filter((run) => run.status === "running"),
      ).toEqual([]);
    });
    expect(await control.library?.resume?.({ id: first, title: null })).toEqual({
      ok: true,
      sessionId: first,
    });
    expect(textsOf(held.client, first)).toEqual(["first question", "answer 1"]);
  }, 40_000);

  it("refuses while a run is active and leaves no half-made session behind", async () => {
    const held = await start();
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "one", "answer 1");
    const release = held.hold();
    expect(await held.session.control.send("slow one")).toEqual({ ok: true });
    await vi.waitFor(() => expect(held.requests).toHaveLength(2));
    const before = (await held.session.control.library?.list())?.length;
    await vi.waitFor(async () => {
      const refused = await held.session.control.handoff?.start({ name: "Nope", excerpt: "x" });
      expect(refused).toEqual({ ok: false, reason: expect.stringContaining("run is active") });
    });
    release();
    await vi.waitFor(() => expect(textsOf(held.client, first)).toContain("answer 2"));
    expect((await held.session.control.library?.list())?.length).toBe(before);
    expect(await held.session.control.fork?.links()).toEqual([]);
  }, 30_000);
});
