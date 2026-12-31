import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import { withFolders, type Fixture, type Window } from "./folder-runs.fixture.ts";

// Each folder's windows share one queue view: its messages, holds, approvals and enqueue policy.
// Another folder's part stays out of sight, and acting on it reads as acting on nothing.

/** The rows of a window's queue, by text. */
async function rows(window: Window): Promise<Map<string, ControlObject>> {
  const snapshot = await window.rpc("client.queue.snapshot");
  return new Map(
    (snapshot["rows"] as ControlObject[]).map((row) => [row["text"] as string, row] as const),
  );
}

/** The session ids a window's queue shows as held. */
async function held(window: Window): Promise<unknown[]> {
  const snapshot = await window.rpc("client.queue.snapshot");
  return (snapshot["pausedSessions"] as ControlObject[]).map((identity) => identity["sessionId"]);
}

/** The error a call was answered with, without the request id. */
async function refusal(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    (answer) => ({ answered: answer }),
    (failure: unknown) =>
      (JSON.parse((failure as Error).message.replace(/^[\w.]+ failed: /u, "")) as ControlObject)[
        "error"
      ],
  );
}

/**
 * Leaves `window`'s session held: a run that waits on the model is stopped, so `queued` waits
 * behind it until someone continues.
 */
async function holdWith(f: Fixture, window: Window, queued: string): Promise<void> {
  const model = gate<void>();
  f.model.until = model.promise;
  const asked = f.model.asked;
  await window.submit(`wait ${queued}`);
  await eventually(() => expect(f.model.asked).toBe(asked + 1));
  await window.submit(queued);
  const { status: _status, ...running } = (await window.rpc("client.runtime.open"))[
    "activeStop"
  ] as ControlObject;
  await window.rpc("client.session.stop", running);
  model.resolve();
  f.model.until = undefined;
  await eventually(async () =>
    expect((await rows(window)).get(`wait ${queued}`)).toMatchObject({ state: "cancelled" }),
  );
}

function sessionOf(window: Window): unknown {
  return (window.opened["session"] as ControlObject)["id"];
}

it("one folder's single controller leaves another folder first come, first served", async () => {
  await withFolders(async ({ folders, window }) => {
    const a = await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    await a.rpc("client.queue.policy.set", { mode: "single-controller", controller: "window-a" });
    await expect(a.rpc("client.queue.snapshot")).resolves.toMatchObject({
      mode: "single-controller",
      controller: "window-a",
    });
    await expect(b.rpc("client.queue.snapshot")).resolves.toMatchObject({
      mode: "fifo",
      controller: null,
    });
    await expect(b.run("attach: from b")).resolves.toBe("completed");
    const other = await window("window-a2", folders.a);
    await expect(other.submit("attach: from another a")).rejects.toThrow(
      "only the selected queue controller may enqueue",
    );
    Object.assign(a.opened, await a.rpc("client.runtime.open"));
    await expect(a.run("attach: from a")).resolves.toBe("completed");
  });
});

function fromFolderA(pushed: unknown): boolean {
  return JSON.stringify(pushed).includes("attach: queued in a");
}

it("a window sees only its folder's messages, finished ones too, and approvals", async () => {
  await withFolders(async (f) => {
    const a = await f.window("window-a", f.folders.a);
    const b = await f.window("window-b", f.folders.b);
    const start = await b.rpc("client.queue.snapshot");
    await b.rpc("client.queue.follow", { epoch: start["epoch"], cursor: start["cursor"] });
    const model = gate<void>();
    f.model.until = model.promise;
    await a.submit("attach: running in a");
    await eventually(() => expect(f.model.asked).toBe(1));
    await a.submit("attach: queued in a");
    expect((await rows(a)).get("attach: queued in a")).toMatchObject({ state: "queued" });
    expect([...(await rows(b)).keys()]).toEqual([]);
    model.resolve();
    f.model.until = undefined;
    await eventually(async () =>
      expect((await rows(a)).get("attach: queued in a")).toMatchObject({ state: "completed" }),
    );
    await expect(a.run("read:f.txt")).resolves.toBe("completed");
    await expect(b.run("attach: in b")).resolves.toBe("completed");
    expect([...(await rows(b)).keys()]).toEqual(["attach: in b"]);
    expect((await a.rpc("client.queue.snapshot"))["approvals"]).toHaveLength(1);
    expect((await b.rpc("client.queue.snapshot"))["approvals"]).toEqual([]);
    f.keep.hold = true;
    await a.submit("read:f.txt");
    await eventually(() => expect(f.asked.size).toBe(2));
    expect((await a.rpc("client.queue.snapshot"))["waitingApprovals"]).toHaveLength(1);
    expect((await b.rpc("client.queue.snapshot"))["waitingApprovals"]).toEqual([]);
    // A queue pushed to every window, alone or inside a session snapshot, carries only the
    // receiving window's folder.
    const pushed = b.notices.map(
      (notice) =>
        JSON.parse(notice) as { rows?: unknown; snapshot?: { queue?: { rows?: unknown } } },
    );
    const queues = pushed.flatMap((params) => (params.rows === undefined ? [] : [params.rows]));
    const inSnapshots = pushed.flatMap((params) =>
      params.snapshot?.queue?.rows === undefined ? [] : [params.snapshot.queue.rows],
    );
    expect(queues.length).toBeGreaterThan(0);
    expect(inSnapshots.length).toBeGreaterThan(0);
    expect([...queues, ...inSnapshots].filter(fromFolderA)).toEqual([]);
  });
});

it("another folder's queued message reads as unknown to remove or resume, and stays queued", async () => {
  await withFolders(async (f) => {
    const a = await f.window("window-a", f.folders.a);
    const b = await f.window("window-b", f.folders.b);
    const model = gate<void>();
    f.model.until = model.promise;
    await a.submit("attach: running in a");
    await eventually(() => expect(f.model.asked).toBe(1));
    await a.submit("attach: queued in a");
    const row = (await rows(a)).get("attach: queued in a") ?? {};
    const target = { scope: row["scope"] ?? null, expectedVersion: row["version"] ?? null };
    const unknown = {
      ...target,
      scope: { ...(row["scope"] as ControlObject), submissionId: "never-sent" },
    };
    for (const method of ["client.queue.remove", "client.queue.resume"])
      expect(await refusal(b.rpc(method, target))).toEqual(await refusal(b.rpc(method, unknown)));
    expect((await rows(a)).get("attach: queued in a")).toMatchObject({ state: "queued" });
    model.resolve();
    f.model.until = undefined;
    await eventually(async () =>
      expect((await rows(a)).get("attach: queued in a")).toMatchObject({ state: "completed" }),
    );
  });
});

it("continuing lifts only the window's folder's holds, and a held folder can be continued from a new window", async () => {
  await withFolders(async (f) => {
    const a = await f.window("window-a", f.folders.a);
    const b = await f.window("window-b", f.folders.b);
    await holdWith(f, a, "attach: waiting in a");
    await holdWith(f, b, "attach: waiting in b");
    expect(await held(a)).toEqual([sessionOf(a)]);
    expect(await held(b)).toEqual([sessionOf(b)]);
    await b.rpc("client.queue.continue");
    await eventually(async () =>
      expect((await rows(b)).get("attach: waiting in b")).toMatchObject({ state: "completed" }),
    );
    expect(await held(a)).toEqual([sessionOf(a)]);
    expect((await rows(a)).get("attach: waiting in a")).toMatchObject({ state: "queued" });
    // Naming the other folder's session continues nothing there either.
    const [heldInA] = (await a.rpc("client.queue.snapshot"))["pausedSessions"] as ControlObject[];
    await b.rpc("client.queue.continue", { identity: heldInA ?? null });
    expect(await held(a)).toEqual([sessionOf(a)]);
    await a.close();
    const again = await f.window("window-a-again", f.folders.a);
    expect(await held(again)).toEqual([sessionOf(a)]);
    await again.rpc("client.queue.continue");
    await eventually(async () =>
      expect((await rows(again)).get("attach: waiting in a")).toMatchObject({
        state: "completed",
      }),
    );
    expect(await held(again)).toEqual([]);
  });
});

it("a turn whose outcome is unknown holds its session until its own folder continues it", async () => {
  await withFolders(async (f) => {
    const a = await f.window("window-a", f.folders.a);
    const b = await f.window("window-b", f.folders.b);
    await a.submit("echo:key");
    await eventually(async () =>
      expect((await rows(a)).get("echo:key")).toMatchObject({ state: "failed" }),
    );
    expect(await held(a)).toEqual([sessionOf(a)]);
    await a.submit("attach: after it");
    await b.rpc("client.queue.continue");
    expect(await held(a)).toEqual([sessionOf(a)]);
    expect((await rows(a)).get("attach: after it")).toMatchObject({ state: "queued" });
    await a.rpc("client.queue.continue");
    await eventually(async () =>
      expect((await rows(a)).get("attach: after it")).toMatchObject({ state: "failed" }),
    );
    // Continuing is the person's answer to the unknown outcome: the next message reports the
    // session's real state instead of being cut off again.
    const transcript = (await a.rpc("client.runtime.open"))["transcript"] as ControlObject[];
    expect(transcript.at(-1)).toMatchObject({ title: "session cannot continue" });
    expect(await held(a)).toEqual([]);
  });
});

it("a selection taken in one folder is stale in another", async () => {
  await withFolders(async ({ folders, window }) => {
    const a = await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    const submit = (revision: ControlValue) =>
      a.rpc("client.session.submit", {
        sequenceId: `stale-${JSON.stringify(revision)}`,
        payload: { text: "attach: x" },
        selectionRevision: revision,
      });
    const token = b.opened["selectionRevision"];
    if (typeof token !== "string") throw new Error("window b was offered no selection");
    const stale = await submit(token);
    expect(stale).toEqual(await submit("never-offered"));
    expect(stale["status"]).not.toBe("admitted");
  });
});

it("a private session stays one when its queued run is resumed after a restart", async () => {
  await withFolders(async (f) => {
    const hidden = await f.window("hidden", f.folders.a);
    await hidden.rpc("client.window.policy.set", { privateSessions: true });
    const profileId = (hidden.opened["profile"] as ControlObject)["id"] as string;
    const created = await hidden.rpc("client.session.create", { profileId });
    Object.assign(hidden.opened, await hidden.rpc("client.runtime.open"));
    const id = (created["session"] as ControlObject)["id"];
    await holdWith(f, hidden, "attach: a secret");
    await f.restart(f.folders.a);
    // The window that sent it finds it again; another does not see it.
    const other = await f.window("other", f.folders.a);
    expect([...(await rows(other)).keys()]).toEqual([]);
    const back = await f.window("hidden", f.folders.a);
    const queued = (await rows(back)).get("attach: a secret");
    await back.rpc("client.queue.resume", {
      scope: queued?.["scope"] ?? null,
      expectedVersion: queued?.["version"] ?? null,
    });
    await eventually(() => expect(f.results.join("")).toContain("a secret"));
    // Opened by name in one window, it is still not where the next one starts.
    await eventually(() => other.rpc("client.session.open", { sessionId: id ?? null }));
    expect(sessionOf(await f.window("third", f.folders.a))).not.toBe(id);
  });
});
