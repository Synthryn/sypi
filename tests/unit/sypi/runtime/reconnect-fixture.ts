import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect } from "vitest";
import { privateSessions } from "../../../../apps/sypi/src/features/private/session.ts";
import { connectRuntime, type RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import type { LibrarySession, RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import type { NamedSession } from "../../../../apps/sypi/src/runtime/named-session.ts";
import { runtimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { eventually } from "../../../helpers/eventually.ts";
import type { HandClock } from "../testing/hand-clock.ts";
import { chunk, textsOf } from "./offline-runtime-fixture.ts";

export const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

/** A socket at `path` that passes everything on to the one at `target` until it is cut. */
export async function relay(path: string, target: string) {
  const pairs = new Set<readonly [Socket, Socket]>();
  let swallow: "requests" | "replies" | undefined;
  let admitted: Promise<void> | undefined;
  let missing: readonly string[] = [];
  // Same length, so the frames stay whole.
  const without = (data: Buffer | string): Buffer | string =>
    missing.length === 0
      ? data
      : Buffer.from(
          missing.reduce(
            (text, name) => text.replaceAll(`"${name}"`, `"${"x".repeat(name.length)}"`),
            data.toString("latin1"),
          ),
          "latin1",
        );
  let away = false;
  const server = createServer((near) => {
    near.on("error", () => undefined);
    if (away) return void near.resume().once("data", () => near.destroy());
    const far = connect(target);
    const pair = [near, far] as const;
    pairs.add(pair);
    near.on("data", (data) => {
      if (swallow === undefined || swallow === "replies")
        void Promise.resolve(admitted).then(() => far.write(without(data)));
    });
    far.on("data", (data) => void (swallow === undefined && near.write(without(data))));
    for (const socket of pair) {
      socket.on("error", () => undefined);
      socket.on("close", () => {
        pairs.delete(pair);
        for (const other of pair) other.destroy();
      });
    }
  });
  const up = async (): Promise<void> => {
    await new Promise<void>((done) => server.listen(path, done));
    chmodSync(path, 0o600);
  };
  const down = (): Promise<void> =>
    new Promise<void>((done) => {
      for (const pair of pairs) for (const socket of pair) socket.destroy();
      server.close(() => done());
    });
  await up();
  cleanup.push(down);
  return {
    path,
    /** Takes the line away: nothing is there to connect to until it is `up` again. */
    down,
    up,
    /** The connections it holds now. */
    connections: () => pairs.size,
    /** Whether the far end is away: the relay then takes each connection and closes it again. */
    away: (is: boolean) => void (away = is),
    /** Loses what is sent in one direction from now on, until the cut; undefined ends it sooner. */
    lose: (what: "requests" | "replies" | undefined) => void (swallow = what),
    /** Makes the runtime one that does not know these requests or features. */
    lacks: (...names: string[]) => void (missing = names),
    /** Destroys the connection; the next one works again, once `until` settles when given. */
    cut(until?: Promise<void>) {
      swallow = undefined;
      admitted = until;
      for (const pair of pairs) for (const socket of pair) socket.destroy();
    },
  };
}

/** The saved sessions as message counts by id, those of private runs marked. */
export async function saved(control: RuntimeControl): Promise<Record<string, string>> {
  let rows: readonly LibrarySession[] = [];
  // Refused for a moment while a run is being closed.
  await eventually(async () => void (rows = (await control.library?.list()) ?? []));
  return Object.fromEntries(
    rows.map((row) => [row.id, `${row.messages}${row.private === true ? " private" : ""}`]),
  );
}

export interface WindowOptions {
  readonly private?: boolean;
  /** Tries again by this clock, and without waiting for a runtime that is being restarted. */
  readonly hands?: HandClock;
  /** Runs when a try has connected, before the window has the session. */
  readonly connected?: () => Promise<void>;
  readonly admit?: () => Promise<void>;
  /** Runs when the window has left its runtime to move to another folder. */
  readonly released?: () => Promise<void>;
}

/** A runtime whose model answers "answer N", and windows on it whose connections can be cut. */
export async function scene() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-rejoin-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  const requests: string[] = [];
  let held: Promise<void> | undefined;
  const begin = () =>
    startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      idleTimeoutMs: 600_000,
      provider: {
        kind: "chat-completions",
        service: "cerebras",
        cerebras: { reasoningEffort: "low", clearThinking: true },
        label: "Offline",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "key", model: "qwen-3.8-27b" },
        fetcher: async (_url, init) => {
          requests.push(typeof init?.body === "string" ? init.body : "");
          const [start = "", end = ""] = chunk(`answer ${requests.length}`).split("answer ");
          const wait = held;
          held = undefined;
          // The first half of the reply arrives at once, the rest when it is let go.
          const body = new ReadableStream<Uint8Array>({
            async start(controller) {
              const text = (content: string) =>
                controller.enqueue(new TextEncoder().encode(content));
              if (wait !== undefined) {
                text(
                  `${chunk("first half, ").split("data: [DONE]")[0]?.replace('"stop"', "null")}`,
                );
                await wait;
              }
              text(`${start}answer ${end}`);
              controller.close();
            },
          });
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        },
      },
    });
  let app = await begin();
  let ready: Promise<void> = Promise.resolve();
  cleanup.push(async () => {
    await ready;
    await app.stopActiveWork();
    await app.waitForActiveDispatches();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  let windows = 0;

  /** A window in a new session of its own, on a connection of its own. */
  async function window(options: WindowOptions = {}) {
    const isPrivate = options.private === true;
    const client = createClientStore({ schedule: () => () => undefined });
    const line = await relay(join(stateDirectory, `line-${++windows}.sock`), app.socketPath);
    const privates = privateSessions(() => isPrivate);
    const policy = runtimePolicy(testConfig({ session: { private: isPrivate } }));
    const { hands } = options;
    let tries = 0;
    const open = async (named?: NamedSession, signal?: AbortSignal): Promise<RuntimeSession> => {
      if (hands === undefined) await ready;
      return connectRuntime(
        { socketPath: line.path, userCredentialPath: app.credentialPaths.user },
        workspace,
        client,
        undefined,
        undefined,
        undefined,
        named,
        signal,
      );
    };
    const again = async (sessionId?: string, signal?: AbortSignal): Promise<RuntimeSession> => {
      tries++;
      const next = await open(privates.named(sessionId), signal);
      await options.connected?.();
      return next;
    };
    let opened = 0;
    const session = withWorkspaceSwitch({
      initial: await open(),
      open: (_workspace, sessionId, signal) => {
        const opening = again(sessionId, signal);
        return hands === undefined ? opening : hands.during(opening);
      },
      released: options.released ?? (() => Promise.resolve()),
      notices: client,
      ...(options.admit === undefined ? {} : { admit: options.admit }),
      ...(hands === undefined ? {} : { clock: hands }),
    });
    cleanup.push(() => session.close());
    session.onAttach?.(() => {
      opened++;
      void session.setPolicy(policy);
    });
    await session.setPolicy(policy);
    const control = privates.track(session.control, session);
    const fresh = await control.newSession?.({ leaveRunning: true });
    if (fresh?.ok !== true) throw new Error("no session");
    client.switchSession(fresh.sessionId);
    return {
      id: fresh.sessionId,
      client,
      session,
      control,
      line,
      /** How often it tried to come back. */
      tries: () => tries,
      texts: (id = fresh.sessionId) => textsOf(client, id).join("\n"),
      /** Sends `text` and waits for the answer to it. */
      async ask(text: string) {
        const answer = `answer ${requests.length + 1}`;
        expect(await control.send(text)).toMatchObject({ ok: true });
        await eventually(() =>
          expect(textsOf(client, client.get().activeSessionId ?? "").join("\n")).toContain(answer),
        );
        await eventually(() => {
          const { activeSessionId, entities } = client.get();
          // A run seen in a session the window has left is never told to have ended.
          const own = Object.values(entities.runs).filter(
            (run) => run.sessionId === activeSessionId,
          );
          expect(own.map((run) => run.status)).not.toContain("running");
        });
      },
      reconnected: (times = 1) => eventually(() => expect(opened).toBe(times)),
      erase: () => privates.erase(session.control),
    };
  }

  return {
    requests,
    stateDirectory,
    workspace,
    /** Where the runtime running now keeps its credential. */
    credential: () => app.credentialPaths.user,
    window,
    /** Holds the rest of the next reply until the returned function runs. */
    hold(): () => void {
      let release!: () => void;
      held = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
    /** Ends the runtime and starts another on what it saved, after `between` ran. */
    restart(between: () => Promise<void> = () => Promise.resolve()): Promise<void> {
      const closing = app;
      ready = (async () => {
        await closing.close();
        await between();
        app = await begin();
      })();
      return ready;
    },
  };
}
