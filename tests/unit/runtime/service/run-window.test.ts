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

const startedFor = async (window: Window) =>
  ((await window.rpc("client.queue.snapshot"))["rows"] as ControlObject[]).flatMap((row) =>
    row["startedFor"] === undefined ? [] : [row["startedFor"]],
  );

it("names the window whose background command started a turn by ending", async () => {
  await withFolders(async ({ folders, window, commandAsked }) => {
    const a = await window("window-a", folders.a);
    const turn = a.run("later:done");
    await a.rpc("client.command.approval.decide", {
      target: targetOf(await commandAsked()),
      decision: "allow-once",
    });
    await expect(turn).resolves.toBe("completed");
    expect(await startedFor(a)).toEqual([]);
    writeFileSync(join(folders.a, "done.go"), "");
    await eventually(async () => expect(await startedFor(a)).toEqual(["window-a"]));
  });
});

it("names the window whose agent woke another window's session with a message", async () => {
  await withFolders(async ({ folders, window }) => {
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
    Object.assign(a.opened, await a.rpc("client.runtime.open"));
    await a.run("send:" + ((created["session"] as ControlObject)["id"] as string));
    await eventually(async () => expect(await startedFor(b)).toEqual(["window-a"]));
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
