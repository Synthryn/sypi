import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import { withFolders, type Fixture, type Window } from "./folder-runs.fixture.ts";

// Only the windows of a private session know of its queue. To every other window it reads as if
// there were none: no text, no count, no id.

const SECRET = "attach: a secret";
const sessionOf = (window: Window) => (window.opened["session"] as ControlObject)["id"] as string;
const everything = { ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" } as const;

async function rows(window: Window): Promise<Map<string, ControlObject>> {
  const snapshot = await window.rpc("client.queue.snapshot");
  return new Map(
    (snapshot["rows"] as ControlObject[]).map((row) => [row["text"] as string, row] as const),
  );
}

async function follow(window: Window): Promise<void> {
  const { epoch, cursor } = await window.rpc("client.queue.snapshot");
  await window.rpc("client.queue.follow", { epoch: epoch ?? null, cursor: cursor ?? null });
}

const refused = (call: Promise<unknown>) =>
  call.then(
    () => "answered",
    (failure: unknown) => (failure as Error).message.replaceAll(/"f-\d+"/gu, '"id"'),
  );

/** A window in a private session of its own. */
async function privateWindow(f: Fixture, folder: string): Promise<Window> {
  const window = await f.window("hidden", folder);
  await window.rpc("client.window.policy.set", { privateSessions: true });
  const profileId = (window.opened["profile"] as ControlObject)["id"] as string;
  await window.rpc("client.session.create", { profileId });
  Object.assign(window.opened, await window.rpc("client.runtime.open"));
  return window;
}

/** Leaves the private window with a turn at the model and `SECRET` waiting behind it. */
async function atWork(f: Fixture, hidden: Window) {
  const model = gate<void>();
  f.model.until = model.promise;
  const { asked } = f.model;
  await hidden.submit("attach: a first secret");
  await eventually(() => expect(f.model.asked).toBe(asked + 1));
  await hidden.submit(SECRET);
  return () => {
    f.model.until = undefined;
    model.resolve();
  };
}

const target = (row: ControlObject | undefined) => ({
  scope: row?.["scope"] ?? null,
  expectedVersion: row?.["version"] ?? null,
});

it("another window of the folder is never told of a private session's queue", async () => {
  await withFolders(async (f) => {
    const other = await f.window("other", f.folders.a);
    await other.run("attach: ordinary");
    const hidden = await privateWindow(f, f.folders.a);
    await follow(other);
    other.notices.length = 0;
    const goOn = await atWork(f, hidden);
    const waiting = (await rows(hidden)).get(SECRET);
    expect(waiting).toMatchObject({ state: "queued" });

    expect([...(await rows(other)).keys()]).toEqual(["attach: ordinary"]);
    expect((await other.rpc("client.runtime.open"))["activeStop"]).toBeUndefined();
    expect(await other.rpc("client.runtime.quitState")).toMatchObject({ active: false });
    expect(await hidden.rpc("client.runtime.quitState")).toMatchObject({ active: true });
    const lists = [
      await other.rpc("client.session.catalog.page", { query: everything }),
      await other.rpc("client.session.recorded.page"),
      await other.rpc("client.session.recorded.summaries.page"),
      await other.rpc("client.session.recorded.filtered.page", {
        filter: { profileId: null, recovery: "pending" },
      }),
    ];
    expect(JSON.stringify(lists)).not.toContain(sessionOf(hidden));
    expect(
      await refused(
        other.rpc("client.session.usage.requests.list", { sessionId: sessionOf(hidden) }),
      ),
    ).toContain("session is unavailable");
    // Acting on a waiting message reads as acting on one that never was.
    const never = { ...(waiting?.["scope"] as ControlObject), submissionId: "never-sent" };
    for (const method of ["client.queue.remove", "client.queue.resume"])
      expect(await refused(other.rpc(method, target(waiting)))).toBe(
        await refused(other.rpc(method, { ...target(waiting), scope: never })),
      );
    await other.rpc("client.queue.continue");
    expect(await other.rpc("client.queue.read", { scope: waiting?.["scope"] ?? null })).toBeNull();
    expect((await rows(hidden)).get(SECRET)).toMatchObject({ state: "queued" });

    goOn();
    await eventually(async () =>
      expect((await rows(hidden)).get(SECRET)).toMatchObject({ state: "completed" }),
    );
    expect([...(await rows(other)).keys()]).toEqual(["attach: ordinary"]);
    const told = other.notices.join("\n");
    for (const trace of ["secret", sessionOf(hidden), "hidden-"]) expect(told).not.toContain(trace);
  });
});

it("another window is not asked to approve what a private session's run wants", async () => {
  await withFolders(async (f) => {
    const other = await f.window("other", f.folders.a);
    const hidden = await privateWindow(f, f.folders.a);
    await follow(other);
    other.notices.length = 0;
    f.keep.hold = true;
    await hidden.submit("read:f.txt");
    await eventually(async () =>
      expect((await hidden.rpc("client.queue.snapshot"))["waitingApprovals"]).toHaveLength(1),
    );
    const opened = await other.rpc("client.runtime.open");
    expect(opened["pendingApproval"]).toBeUndefined();
    expect((await other.rpc("client.queue.snapshot"))["waitingApprovals"]).toEqual([]);
    for (const [approvalId] of f.asked) expect(other.notices.join("\n")).not.toContain(approvalId);
    expect((await hidden.rpc("client.runtime.open"))["pendingApproval"]).toBeDefined();
  });
});

it("a private window that lost its connection finds its queue again and can change it", async () => {
  await withFolders(async (f) => {
    const hidden = await privateWindow(f, f.folders.a);
    const goOn = await atWork(f, hidden);
    await hidden.close();
    const other = await f.window("other", f.folders.a);
    expect([...(await rows(other)).keys()]).toEqual([]);
    const back = await f.window("hidden", f.folders.a);
    await back.rpc("client.window.policy.set", { privateSessions: true });
    await back.rpc("client.queue.remove", target((await rows(back)).get(SECRET)));
    expect((await rows(back)).get(SECRET)).toMatchObject({ state: "removed" });
    goOn();
    await eventually(async () =>
      expect((await rows(back)).get("attach: a first secret")).toMatchObject({
        state: "completed",
      }),
    );
    expect(f.results.join("\n")).not.toContain(SECRET);
  });
});

it("a left private session is listed for deletion without telling that a message waits in it", async () => {
  await withFolders(async (f) => {
    const hidden = await privateWindow(f, f.folders.a);
    const goOn = await atWork(f, hidden);
    const id = sessionOf(hidden);
    goOn();
    await eventually(async () =>
      expect((await rows(hidden)).get(SECRET)).toMatchObject({ state: "completed" }),
    );
    const held = gate<void>();
    f.model.until = held.promise;
    const { asked } = f.model;
    await hidden.submit("attach: running");
    await eventually(() => expect(f.model.asked).toBe(asked + 1));
    await hidden.submit("attach: still waiting");
    await hidden.close();
    const other = await f.window("other", f.folders.a);
    const page = await other.rpc("client.session.catalog.page", { query: everything });
    const row = (page["sessions"] as ControlObject[]).find(
      (entry) => (entry["identity"] as ControlObject)["sessionId"] === id,
    );
    expect(row).toMatchObject({ private: true, recovery: "outcome-unknown" });
    expect(JSON.stringify(await other.rpc("client.queue.snapshot"))).not.toContain(id);
    f.model.until = undefined;
    held.resolve();
  });
});

it("messages of private and ordinary sessions still start in the order they were sent", async () => {
  await withFolders(async (f) => {
    const other = await f.window("other", f.folders.a);
    const hidden = await privateWindow(f, f.folders.a);
    const goOn = await atWork(f, hidden);
    Object.assign(other.opened, await other.rpc("client.runtime.open"));
    await other.submit("attach: ordinary after it");
    await hidden.submit("attach: last secret");
    goOn();
    await eventually(async () =>
      expect((await rows(hidden)).get("attach: last secret")).toMatchObject({
        state: "completed",
      }),
    );
    const order = ["a first secret", "a secret", "ordinary after it", "last secret"];
    const sent = f.results.flatMap((text) => order.filter((name) => text.includes(name)).slice(-1));
    expect(sent).toEqual(order);
  });
});
