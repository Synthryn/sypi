import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import { withFolders, type Window } from "./folder-runs.fixture.ts";

// Each folder keeps its own profile choice and its own chats; a window in one never lands in a chat
// of another, and a queued run comes back in the folder it was sent from.

const sessionOf = (opened: ControlObject) => (opened["session"] as ControlObject)["id"] as string;
const profileOf = (opened: ControlObject) => (opened["profile"] as ControlObject)["id"] as string;

async function newProfile(window: Window, displayName: string): Promise<string> {
  const created = await window.rpc("client.profile.create", { displayName });
  const result = created["result"] as ControlObject;
  const profileId = (result["profile"] as ControlObject)["id"] as string;
  await window.rpc("client.profile.authReferences.select", {
    profileId,
    credentialReference: "folder-credential",
    modelReference: "folder-model",
  });
  await window.rpc("client.profile.save", { profileId });
  return profileId;
}

async function listed(window: Window): Promise<string[]> {
  const page = await window.rpc("client.session.catalog.page", {
    query: { ...DEFAULT_SESSION_CATALOG_QUERY },
  });
  return (page["sessions"] as ControlObject[]).map(
    (row) => (row["identity"] as ControlObject)["sessionId"] as string,
  );
}

it("a profile chosen in another folder is where that folder's windows start, before and after a restart; the launch folder keeps its own", async () => {
  await withFolders(async ({ folders, window, restart }) => {
    const a = await window("window-a", folders.a);
    const launchProfile = profileOf(a.opened);
    const b = await window("window-b", folders.b);
    const chosen = await newProfile(b, "Folder b");
    await b.rpc("client.profile.select", { profileId: chosen });
    expect(profileOf(await a.rpc("client.runtime.open"))).toBe(launchProfile);
    expect(profileOf((await window("window-a-later", folders.a)).opened)).toBe(launchProfile);
    expect(profileOf((await window("window-b-later", folders.b)).opened)).toBe(chosen);
    await restart(folders.a);
    expect(profileOf((await window("window-a-next", folders.a)).opened)).toBe(launchProfile);
    expect(profileOf((await window("window-b-next", folders.b)).opened)).toBe(chosen);
  });
}, 30_000);

it("a window opening another folder returns to that folder's chat, though a newer chat of the profile is in the launch folder", async () => {
  await withFolders(async ({ folders, window }) => {
    const b = await window("window-b", folders.b);
    await expect(b.run("read:f.txt")).resolves.toBe("completed");
    const older = sessionOf(b.opened);
    await b.close();
    const a = await window("window-a", folders.a);
    expect(profileOf(a.opened)).toBe(profileOf(b.opened));
    await expect(a.run("read:f.txt")).resolves.toBe("completed");
    expect(sessionOf(a.opened)).not.toBe(older);
    const again = await window("window-b-again", folders.b);
    expect(sessionOf(again.opened)).toBe(older);
  });
}, 30_000);

it("a window's profile editor gives it a send token for its own chat, though a launch-folder window entered one later", async () => {
  await withFolders(async ({ folders, window }) => {
    const b = await window("window-b", folders.b);
    const a = await window("window-a", folders.a);
    expect(profileOf(a.opened)).toBe(profileOf(b.opened));
    const view = await b.rpc("client.profile.open", { profileId: profileOf(b.opened) });
    Object.assign(b.opened, { selectionRevision: view["selectionRevision"] });
    await expect(b.run("read:f.txt")).resolves.toBe("completed");
  });
}, 30_000);

it("a chat made in another folder belongs to it after a restart, though nothing ran in it", async () => {
  await withFolders(async ({ folders, window, restart }) => {
    const b = await window("window-b", folders.b);
    const created = await b.rpc("client.session.create", { profileId: profileOf(b.opened) });
    const sessionId = (created["session"] as ControlObject)["id"] as string;
    await restart(folders.a);
    const a = await window("window-a", folders.a);
    await expect(a.rpc("client.session.open", { sessionId })).rejects.toThrow(
      `That chat works in ${folders.b}.`,
    );
    const later = await window("window-b-later", folders.b);
    const opened = await later.rpc("client.session.open", { sessionId });
    expect(opened["session"]).toMatchObject({ id: sessionId, cwd: folders.b });
  });
}, 30_000);

it("a chat from before folders were recorded is offered in every folder until one takes it up", async () => {
  await withFolders(async ({ folders, window, restart }) => {
    const b = await window("window-b", folders.b);
    await expect(b.run("read:f.txt")).resolves.toBe("completed");
    const a = await window("window-a", folders.a);
    await expect(a.run("read:f.txt")).resolves.toBe("completed");
    const legacy = sessionOf(a.opened);
    await a.rpc("client.session.create", { profileId: profileOf(a.opened) });
    Object.assign(a.opened, await a.rpc("client.runtime.open"));
    await expect(a.run("read:f.txt")).resolves.toBe("completed");
    await restart(folders.a, undefined, (stateDirectory) => {
      const database = new DatabaseSync(join(stateDirectory, "journal.sqlite"));
      try {
        database
          .prepare(
            "UPDATE session_home_v2 SET state_json = json_remove(state_json, '$.cwd') WHERE session_id = ?",
          )
          .run(legacy);
      } finally {
        database.close();
      }
    });
    // The legacy chat is newer than the folder's own, yet a new window there returns to its own.
    const later = await window("window-b-later", folders.b);
    expect(sessionOf(later.opened)).toBe(sessionOf(b.opened));
    expect((await listed(later)).toSorted()).toEqual([sessionOf(b.opened), legacy].toSorted());
    const inA = await window("window-a-later", folders.a);
    expect(await listed(inA)).toContain(legacy);
    expect(sessionOf(await later.rpc("client.session.open", { sessionId: legacy }))).toBe(legacy);
    expect(await listed(inA)).not.toContain(legacy);
    await expect(inA.rpc("client.session.open", { sessionId: legacy })).rejects.toThrow(
      `That chat works in ${folders.b}. Open SyPi in that folder to continue it.`,
    );
  });
}, 30_000);

it("a window lists, opens and changes only its folder's chats", async () => {
  await withFolders(async ({ folders, window }) => {
    const a = await window("window-a", folders.a);
    await expect(a.run("read:f.txt")).resolves.toBe("completed");
    const b = await window("window-b", folders.b);
    await expect(b.run("read:f.txt")).resolves.toBe("completed");
    const inA = sessionOf(a.opened);
    const inB = sessionOf(b.opened);
    expect(await listed(b)).toEqual([inB]);
    expect(await listed(a)).toEqual([inA]);
    const refused = `That chat works in ${folders.a}.`;
    await expect(b.rpc("client.session.open", { sessionId: inA })).rejects.toThrow(refused);
    await expect(b.rpc("client.session.metadata.get", { sessionId: inA })).rejects.toThrow(refused);
    await expect(b.rpc("client.session.delete", { sessionId: inA })).rejects.toThrow(refused);
    await expect(a.rpc("client.session.open", { sessionId: inB })).rejects.toThrow(
      `That chat works in ${folders.b}.`,
    );
    const other = await window("window-a-other", folders.a);
    await other.rpc("client.session.create", { profileId: profileOf(other.opened) });
    const opened = await other.rpc("client.session.open", { sessionId: inA });
    expect(sessionOf(opened)).toBe(inA);
    expect(await listed(other)).toEqual([inA]);
  });
}, 30_000);

it("a run queued in another folder is refused after a restart once that path leads to a different folder", async () => {
  await withFolders(async (f) => {
    const c = join(f.folders.a, "..", "c");
    mkdirSync(c);
    writeFileSync(join(c, "g.txt"), "g of folder c\n");
    writeFileSync(join(f.folders.b, "g.txt"), "g of folder b\n");
    const b = await f.window("folder-b", f.folders.b);
    const model = gate<void>();
    f.model.until = model.promise;
    await b.submit("read:f.txt");
    await eventually(() => expect(f.model.asked).toBe(1));
    await b.submit("read:g.txt");
    model.resolve();
    f.model.until = undefined;
    await f.restart(f.folders.a);
    renameSync(f.folders.b, `${f.folders.b}-moved`);
    symlinkSync(c, f.folders.b);
    const a = await f.window("folder-a", f.folders.a);
    const rows = (await a.rpc("client.queue.snapshot"))["rows"] as ControlObject[];
    const waiting = rows.find((row) => row["text"] === "read:g.txt");
    expect(waiting).toMatchObject({ state: "suspended" });
    const asked = f.model.asked;
    await expect(
      a.rpc("client.queue.resume", {
        scope: waiting?.["scope"] ?? null,
        expectedVersion: waiting?.["version"] ?? null,
      }),
    ).rejects.toThrow("frozen workspace is unavailable");
    expect(f.model.asked).toBe(asked);
    expect(f.results.join("")).not.toContain("g of folder");
  });
}, 60_000);

it("a run queued in a folder since removed shows in the launch folder, which can only remove it", async () => {
  await withFolders(async (f) => {
    const b = await f.window("folder-b", f.folders.b);
    const model = gate<void>();
    f.model.until = model.promise;
    await b.submit("read:f.txt");
    await eventually(() => expect(f.model.asked).toBe(1));
    await b.submit("read:g.txt");
    model.resolve();
    f.model.until = undefined;
    await f.restart(f.folders.a);
    rmSync(f.folders.b, { recursive: true });
    const a = await f.window("folder-a", f.folders.a);
    const held = async () =>
      ((await a.rpc("client.queue.snapshot"))["rows"] as ControlObject[]).find(
        (row) => row["text"] === "read:g.txt",
      );
    const waiting = await held();
    expect(waiting).toMatchObject({ state: "suspended" });
    const asked = f.model.asked;
    const scope = {
      scope: waiting?.["scope"] ?? null,
      expectedVersion: waiting?.["version"] ?? null,
    };
    await expect(a.rpc("client.queue.resume", scope)).rejects.toThrow(
      "frozen workspace is unavailable",
    );
    await a.rpc("client.queue.remove", scope);
    expect(await held()).toMatchObject({ state: "removed" });
    expect(f.model.asked).toBe(asked);
  });
}, 60_000);
