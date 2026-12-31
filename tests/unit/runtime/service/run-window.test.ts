import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import { type Fixture, targetOf, type Window, withFolders } from "./folder-runs.fixture.ts";

// A window's work is what it sent and what that started, a turn no person sent among it.

/** Takes up what moved in the session since `window` last sent something there. */
const refresh = async (window: Window) =>
  void Object.assign(window.opened, await window.rpc("client.runtime.open"));

/** Runs a turn of `window` that leaves a background command going until `<name>.go` is there. */
async function leaveRunning(f: Fixture, window: Window, name: string) {
  await refresh(window);
  const turn = window.run(`later:${name}`);
  await window.rpc("client.command.approval.decide", {
    target: targetOf(await f.commandAsked()),
    decision: "allow-once",
  });
  await expect(turn).resolves.toBe("completed");
  // The turn's end is announced just before its message leaves the queue.
  await eventually(async () => expect((await work(window)).turns).toBe(false));
}

/** The status of the background command `name`. */
const statusOf = async (window: Window, name: string) =>
  ((await window.rpc("client.jobs.state"))["jobs"] as ControlObject[]).find((job) =>
    JSON.stringify(job).includes(`${name}.go`),
  )?.["status"];

/** Two windows on one session: the one that opened it, and one that joined. */
async function sharing(f: Fixture) {
  const owner = await f.window("owner", f.folders.a);
  const joined = await f.window("joined", f.folders.a);
  const { id } = owner.opened["session"] as ControlObject;
  await joined.rpc("client.session.open", { sessionId: id });
  await refresh(joined);
  expect(joined.opened["session"]).toMatchObject({ id });
  return { owner, joined };
}

/** What a window would be asked about before it quits. */
const work = async (window: Window) => {
  const { turns, background } = await window.rpc("client.window.work");
  return { turns, background };
};
const NOTHING = { turns: false, background: false };

it("counts a command left running, and the turn its end starts, as the work of its window", async () => {
  await withFolders(async (f) => {
    const { owner, joined } = await sharing(f);
    await leaveRunning(f, joined, "done");
    expect(await work(joined)).toEqual({ turns: false, background: true });
    expect(await work(owner)).toEqual(NOTHING);
    const answer = gate<void>();
    f.model.until = answer.promise;
    writeFileSync(join(f.folders.a, "done.go"), "");
    await eventually(async () =>
      expect(await work(joined)).toEqual({ turns: true, background: false }),
    );
    expect(await work(owner)).toEqual(NOTHING);
    answer.resolve();
    await eventually(async () => expect(await work(joined)).toEqual(NOTHING));
  });
});

it("counts and stops a person's own ! command as the work of the window it was typed in", async () => {
  await withFolders(async (f) => {
    const { owner, joined } = await sharing(f);
    const typed = joined.rpc("client.session.shell", {
      command: "until [ -e never.go ]; do sleep 0.05; done",
      addToContext: false,
    });
    await eventually(async () => expect((await work(joined)).background).toBe(true));
    expect(await work(owner)).toEqual(NOTHING);
    await owner.rpc("client.window.stop");
    expect((await work(joined)).background).toBe(true);
    await joined.rpc("client.window.stop");
    await typed;
    await eventually(async () => expect(await work(joined)).toEqual(NOTHING));
  });
});

it("counts a turn that an agent's message started in another window's session as its own window's", async () => {
  await withFolders(async ({ folders, window, keep }) => {
    const a = await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    const profileId = (a.opened["profile"] as ControlObject)["id"];
    const created = await b.rpc("client.session.create", { profileId });
    await a.rpc("client.runtime.policy.set", {
      resumeJitterSeconds: 15,
      redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
      addresses: { modelWrites: true },
    });
    // The new session and the changed policy both move the window's selection on.
    await refresh(a);
    // The turn it starts asks to read a file, and waits there.
    keep.hold = true;
    await a.run("send:" + ((created["session"] as ControlObject)["id"] as string));
    await eventually(async () => expect((await work(a)).turns).toBe(true));
    expect(await work(b)).toEqual(NOTHING);
  });
});

it("stops one window's turn, messages and commands, and nothing another window started in that session", async () => {
  await withFolders(async (f) => {
    const { owner, joined } = await sharing(f);
    await leaveRunning(f, owner, "theirs");
    await leaveRunning(f, joined, "mine");
    const answer = gate<void>();
    f.model.until = answer.promise;
    const before = f.model.asked;
    await refresh(joined);
    const turn = joined.run("read:f.txt");
    await eventually(() => expect(f.model.asked).toBe(before + 1));
    await refresh(joined);
    await joined.submit("attach: withdrawn");
    await refresh(owner);
    const next = owner.run("attach: goes on");

    await expect(joined.rpc("client.window.stop")).resolves.toEqual({ status: "stopped" });
    answer.resolve();
    await expect(turn).resolves.toBe("stopped");
    expect(await statusOf(owner, "mine")).toBe("cancelled");
    expect(await statusOf(owner, "theirs")).toBe("running");
    await expect(next).resolves.toBe("completed");
    expect(f.requests.join("")).not.toContain("withdrawn");
  });
});
