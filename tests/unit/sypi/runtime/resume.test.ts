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
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-resume-"));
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

describe("switching the served session against a real runtime", () => {
  it("resumes a stored session so the next prompt continues it, and /new starts another", async () => {
    const held = await start();
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "first question", "answer 1");

    const fresh = await held.session.control.newSession?.("Second");
    if (fresh === undefined || !fresh.ok) throw new Error(JSON.stringify(fresh));
    expect(fresh.sessionId).not.toBe(first);
    expect(held.session.sessionId).toBe(fresh.sessionId);
    await ask(held, fresh.sessionId, "second question", "answer 2");
    // The new session knows nothing of the first one's conversation.
    expect(held.requests[1]).not.toContain("first question");

    const resumed = await held.session.control.library?.resume?.({ id: first, title: null });
    expect(resumed).toEqual({ ok: true, sessionId: first });
    expect(held.session.sessionId).toBe(first);
    await ask(held, first, "third question", "answer 3");
    // The continuation carries the earlier turn and not the other session's.
    expect(held.requests[2]).toContain("first question");
    expect(held.requests[2]).toContain("answer 1");
    expect(held.requests[2]).not.toContain("second question");
    expect(textsOf(held.client, first)).toEqual([
      "first question",
      "answer 1",
      "third question",
      "answer 3",
    ]);
  }, 30_000);

  it("refuses to leave a session while a run is active, then switches once it ended", async () => {
    const held = await start();
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "one", "answer 1");
    const fresh = await held.session.control.newSession?.("Other");
    if (fresh === undefined || !fresh.ok) throw new Error(JSON.stringify(fresh));
    const release = held.hold();
    expect(await held.session.control.send("slow one")).toEqual({ ok: true });
    await vi.waitFor(() => expect(held.requests).toHaveLength(2));
    await vi.waitFor(async () => {
      const refused = await held.session.control.library?.resume?.({ id: first, title: null });
      expect(refused).toEqual({ ok: false, reason: expect.stringContaining("run is active") });
    });
    expect(held.session.sessionId).toBe(fresh.sessionId);
    release();
    await vi.waitFor(() => expect(textsOf(held.client, fresh.sessionId)).toContain("answer 2"));
    await vi.waitFor(async () => {
      expect(await held.session.control.library?.resume?.({ id: first, title: null })).toEqual({
        ok: true,
        sessionId: first,
      });
    });
  }, 30_000);
});
