import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { remember, targetOf, withFolders } from "./folder-runs.fixture.ts";

// A command runs, and is kept, in the folder of the window that sent it.

it("a command runs in the folder of the window that sent it, and its approval may be kept for the session there", async () => {
  await withFolders(async ({ folders, commandAsked, window }) => {
    const b = await window("window-b", folders.b);
    const finished = b.run("run:marker");
    const raised = await commandAsked();
    expect(raised["action"]).toMatchObject({ cwd: folders.b });
    const bindings = raised["bindings"] as ControlObject;
    const target = {
      approvalId: raised["approvalId"],
      callId: raised["callId"],
      execution: raised["execution"],
      binding: bindings["decision"],
    };
    const offers = await b.rpc("client.command.approval.offers.get", { target });
    expect(offers["persistentUnavailableReason"]).toBeNull();
    await b.rpc("client.command.approval.session", {
      target,
      offerId: offers["defaultOfferId"],
      revision: offers["revision"],
      expectedEpoch: offers["epoch"],
      highRiskConfirmed: false,
    });
    await expect(finished).resolves.toBe("completed");
    expect(readFileSync(join(folders.b, "marker.txt"), "utf8")).toBe("ran");
    expect(existsSync(join(folders.a, "marker.txt"))).toBe(false);
    // Kept for the session, the same command runs again there without asking.
    rmSync(join(folders.b, "marker.txt"));
    await expect(b.run("run:marker")).resolves.toBe("completed");
    expect(readFileSync(join(folders.b, "marker.txt"), "utf8")).toBe("ran");
  });
}, 30_000);

it("a command kept for another folder is kept for that folder, not the launch folder", async () => {
  await withFolders(async ({ folders, commandAsked, window }) => {
    const a = await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    const askedOrDone = (finished: Promise<unknown>) =>
      Promise.race([finished.then(() => "done"), commandAsked()]);
    const kept = b.run("run:there");
    await remember(b, await commandAsked(), "workspace");
    await expect(kept).resolves.toBe("completed");
    const launch = a.run("run:there");
    const raised = await askedOrDone(launch);
    expect(raised).toMatchObject({ action: { cwd: folders.a } });
    await a.rpc("client.command.approval.decide", {
      target: targetOf(raised as ControlObject),
      decision: "deny",
    });
    await launch;
    expect(existsSync(join(folders.a, "there.txt"))).toBe(false);
    await expect(askedOrDone(b.run("run:there"))).resolves.toBe("done");
  });
}, 30_000);

it("a command kept for the launch folder asks again in another; one kept for every folder does not", async () => {
  await withFolders(async ({ folders, commandAsked, window }) => {
    const a = await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    const askedOrDone = (finished: Promise<unknown>) =>
      Promise.race([finished.then(() => "done"), commandAsked()]);
    const keptHere = a.run("run:here");
    await remember(a, await commandAsked(), "workspace");
    await expect(keptHere).resolves.toBe("completed");
    const elsewhere = b.run("run:here");
    const raised = await askedOrDone(elsewhere);
    expect(raised).toMatchObject({ action: { cwd: folders.b } });
    await b.rpc("client.command.approval.decide", {
      target: targetOf(raised as ControlObject),
      decision: "allow-once",
    });
    await expect(elsewhere).resolves.toBe("completed");
    const keptEverywhere = a.run("run:everywhere");
    await remember(a, await commandAsked(), "all-workspaces");
    await expect(keptEverywhere).resolves.toBe("completed");
    await expect(askedOrDone(b.run("run:everywhere"))).resolves.toBe("done");
    expect(readFileSync(join(folders.b, "everywhere.txt"), "utf8")).toBe("ran");
  });
}, 30_000);

const source = (requireUserApproval: boolean) => [
  {
    id: "node-here",
    executable: realpathSync(process.execPath),
    directory: ".",
    requireUserApproval,
  },
];

it("a configured command source changed since another launch is refused in that folder alone", async () => {
  await withFolders(
    async ({ folders, window, restart }) => {
      // Each folder records the sources it first saw; starting in /B records /B's alone.
      await restart(folders.b, source(true));
      const b = await window("window-b", folders.b);
      await expect(b.run("read:f.txt")).resolves.toBe("completed");
      const a = await window("window-a", folders.a);
      await expect(a.run("read:f.txt")).rejects.toThrow(
        "legacy configured command source changed; choose a new source id. Request was not admitted",
      );
      await expect(b.run("read:f.txt")).resolves.toBe("completed");
    },
    { commandGrants: source(false) },
  );
}, 30_000);
