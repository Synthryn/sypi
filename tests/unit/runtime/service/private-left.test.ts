import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { withFolders, type Fixture, type Window } from "./folder-runs.fixture.ts";
import { privateWindow, sessionOf } from "./private-session.fixture.ts";

// A private window that is gone for good must not keep the others waiting for what only it could answer.

const queueOf = (window: Window) => window.rpc("client.queue.snapshot");
const row = async (window: Window, text: string) =>
  ((await queueOf(window))["rows"] as ControlObject[]).find((entry) => entry["text"] === text);

/** A private run that waits for permission to read, a message behind it, and one of another window. */
async function blocked(f: Fixture) {
  const other = await f.window("other", f.folders.a);
  const hidden = await privateWindow(f, f.folders.a);
  Object.assign(other.opened, await other.rpc("client.runtime.open"));
  f.keep.hold = true;
  await hidden.submit("read:f.txt");
  await eventually(async () => expect((await queueOf(hidden))["waitingApprovals"]).toHaveLength(1));
  await hidden.submit("attach: waits in the private session");
  await other.submit("attach: ordinary");
  return { hidden, other, id: sessionOf(hidden) };
}

it("work of a private window that does not come back ends, and the others go on", async () => {
  await withFolders(
    async (f) => {
      const { hidden, other, id } = await blocked(f);
      await hidden.close();
      await eventually(async () =>
        expect(await row(other, "attach: ordinary")).toMatchObject({ state: "completed" }),
      );
      // Nothing was read, and the message behind it never reached the model.
      const sent = [...f.results, ...f.requests].join("\n");
      expect(sent).not.toContain("text of folder a");
      expect(sent).not.toContain("waits in the private session");
      await eventually(async () =>
        expect(await other.rpc("client.session.delete", { sessionId: id })).toMatchObject({
          status: "deleted",
        }),
      );
    },
    { privateReturnMs: 300 },
  );
});

it("a private window that comes back in time finds its run still waiting", async () => {
  await withFolders(
    async (f) => {
      const { hidden, other, id } = await blocked(f);
      const gone = await privateWindow(f, f.folders.a, "gone");
      await gone.submit("attach: of another private window");
      await hidden.close();
      const back = await f.window("hidden", f.folders.a);
      await back.rpc("client.window.policy.set", { privateSessions: true });
      await back.rpc("client.session.open", { sessionId: id });
      // This one left later and does not come back: once it can go, the time of both is over.
      await gone.close();
      await eventually(async () =>
        expect(
          await other.rpc("client.session.delete", { sessionId: sessionOf(gone) }),
        ).toMatchObject({ status: "deleted" }),
      );
      expect((await queueOf(back))["waitingApprovals"]).toHaveLength(1);
      expect(await row(back, "read:f.txt")).toMatchObject({ state: "running" });
    },
    { privateReturnMs: 700 },
  );
});

it("a window is told that it waits for another one, and nothing about it", async () => {
  await withFolders(async (f) => {
    const { hidden, other, id } = await blocked(f);
    const waiting = await queueOf(other);
    expect(waiting).toMatchObject({ busyElsewhere: true });
    for (const trace of [id, "f.txt", "hidden"])
      expect(JSON.stringify(waiting)).not.toContain(trace);
    expect((await queueOf(hidden))["busyElsewhere"]).toBeUndefined();
    // One with nothing waiting learns nothing.
    const idle = await f.window("idle", f.folders.b);
    expect((await queueOf(idle))["busyElsewhere"]).toBeUndefined();
  });
});

it("a left private session that may still be used is not deleted, without saying what it does", async () => {
  await withFolders(async (f) => {
    const { hidden, other, id } = await blocked(f);
    await hidden.close();
    const answer = await other.rpc("client.session.delete", { sessionId: id });
    expect(answer).toEqual({
      status: "refused",
      reason: "its window may still come back to it; try again in a few minutes",
    });
  });
});
