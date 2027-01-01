import { join } from "node:path";
import { expect } from "vitest";
import { openLaunchSession } from "../../../../apps/sypi/src/features/session-commands/launch.ts";
import { runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { namedSession, parseArguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import { connectRuntimeFor } from "../../../../apps/sypi/src/runtime/open.ts";
import { runtimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";
import { privateSessions } from "../../../../apps/sypi/src/features/private/session.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { textsOf } from "../runtime/offline-runtime-fixture.ts";
import { io, type start } from "./harness.ts";

export type Runtime = Awaited<ReturnType<typeof start>>;

const envOf = (runtime: Runtime) => ({ SYPI_HOME: join(runtime.root, "home") });
const argvOf = (runtime: Runtime, flags: readonly string[]) => [
  "--print",
  "--json",
  "hi",
  "--connect",
  runtime.stateDirectory,
  "--workspace",
  runtime.workspace,
  ...flags,
];

export async function print(runtime: Runtime, ...flags: string[]) {
  const streams = io();
  const code = await runHeadless(argvOf(runtime, flags), streams, envOf(runtime));
  const answer = JSON.parse(streams.out) as { sessionId?: string; error: string | null };
  return { exit: code, err: streams.err, sessionId: answer.sessionId ?? "", error: answer.error };
}

/**
 * A window on the runtime, not launched yet; `--private` makes it a private one, and a command line
 * that names a session opens in it, as the app does.
 */
export async function open(runtime: Runtime, ...flags: string[]) {
  const client = createClientStore();
  const isPrivate = flags.includes("--private");
  const config = (launch: { resumeLast: boolean }) =>
    testConfig({ launch, session: { private: isPrivate } });
  const privates = privateSessions(() => isPrivate);
  const session = await connectRuntimeFor(
    { ...parseArguments([], {}), stateDirectory: runtime.stateDirectory, connectOnly: true },
    runtime.workspace,
    client,
    250,
    { files: "", fileWrites: "", commands: [], commandApproval: "ask" },
    { policy: () => ({ enableScope: "profile", settleMode: "drain", purgeOnRemove: false }) },
    () => "",
    privates.named(namedSession(parseArguments(flags, {}))),
    () => undefined,
  );
  await session.setPolicy(runtimePolicy(config({ resumeLast: false })));
  const control = privates.track(session.control, session);
  let ended = 0;
  const texts = () => textsOf(client, client.get().activeSessionId ?? "").join("\n");
  return {
    client,
    session,
    control,
    /** The session the runtime serves this window. */
    id: () => session.sessionId ?? "",
    texts,
    /** Opens the session the command line and `launch.resumeLast` ask for; resolves to what was said. */
    async launch(line: readonly string[] = [], resumeLast = false): Promise<string> {
      const before = texts();
      await openLaunchSession({
        real: session,
        control,
        carry: [],
        args: parseArguments(line, {}),
        where: { home: envOf(runtime).SYPI_HOME, workspace: runtime.workspace },
        config: createStore(config({ resumeLast })),
        client,
        actions: { run: () => undefined } as never,
      });
      expect(client.get().activeSessionId).toBe(session.sessionId);
      return texts() === before ? "" : texts();
    },
    /** Sends `text` and waits until its run ended. */
    async ask(text: string) {
      expect(await control.send(text)).toMatchObject({ ok: true });
      ended++;
      await eventually(() => {
        client.flush();
        const runs = Object.values(client.get().entities.runs).map((run) => run.status);
        expect(runs.length).toBeGreaterThanOrEqual(ended);
        expect(runs).not.toContain("running");
      });
      await eventually(async () => expect((await session.exit.state()).active).toBe(false));
    },
    listed: async () => (await control.library?.list()) ?? [],
    /** Whether `/quit` would erase the session. */
    erases: (id: string) => privates.erases(id),
    /** What `/quit` does in a private run. */
    erase: () => privates.erase(control),
    async close() {
      client.dispose();
      await session.close();
    },
  };
}

/** A private window in the new session it opened with, which has been sent `text` if given. */
export async function privateWindow(runtime: Runtime, text?: string) {
  const window = await open(runtime, "--private");
  await window.launch();
  if (text !== undefined) await window.ask(text);
  return window;
}
