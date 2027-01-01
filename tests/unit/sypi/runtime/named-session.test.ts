import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { privateSessions } from "../../../../apps/sypi/src/features/private/session.ts";
import { restartAction } from "../../../../apps/sypi/src/features/quit/restart.ts";
import { exitResumeHint } from "../../../../apps/sypi/src/features/quit/resume-hint.ts";
import { resumeRequested } from "../../../../apps/sypi/src/features/session-commands/resume-last.ts";
import { namedSession, parseArguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import { openIn, openNamed } from "../../../../apps/sypi/src/runtime/named-session.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import type { ClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { PrivateRuntimeRpcError } from "../../../../packages/client/src/remote-profile-peer/wire.ts";
import { eventually } from "../../../helpers/eventually.ts";
import {
  cleanup,
  connectTo,
  guest,
  newClient,
  root,
  state,
  theirRuntime,
  workspace,
} from "./connect-only-fixture.ts";
import { textsOf } from "./offline-runtime-fixture.ts";
import { relay, saved, scene } from "./reconnect-fixture.ts";

const shown = (client: ClientStore) =>
  textsOf(client, client.get().activeSessionId ?? "").join("\n");

/** A guest window with a session of its own, in which `text` was sent and answered. */
async function working(client: ClientStore, text: string, at = state) {
  const window = await guest(client, workspace, [], undefined, at);
  const fresh = await window.control.newSession?.({ leaveRunning: true });
  if (fresh?.ok !== true) throw new Error("no session");
  client.switchSession(fresh.sessionId);
  expect(await window.control.send(text)).toMatchObject({ ok: true });
  await eventually(() => expect(shown(client)).toContain("answer"));
  await eventually(async () => expect((await window.exit.state()).active).toBe(false));
  return { window, id: fresh.sessionId };
}

const served = (sessionId: string) =>
  ({ runtime: { profile: { id: "p" }, projection: { identity: { sessionId } } } }) as never;
const refused = (code: number) => () => Promise.reject(new PrivateRuntimeRpcError("refused", code));
const gone = refused(-32004);
const unknown = refused(-32601);

describe("a window that names its session", () => {
  it.each([
    { runtime: "does not know the request", open: unknown, starts: 0, says: "was not opened" },
    {
      runtime: "still has it saved",
      open: gone,
      saved: true,
      starts: 0,
      says: "it is still saved",
    },
    {
      runtime: "serves another session",
      open: () => Promise.resolve(served("other")),
      starts: 0,
      says: "another session",
    },
    {
      runtime: "lost it and cannot start one",
      open: gone,
      create: unknown,
      starts: 1,
      says: "refused",
    },
    { runtime: "lost it and serves another", open: gone, starts: 1, says: "another session" },
    {
      runtime: "cannot start a private one",
      open: gone,
      mark: unknown,
      private: true,
      starts: 0,
      says: "cannot start a private",
    },
  ])("is not opened when the runtime $runtime", async (row) => {
    const createSession = vi.fn<() => Promise<never>>(
      row.create ?? (() => Promise.resolve(served("fresh"))),
    );
    const opening = openNamed(
      {
        peer: {
          openWorkspace: () => Promise.resolve(served("other")),
          openSession: row.open,
          getSessionMetadata: () => Promise.resolve(row.saved === true ? ({} as never) : null),
          createSession,
        },
        request: row.mark ?? (() => Promise.resolve({})),
        read: () => Promise.resolve([served("other")]),
      },
      "/w",
      { id: "mine", private: row.private === true, started: () => undefined },
    );
    await expect(opening).rejects.toThrow(row.says);
    expect(createSession).toHaveBeenCalledTimes(row.starts);
  });

  it("sends nothing and keeps the draft when an older runtime cannot open it", async () => {
    const runtime = await scene();
    const a = await runtime.window();
    await a.ask("first of A");
    const b = await runtime.window();
    await b.ask("first of B");
    a.client.setDraft(a.id, "not sent yet");
    a.line.lacks("client.session.open");
    a.line.cut();
    await eventually(() => expect(a.texts()).toContain("Could not reconnect"));
    expect(await a.control.send("into the void")).toMatchObject({ ok: false });
    expect(runtime.requests).toHaveLength(2);
    expect(a.client.get().activeSessionId).toBe(a.id);
    expect(a.client.get().ui[a.id]?.draft).toBe("not sent yet");
    expect(a.texts()).not.toContain("first of B");
    // An answer is shown before its entry is saved.
    await eventually(async () =>
      expect(await saved(b.control)).toEqual({ [a.id]: "2", [b.id]: "2" }),
    );
  });

  it("returns to it when a move to another folder fails", async () => {
    const runtime = await theirRuntime();
    const client = newClient();
    const a = await working(client, "first of A");
    const b = await working(newClient(), "first of B");
    const switched = withWorkspaceSwitch({
      initial: a.window,
      open: (to, id) => guest(client, to, [], privateSessions(() => false).named(id)),
      released: () => Promise.resolve(),
      notices: client,
    });
    cleanup.push(() => switched.close());
    const moved = await switched.control.changeDirectory?.(join(root, "missing"));
    expect(moved).toMatchObject({ ok: false, reason: expect.stringContaining("unavailable") });
    expect(switched.sessionId).toBe(a.id);
    expect(await switched.control.send("second of A")).toMatchObject({ ok: true });
    await eventually(() => expect(shown(client)).toContain("answer 3"));
    expect(runtime.requests.at(-1)).toContain("first of A");
    await eventually(async () =>
      expect(await saved(b.window.control)).toEqual({ [a.id]: "4", [b.id]: "2" }),
    );
  });

  it("is given back to each of several guests of one runtime (--connect)", async () => {
    const runtime = await theirRuntime();
    const near = join(root, "near");
    mkdirSync(near, { mode: 0o700 });
    copyFileSync(join(state, "runtime-user.token"), join(near, "runtime-user.token"));
    const line = await relay(join(near, "runtime.sock"), join(state, "runtime.sock"));
    const guests: {
      name: string;
      client: ClientStore;
      id: string;
      switched: ReturnType<typeof withWorkspaceSwitch>;
    }[] = [];
    for (const name of ["A", "B", "C"]) {
      const client = newClient();
      const { window, id } = await working(client, `first of ${name}`, near);
      const switched = withWorkspaceSwitch({
        initial: window,
        open: (to, sessionId) =>
          guest(client, to, [], privateSessions(() => false).named(sessionId), near),
        released: () => Promise.resolve(),
        notices: client,
      });
      cleanup.push(() => switched.close());
      guests.push({ name, client, id, switched });
    }
    line.cut();
    expect(guests).toHaveLength(3);
    for (const { client } of guests)
      await eventually(() => expect(shown(client)).toContain("Reconnected"));
    let answers = guests.length;
    for (const { name, client, id, switched } of guests) {
      expect(switched.sessionId).toBe(id);
      expect(await switched.control.send("again")).toMatchObject({ ok: true });
      const answer = `answer ${++answers}`;
      await eventually(() => expect(shown(client)).toContain(answer));
      expect(runtime.requests.at(-1)).toContain(`first of ${name}`);
    }
  });

  it("opens in it after /restart while another window's run goes on", async () => {
    const runtime = await theirRuntime();
    const a = await working(newClient(), "first of A");
    const b = await working(newClient(), "first of B");
    await a.window.close();
    const release = runtime.hold();
    expect(await b.window.control.send("a long one")).toMatchObject({ ok: true });
    await eventually(() => expect(runtime.requests).toHaveLength(3));
    const problems: string[] = [];
    const client = newClient();
    const again = await guest(client, workspace, [], privateSessions(() => false).named(a.id));
    const request = { kind: "id", id: a.id } as const;
    expect(
      await resumeRequested(again, { home: root, workspace }, request, (text) =>
        problems.push(text),
      ),
    ).toBe(a.id);
    expect(problems).toEqual([]);
    release();
  });

  it("is not replaced by a new one while it is saved in another folder", async () => {
    await theirRuntime();
    const a = await working(newClient(), "first of A");
    const other = join(root, "other");
    mkdirSync(other);
    const named = privateSessions(() => false).named(a.id);
    await expect(guest(newClient(), other, [], named)).rejects.toThrow(
      `session ${a.id} was not opened: it is still saved`,
    );
  });

  it("gets a new one and is told so when the command line names one that is gone", async () => {
    await theirRuntime();
    const b = await working(newClient(), "first of B");
    const problems: string[] = [];
    const window = await guest(newClient(), workspace, [], privateSessions(() => false).named("x"));
    const opened = await resumeRequested(
      window,
      { home: root, workspace },
      { kind: "id", id: "x" },
      (text) => problems.push(text),
    );
    expect(opened).toBe(window.sessionId);
    expect(opened).not.toBe(b.id);
    expect(problems).toEqual(['no session "x" to continue']);
  });
});

it("a private window does not open when it can start no session of its own", async () => {
  const read = vi.fn<() => Promise<[never]>>(() => Promise.resolve([served("ordinary")]));
  const opening = openIn(
    {
      connection: { features: ["picks-ordinary-sessions"] },
      peer: {
        openWorkspace: () => Promise.resolve(served("ordinary")),
        openSession: () => Promise.resolve(served("ordinary")),
        getSessionMetadata: () => Promise.resolve(null),
        createSession: () => Promise.reject(new Error("the disk is full")),
      },
      request: () => Promise.resolve({}),
      read,
    },
    "/w",
    privateSessions(() => true).named(undefined),
  );
  await expect(opening).rejects.toThrow("nothing was sent: the disk is full");
  expect(read).not.toHaveBeenCalled();
});

it("a private window that moves to another folder has a session of its own there and erases both", async () => {
  await theirRuntime();
  const other = join(root, "other");
  mkdirSync(other);
  const plain = await working(newClient(), "ordinary");
  const there = await guest(newClient(), other);
  const client = newClient();
  const privates = privateSessions(() => true);
  const open = (to: string, id?: string) => guest(client, to, [], privates.named(id));
  const window = withWorkspaceSwitch({
    initial: await open(workspace),
    open,
    released: () => Promise.resolve(),
    notices: client,
  });
  const control = privates.track(window.control, window);
  expect(await control.send("a secret")).toMatchObject({ ok: true });
  await eventually(async () => expect((await window.exit.state()).active).toBe(false));
  const first = window.sessionId;
  expect(await control.changeDirectory?.(other)).toMatchObject({ ok: true });
  expect([first, there.sessionId, plain.id]).not.toContain(window.sessionId);
  expect(await privates.erase(control)).toMatchObject({
    kept: false,
    message: expect.stringContaining("its messages are deleted"),
  });
  const again = await guest(newClient());
  expect((await again.control.library?.list())?.map((row) => row.id)).toEqual([plain.id]);
});

it("/restart after a move to another folder opens the same session there", async () => {
  await theirRuntime();
  const other = join(root, "other");
  mkdirSync(other);
  const client = newClient();
  const window = withWorkspaceSwitch({
    initial: await guest(client),
    open: (to, id) => guest(client, to, [], privateSessions(() => false).named(id)),
    released: () => Promise.resolve(),
    notices: client,
  });
  cleanup.push(() => window.close());
  expect(await window.control.changeDirectory?.(other)).toMatchObject({ ok: true });
  client.switchSession(window.sessionId);
  expect(await window.control.send("asked there")).toMatchObject({ ok: true });
  await eventually(() => expect(shown(client)).toContain("answer 1"));
  const request: { argv?: readonly string[] } = {};
  const args = { ...connectTo(state), overrides: [] };
  restartAction(args, window, client, request, () => undefined).run();
  const next = parseArguments(request.argv ?? [], {});
  expect(next.workspace).toBe(other);
  const named = privateSessions(() => false).named(namedSession(next));
  expect((await guest(newClient(), next.workspace, [], named)).sessionId).toBe(window.sessionId);
  const config = createStore(testConfig());
  expect(exitResumeHint({ client, config, served: window, args: next })).toContain(
    `--continue=${window.sessionId} --workspace ${other}`,
  );
});

it("/restart does not name a private session, which is erased on the way out", async () => {
  await theirRuntime();
  const client = newClient();
  const window = await guest(client);
  const privates = privateSessions(() => true);
  const fresh = await privates.track(window.control, window).newSession?.();
  if (fresh?.ok !== true) throw new Error("no session");
  client.switchSession(fresh.sessionId);
  const args = { ...connectTo(state), overrides: [] };
  const request: { argv?: readonly string[] } = {};
  restartAction(args, window, client, request, () => undefined, privates).run();
  expect(request.argv?.some((word) => word.startsWith("--continue"))).toBe(false);
});

describe("a runtime from before it kept windows out of private sessions", () => {
  const older = async (...lacks: string[]) => {
    const runtime = await theirRuntime();
    const last = await working(newClient(), "maybe a secret");
    const near = join(root, "near");
    mkdirSync(near, { mode: 0o700 });
    copyFileSync(join(state, "runtime-user.token"), join(near, "runtime-user.token"));
    const line = await relay(join(near, "runtime.sock"), join(state, "runtime.sock"));
    line.lacks("picks-ordinary-sessions", ...lacks);
    return { runtime, last, near };
  };

  it("has its pick replaced by a new session, unseen", async () => {
    const { last, near } = await older();
    const client = newClient();
    const window = await guest(client, workspace, [], undefined, near);
    expect(window.olderRuntime).toBe(true);
    expect(window.sessionId).not.toBe(last.id);
    expect(JSON.stringify(client.get().entities)).not.toContain("a secret");
  });

  it("opens no window when it cannot start a session, and the reason names the one it picked", async () => {
    const { runtime, last, near } = await older("client.session.create");
    await expect(guest(newClient(), workspace, [], undefined, near)).rejects.toThrow(
      `It opened session ${last.id}, which may be private`,
    );
    expect(runtime.requests).toHaveLength(1);
  });
});
