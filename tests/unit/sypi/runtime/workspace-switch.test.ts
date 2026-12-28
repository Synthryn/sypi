import { describe, expect, it } from "vitest";
import type { RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import type { ControlResult, RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { withWorkspaceSwitch } from "../../../../apps/sypi/src/runtime/workspace-switch.ts";
import { createSubscriptionSource } from "../../../../apps/sypi/src/runtime/subscription.ts";
import { createQueueSource } from "../../../../apps/sypi/src/runtime/queue.ts";
import { noWorkQuit } from "../../../../apps/sypi/src/runtime/quit.ts";
import { createSubagentSource } from "../../../../apps/sypi/src/runtime/subagents.ts";
import { unavailableMemory } from "../../../../apps/sypi/src/runtime/memory.ts";
import { unavailableMcp } from "../../../../apps/sypi/src/runtime/mcp.ts";
import { unavailableExtensions } from "../../../../apps/sypi/src/runtime/extensions.ts";
import { unavailableSkills } from "../../../../apps/sypi/src/runtime/skill-settings.ts";
import { unavailableModels } from "../../../../apps/sypi/src/runtime/models.ts";
import { unavailableDestinations } from "../../../../apps/sypi/src/runtime/destinations.ts";
import { unavailableGrants } from "../../../../apps/sypi/src/runtime/grants.ts";
import { unavailableProfileEditor } from "../../../../apps/sypi/src/runtime/profile-editor.ts";
import type { SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { watchEvents } from "../../../../apps/sypi/src/features/notifications/watch.ts";
import type { Notice } from "../../../../apps/sypi/src/features/notifications/notifier.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { queueOf, queuedRow } from "../testing/queue.ts";
import { unavailableTransfer } from "../../../../apps/sypi/src/runtime/profile-transfer.ts";

const pause = (key: string) => ({ key }) as never;

/** A session that remembers how it was used; `detachResult` decides whether it lets go. */
function fakeSession(workspace: string, sessionId: string) {
  const sent: string[] = [];
  const listeners = new Set<() => void>();
  const log = { sent, closed: false, detached: false, detachResult: { ok: true } as ControlResult };
  const control: RuntimeControl = {
    send: (text) => {
      sent.push(text);
      return Promise.resolve({ ok: true });
    },
    stop: () => Promise.resolve({ ok: true }),
    approve: () => Promise.resolve({ ok: true }),
    shell: () => Promise.resolve({ ok: true }),
    onContextChanged: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const session: RuntimeSession = {
    status: { profile: `profile of ${workspace}`, workspace },
    sessionId,
    control,
    subscription: createSubscriptionSource(),
    subagents: createSubagentSource(),
    queue: createQueueSource(undefined, undefined, undefined, { clientId: "me" }),
    exit: noWorkQuit(),
    memory: unavailableMemory(),
    mcp: unavailableMcp(),
    extensions: unavailableExtensions(),
    skills: () => unavailableSkills(),
    models: unavailableModels(),
    admin: {
      editor: unavailableProfileEditor(),
      grants: unavailableGrants(),
      destinations: unavailableDestinations(),
      transfer: unavailableTransfer(),
    },
    setPolicy: () => Promise.resolve({ ok: true }),
    detach: () => {
      log.detached = log.detachResult.ok;
      return Promise.resolve(log.detachResult);
    },
    close: () => {
      log.closed = true;
      return Promise.resolve();
    },
  };
  return { session, log, notify: () => listeners.forEach((listener) => listener()) };
}

function setup(failOpen?: string, prepare?: (session: RuntimeSession) => RuntimeSession) {
  const first = fakeSession("/a", "sa");
  const opened: string[] = [];
  const made = new Map<string, ReturnType<typeof fakeSession>>();
  let released = 0;
  const switched = withWorkspaceSwitch({
    initial: first.session,
    open: (workspace) => {
      opened.push(workspace);
      if (workspace === failOpen) return Promise.reject(new Error(`cannot open ${workspace}`));
      const next = fakeSession(workspace, `s-${workspace}`);
      made.set(workspace, next);
      return Promise.resolve(prepare?.(next.session) ?? next.session);
    },
    released: () => {
      released += 1;
      return Promise.resolve();
    },
  });
  return { first, switched, opened, made, released: () => released };
}

/** A row this window ("me") sent. */
function mine(state: "running" | "failed") {
  const row = queuedRow(0, state);
  return { ...row, scope: { ...row.scope, clientId: "me" } };
}

describe("withWorkspaceSwitch", () => {
  it("tells a listener each time a different runtime attaches, and drops a stopped one", async () => {
    const t = setup();
    let attached = 0;
    const stop = t.switched.onAttach?.(() => (attached += 1));
    await t.switched.control.changeDirectory?.("/b");
    expect(attached).toBe(1);
    stop?.();
    await t.switched.control.changeDirectory?.("/a");
    expect(attached).toBe(1);
  });

  it("tells an editor listener when a save succeeds, and not when the runtime refuses it", async () => {
    const t = setup();
    let changes = 0;
    t.switched.admin.editor.onChanged?.(() => (changes += 1));
    expect(await t.switched.admin.editor.save("p")).toMatchObject({ ok: false });
    expect(changes).toBe(0);
    Object.assign(t.first.session.admin.editor, { save: () => Promise.resolve({ ok: true }) });
    await t.switched.admin.editor.save("p");
    expect(changes).toBe(1);
  });

  it("sends later messages to the runtime of the new directory and reports its status and session", async () => {
    const t = setup();
    const result = await t.switched.control.changeDirectory?.("/b");
    expect(result).toEqual({
      ok: true,
      workspace: "/b",
      profile: "profile of /b",
      sessionId: "s-/b",
    });
    await t.switched.control.send("hello");
    expect(t.made.get("/b")?.log.sent).toEqual(["hello"]);
    expect(t.first.log.sent).toEqual([]);
    expect(t.switched.status.workspace).toBe("/b");
    expect(t.released()).toBe(1);
  });

  it("leaves the old runtime before opening the new one, and refuses while it is busy", async () => {
    const t = setup();
    t.first.log.detachResult = { ok: false, reason: "a run is active or queued" };
    expect(await t.switched.control.changeDirectory?.("/b")).toEqual({
      ok: false,
      reason: "a run is active or queued",
    });
    expect(t.opened).toEqual([]);
    expect(t.switched.status.workspace).toBe("/a");
    await t.switched.control.send("still here");
    expect(t.first.log.sent).toEqual(["still here"]);
  });

  it("keeps the current runtime when the new directory is not admitted", async () => {
    const first = fakeSession("/a", "sa");
    const opened: string[] = [];
    const switched = withWorkspaceSwitch({
      initial: first.session,
      open: (workspace) => {
        opened.push(workspace);
        return Promise.reject(new Error("cannot open"));
      },
      admit: () => Promise.reject(new Error("not trusted")),
      released: () => Promise.resolve(),
    });
    expect(await switched.control.changeDirectory?.("/b")).toEqual({
      ok: false,
      reason: "not trusted",
    });
    expect(opened).toEqual([]);
    expect(first.log.detached).toBe(false);
    await switched.control.send("still here");
    expect(first.log.sent).toEqual(["still here"]);
  });

  it("reopens the previous directory when the new one cannot be opened", async () => {
    const t = setup("/bad");
    const result = await t.switched.control.changeDirectory?.("/bad");
    expect(result).toEqual({ ok: false, reason: "cannot open /bad" });
    expect(t.opened).toEqual(["/bad", "/a"]);
    expect(t.switched.status.workspace).toBe("/a");
    await t.switched.control.send("hi");
    expect(t.made.get("/a")?.log.sent).toEqual(["hi"]);
  });

  it("says so when even the previous directory cannot be reopened", async () => {
    const first = fakeSession("/a", "sa");
    const switched = withWorkspaceSwitch({
      initial: first.session,
      open: () => Promise.reject(new Error("socket gone")),
      released: () => Promise.resolve(),
    });
    const result = await switched.control.changeDirectory?.("/b");
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain("/a could not be reopened");
  });

  it("keeps context listeners across a move, tells them to re-read, and drops the old runtime's", async () => {
    const t = setup();
    let notices = 0;
    t.switched.control.onContextChanged?.(() => (notices += 1));
    t.first.notify();
    expect(notices).toBe(1);
    await t.switched.control.changeDirectory?.("/b");
    expect(notices).toBe(2);
    t.first.notify();
    expect(notices).toBe(2);
    t.made.get("/b")?.notify();
    expect(notices).toBe(3);
  });

  it("closes the runtime it currently holds", async () => {
    const t = setup();
    await t.switched.control.changeDirectory?.("/b");
    await t.switched.close();
    expect(t.made.get("/b")?.log.closed).toBe(true);
  });

  it("shows the pauses of the runtime it moved to, and resumes through that runtime", async () => {
    const t = setup();
    t.first.session.subscription.pauses.set([pause("a")]);
    expect(t.switched.subscription.pauses.get()).toEqual([pause("a")]);
    await t.switched.control.changeDirectory?.("/b");
    expect(t.switched.subscription.pauses.get()).toEqual([]);
    t.made.get("/b")?.session.subscription.pauses.set([pause("b")]);
    expect(t.switched.subscription.pauses.get()).toEqual([pause("b")]);
    t.first.session.subscription.pauses.set([pause("stale")]);
    expect(t.switched.subscription.pauses.get()).toEqual([pause("b")]);
  });

  it("shows at once what other sessions wait on in the runtime it moved to", async () => {
    const waiting = [{ sessionId: "other" }] as never;
    const t = setup(undefined, (session) => ({
      ...session,
      queue: {
        ...session.queue,
        outside: createStore<ReturnType<RuntimeSession["queue"]["outside"]["get"]>>(waiting),
      },
    }));
    await t.switched.control.changeDirectory?.("/b");
    expect(t.switched.queue.outside.get()).toBe(waiting);
  });

  it("tells of this window's run ending in the runtime it moved to, and no longer the old one's", async () => {
    const t = setup();
    const sent: Notice[] = [];
    watchEvents({
      client: createClientStore({ schedule: () => () => undefined }),
      app: createAppStore({ themeId: "x", runtime: undefined }),
      config: createStore<SypiConfig>(testConfig({})),
      outside: t.switched.queue.outside,
      send: (notice) => void sent.push(notice),
    });
    t.first.session.queue.follow(queueOf([mine("running")], 1));
    await t.switched.control.changeDirectory?.("/b");
    t.first.session.queue.follow(queueOf([mine("failed")], 2));
    expect(sent).toEqual([]);
    const moved = t.made.get("/b")?.session.queue;
    moved?.follow(queueOf([mine("running")], 1));
    moved?.follow(queueOf([mine("failed")], 2));
    expect(sent.map((notice) => notice.event)).toEqual(["error"]);
  });
});
