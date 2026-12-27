import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { remember, targetOf, type Window, withFolders } from "./folder-runs.fixture.ts";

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
});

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
});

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
});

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
});

/** Moves the configured source into a grant kept for the window's folder. */
async function migrate(window: Window, folder: string) {
  const profileId = (window.opened["profile"] as ControlObject)["id"] as string;
  const shown = await window.rpc("client.profile.grants.list", { profileId });
  return window.rpc("client.command.grant.migrate", {
    profileId,
    sourceId: "node-here",
    selector: {
      family: "command",
      executable: realpathSync(process.execPath),
      cwd: { kind: "exact", path: "." },
      environmentDigest: createHash("sha256").update(JSON.stringify([])).digest("hex"),
      mode: "exact",
      argv: ["--version"],
    },
    scope: { kind: "workspace", workspaceId: folder },
    incarnation: shown["incarnation"],
    expectedEpoch: shown["epoch"],
    highRiskConfirmed: false,
  });
}

it("a configured command source is moved into a grant kept for the folder of the window that asks", async () => {
  await withFolders(
    async ({ folders, window }) => {
      const b = await window("window-b", folders.b);
      const moved = await migrate(b, folders.b);
      expect(moved["grants"]).toEqual([
        expect.objectContaining({ scope: { kind: "workspace", workspaceId: folders.b } }),
      ]);
      // The source is shown as moved in /B's record; the launch folder's still has it configured.
      expect(moved["legacySources"]).toEqual([
        expect.objectContaining({ sourceId: "node-here", status: "migrated" }),
      ]);
      const a = await window("window-a", folders.a);
      const profileId = (a.opened["profile"] as ControlObject)["id"];
      await expect(a.rpc("client.profile.grants.list", { profileId })).resolves.toMatchObject({
        legacySources: [expect.objectContaining({ sourceId: "node-here", status: "configured" })],
      });
    },
    { commandGrants: source(false) },
  );
});

it("a configured command source revoked from one window cannot be moved in another folder already open", async () => {
  await withFolders(
    async ({ folders, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await expect(b.run("read:f.txt")).resolves.toBe("completed");
      await a.rpc("client.command.grant.revoke", { grantId: "node-here" });
      await expect(migrate(b, folders.b)).rejects.toThrow(
        "legacy migration changed or could not commit",
      );
    },
    { commandGrants: source(false) },
  );
});

it("a configured command source revoked from one window cannot be moved in a folder opened later", async () => {
  await withFolders(
    async ({ folders, window }) => {
      const a = await window("window-a", folders.a);
      await a.rpc("client.command.grant.revoke", { grantId: "node-here" });
      const b = await window("window-b", folders.b);
      await expect(migrate(b, folders.b)).rejects.toThrow(
        "legacy migration changed or could not commit",
      );
    },
    { commandGrants: source(false) },
  );
});

it("a configured command source revoked from one window cannot be moved in a folder that recorded it in an earlier launch", async () => {
  await withFolders(
    async ({ folders, window, restart }) => {
      await restart(folders.b, source(false));
      await restart(folders.a, source(false));
      const a = await window("window-a", folders.a);
      await a.rpc("client.command.grant.revoke", { grantId: "node-here" });
      const b = await window("window-b", folders.b);
      await expect(migrate(b, folders.b)).rejects.toThrow(
        "legacy migration changed or could not commit",
      );
    },
    { commandGrants: source(false) },
  );
});

it("a configured command source is moved in each folder on its own, and shown as moved there", async () => {
  await withFolders(
    async ({ folders, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      const migrated = {
        legacySources: [expect.objectContaining({ sourceId: "node-here", status: "migrated" })],
      };
      await expect(migrate(b, folders.b)).resolves.toMatchObject(migrated);
      const profileId = (b.opened["profile"] as ControlObject)["id"] as string;
      await expect(b.rpc("client.profile.grants.list", { profileId })).resolves.toMatchObject(
        migrated,
      );
      // Moving it in /B leaves the launch folder's record as it was.
      await expect(migrate(a, folders.a)).resolves.toMatchObject(migrated);
    },
    { commandGrants: source(false) },
  );
});

/** Revokes the source from /A or not, starts again, and moves it in /B, opened only now. */
async function moveAfterRelaunch(revoke: boolean) {
  let moved: Promise<unknown> = Promise.resolve();
  await withFolders(
    async ({ folders, window, restart }) => {
      const a = await window("window-a", folders.a);
      if (revoke) await a.rpc("client.command.grant.revoke", { grantId: "node-here" });
      await restart(folders.a, source(false));
      const b = await window("window-b", folders.b);
      moved = migrate(b, folders.b);
      await moved.catch(() => undefined);
    },
    { commandGrants: source(false) },
  );
  return moved;
}

it("a configured command source revoked from one window stays revoked in every folder after a relaunch", async () => {
  await expect(moveAfterRelaunch(true)).rejects.toThrow(
    "legacy migration changed or could not commit",
  );
});

it("a configured command source not revoked can still be moved in another folder after a relaunch", async () => {
  await expect(moveAfterRelaunch(false)).resolves.toMatchObject({
    legacySources: [expect.objectContaining({ sourceId: "node-here", status: "migrated" })],
  });
});

it("a shell line typed in a window runs in its folder, under the grants kept for that folder", async () => {
  // Git Bash prints `/c/...` for `pwd`; `-W` gives the Windows folder, with forward slashes.
  const windows = process.platform === "win32";
  const printFolder = windows ? "pwd -W > shell.txt" : "pwd > shell.txt";
  await withFolders(async ({ folders, commandAsked, window }) => {
    const b = await window("window-b", folders.b);
    const shell = async (line: string) => {
      await expect(
        b.rpc("client.session.shell", { command: line, addToContext: false }),
      ).resolves.toMatchObject({ status: "started" });
    };
    await shell(printFolder);
    const raised = await commandAsked();
    expect(raised).toMatchObject({ action: { cwd: folders.b } });
    await remember(b, raised, "workspace");
    await eventually(() =>
      expect(readFileSync(join(folders.b, "shell.txt"), "utf8")).toBe(
        `${windows ? folders.b.replaceAll("\\", "/") : folders.b}\n`,
      ),
    );
    expect(existsSync(join(folders.a, "shell.txt"))).toBe(false);
    // Kept for that folder, the same line runs there again without asking.
    rmSync(join(folders.b, "shell.txt"));
    await eventually(async () => {
      await shell(printFolder);
    });
    await eventually(() => expect(existsSync(join(folders.b, "shell.txt"))).toBe(true));
  });
});

it("a command run in another folder shows its output, and keeps its original, in that window", async () => {
  await withFolders(async ({ folders, commandAsked, window }) => {
    const b = await window("window-b", folders.b);
    const finished = b.run("run:marker");
    await b.rpc("client.command.approval.decide", {
      target: targetOf(await commandAsked()),
      decision: "allow-once",
    });
    await expect(finished).resolves.toBe("completed");
    const opened = await b.rpc("client.runtime.open");
    expect(opened["session"]).toMatchObject({ cwd: folders.b });
    expect(opened["transcript"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ tool: "command", content: folders.b })]),
    );
    await expect(
      b.rpc("client.session.original.get", { submissionId: "window-b-2", effectId: "run-0" }),
    ).resolves.toMatchObject({ status: "available", origin: { action: { cwd: folders.b } } });
  });
});

it("an edit and a search run in another folder show their result, and keep their originals, for that folder", async () => {
  await withFolders(async ({ folders, window }) => {
    const b = await window("window-b", folders.b);
    await expect(b.run("edit:b")).resolves.toBe("completed");
    expect(readFileSync(join(folders.b, "f.txt"), "utf8")).toBe("edited\n");
    expect(readFileSync(join(folders.a, "f.txt"), "utf8")).toBe("text of folder a\n");
    await expect(b.run("find:edited")).resolves.toBe("completed");
    const transcript = (await b.rpc("client.runtime.open"))["transcript"] as ControlObject[];
    expect(transcript).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tool: "edit", content: "f.txt · +1 / -1 · collapsed diff" }),
      ]),
    );
    const search = transcript.find((entry) => entry["tool"] === "workspace_search");
    await expect(
      b.rpc("client.session.original.get", (search?.["original"] ?? {}) as ControlObject),
    ).resolves.toMatchObject({ status: "available" });
  });
});
