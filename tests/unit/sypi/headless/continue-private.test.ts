import { join } from "node:path";
import { expect, it } from "vitest";
import { resolveOverrides } from "../../../../apps/sypi/src/cli/overrides.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import {
  resumeLastSession,
  resumeRequested,
} from "../../../../apps/sypi/src/features/session-commands/resume-last.ts";
import { parseHeadless } from "../../../../apps/sypi/src/headless/args.ts";
import { openRuntime, runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { io, start } from "./harness.ts";

type Runtime = Awaited<ReturnType<typeof start>>;

const NONE = "no earlier session in this workspace to continue";
const ONLY_PRIVATE = `${NONE}; private sessions are left out`;
const envOf = (runtime: Runtime) => ({ SYPI_HOME: join(runtime.root, "home") });
const argvOf = (runtime: Runtime, flags: string[]) => [
  "--print",
  "--json",
  "hi",
  "--connect",
  runtime.stateDirectory,
  "--workspace",
  runtime.workspace,
  ...flags,
];

async function print(runtime: Runtime, ...flags: string[]) {
  const streams = io();
  const code = await runHeadless(argvOf(runtime, flags), streams, envOf(runtime));
  return {
    exit: code,
    ...(JSON.parse(streams.out) as { sessionId?: string; error: string | null }),
  };
}

/** A window on the runtime, opened with `flags`. */
async function open(runtime: Runtime, ...flags: string[]) {
  const client = createClientStore();
  const options = parseHeadless(argvOf(runtime, flags));
  const settings = resolveOverrides(SETTINGS, options.overrides);
  const session = await openRuntime({ ...options, settings }, envOf(runtime), client);
  return {
    session,
    /** Settles once `count` runs were seen here and all of them ended. */
    ended: (count = 1) =>
      eventually(() => {
        client.flush();
        const states = Object.values(client.get().entities.runs).map((run) => run.status);
        expect(states.length).toBeGreaterThanOrEqual(count);
        expect(states).not.toContain("running");
      }),
    close: async () => {
      client.dispose();
      await session.close();
    },
  };
}

/** A window of a private run in a new session, which has been sent `text` if given. */
async function privateWindow(runtime: Runtime, text?: string) {
  const window = await open(runtime, "--private");
  const fresh = await window.session.control.newSession?.();
  if (fresh?.ok !== true) throw new Error("no private session");
  const { sessionId } = fresh;
  if (text === undefined) return { ...window, sessionId };
  const asked = runtime.bodies.length;
  expect(await window.session.control.send(text)).toMatchObject({ ok: true });
  await eventually(() => expect(runtime.bodies.length).toBeGreaterThan(asked));
  return { ...window, sessionId };
}

/** What a second window opens with `--continue`, and with `launch.resumeLast` on. */
async function continued(
  runtime: Runtime,
  how: "--continue" | "launch.resumeLast",
  ...flags: string[]
) {
  const window = await open(runtime, ...flags);
  const where = { home: envOf(runtime).SYPI_HOME, workspace: runtime.workspace };
  const problems: string[] = [];
  const report = (problem: string) => void problems.push(problem);
  const sessionId =
    how === "--continue"
      ? await resumeRequested(window.session, where, { kind: "last" }, report)
      : await resumeLastSession(
          window.session,
          where,
          createStore(testConfig({ launch: { resumeLast: true } })),
          { report },
        );
  return { ...window, sessionId, problems };
}

/** The real sessions, as if those in `folderless` had recorded no folder. */
const listing =
  (folderless: readonly (string | undefined)[]): typeof openRuntime =>
  async (...args) => {
    const session = await openRuntime(...args);
    const { library } = session.control;
    if (library === undefined) throw new Error("no library");
    const list = library.list.bind(library);
    library.list = async () =>
      (await list()).map(({ workspace, ...row }) =>
        workspace === undefined || folderless.includes(row.id) ? row : { ...row, workspace },
      );
    return session;
  };

const ways = ["--continue", "launch.resumeLast"] as const;

it.each(ways)(
  "%s passes over a private session open in another window, which can still erase it",
  async (how) => {
    const runtime = await start();
    const ordinary = await print(runtime);
    const hidden = await privateWindow(runtime, "a secret");
    await hidden.ended();
    const second = await continued(runtime, how);
    expect(second.sessionId).toBe(ordinary.sessionId);
    expect(second.problems).toEqual([]);
    expect(await hidden.session.erasePrivate?.()).toMatchObject({ kept: false });
    await second.close();
    await hidden.close();
  },
);

it.each(ways)(
  "%s starts a new session when the only one is private and still at work",
  async (how) => {
    const runtime = await start();
    const hidden = await privateWindow(runtime, "hang forever");
    const second = await continued(runtime, how);
    expect(second.sessionId).toBe(second.session.sessionId);
    expect(second.sessionId).not.toBe(hidden.sessionId);
    expect(second.problems).toEqual(how === "--continue" ? [ONLY_PRIVATE] : []);
    await hidden.session.control.stop();
    await hidden.ended();
    expect(await hidden.session.erasePrivate?.()).toMatchObject({ kept: false });
    await second.close();
    await hidden.close();
  },
);

it.each(ways)("%s passes over a private session left behind by a crash", async (how) => {
  const before = await start();
  const ordinary = await print(before);
  const hidden = await privateWindow(before, "a secret");
  await hidden.ended();
  await hidden.close(); // without erasing, as a killed window
  await before.die();
  const runtime = await start({ root: before.root });
  const window = await continued(runtime, how);
  expect(window.sessionId).toBe(ordinary.sessionId);
  expect(window.problems).toEqual([]);
  await window.close();
});

it.each(ways)("%s leaves a private window alone that has sent nothing yet", async (how) => {
  const runtime = await start();
  const hidden = await privateWindow(runtime);
  const second = await continued(runtime, how);
  expect(second.sessionId).toBe(second.session.sessionId);
  expect(second.sessionId).not.toBe(hidden.sessionId);
  expect(second.problems).toEqual(how === "--continue" ? [NONE] : []);
  expect(await second.session.control.library?.list()).toEqual([]);
  await second.session.control.send("an ordinary question");
  await second.ended();
  await hidden.session.control.send("a secret");
  await hidden.ended();
  expect(await hidden.session.erasePrivate?.()).toMatchObject({ kept: false });
  const saved = await second.session.control.library?.list();
  expect(saved?.map((session) => session.id)).toEqual([second.sessionId]);
  await second.close();
  await hidden.close();
});

it("a private --continue erases the session it started, never the one it continued", async () => {
  const before = await start();
  const ordinary = await print(before);
  const hidden = await privateWindow(before, "a secret");
  await hidden.ended();
  await hidden.close(); // without erasing, as a killed window
  await before.die();
  const runtime = await start({ root: before.root });
  const window = await continued(runtime, "--continue", "--private");
  expect(window.sessionId).toBe(ordinary.sessionId);
  expect(await window.session.erasePrivate?.()).toBeUndefined();
  await window.close();

  const empty = await start();
  const alone = await continued(empty, "--continue", "--private");
  expect(alone.problems).toEqual([NONE]);
  await alone.session.control.send("a secret");
  await alone.ended();
  expect(await alone.session.erasePrivate?.()).toMatchObject({ kept: false });
  expect(await alone.session.control.library?.list()).toEqual([]);
  await alone.close();
});

it("--print --continue takes a session with no recorded folder, as a helper agent's, only when none has one", async () => {
  const runtime = await start();
  const older = await print(runtime);
  const newer = await print(runtime);
  const resume = async (folderless: readonly (string | undefined)[]) => {
    const streams = io();
    const argv = argvOf(runtime, ["--continue"]);
    expect(await runHeadless(argv, streams, envOf(runtime), listing(folderless))).toBe(0);
    return (JSON.parse(streams.out) as { sessionId: string }).sessionId;
  };
  expect(await resume([older.sessionId, newer.sessionId])).toBe(newer.sessionId);
  expect(await resume([newer.sessionId])).toBe(older.sessionId);
});

it("--print --continue passes over a private session, and says so when there is no other", async () => {
  const runtime = await start();
  const hidden = await privateWindow(runtime, "a secret");
  await hidden.ended();
  expect(await print(runtime, "--continue")).toMatchObject({
    exit: 1,
    error: "no earlier session to continue; private sessions are left out",
  });
  const ordinary = await print(runtime);
  await hidden.session.control.send("another secret");
  await hidden.ended(2);
  expect(await print(runtime, "--continue")).toMatchObject({
    exit: 0,
    sessionId: ordinary.sessionId,
  });
  await hidden.close();
});
