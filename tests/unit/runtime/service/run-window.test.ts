import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { targetOf, type Window, withFolders } from "./folder-runs.fixture.ts";

// A turn that no person sent is the work of the window whose run caused it.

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
