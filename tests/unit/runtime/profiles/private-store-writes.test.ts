import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  openPrivateProfileStore,
  profilesAfterWrite,
} from "../../../../packages/runtime/src/profiles/private-store.ts";
import type { ProfileDefinition } from "../../../../packages/runtime/src/profiles/resolve.ts";
import type * as privateFiles from "../../../../packages/runtime/src/storage/private-files.ts";

const reads = vi.hoisted(() => ({ count: 0 }));

// Counts reads through the store's own checked read, the seam every profile read goes through.
vi.mock("../../../../packages/runtime/src/storage/private-files.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof privateFiles>();
  return {
    ...actual,
    readPrivateUtf8: (...args: Parameters<typeof actual.readPrivateUtf8>) => {
      reads.count++;
      return actual.readPrivateUtf8(...args);
    },
  };
});

let temporary: string;
let stateDirectory: string;
let workspaceDirectory: string;

beforeEach(() => {
  temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-writes-"));
  workspaceDirectory = join(temporary, "workspace");
  stateDirectory = join(temporary, "private-state");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
});

afterEach(() => {
  rmSync(temporary, { recursive: true, force: true });
});

function profileFile(id: string): string {
  return join(stateDirectory, "profiles", `${createHash("sha256").update(id).digest("hex")}.json`);
}

function profile(id: string, revision = "1"): ProfileDefinition {
  return { id, displayName: id.toUpperCase(), revision, sections: {} };
}

it("saving one profile reads only that profile, however many are saved", () => {
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  const perSave: number[] = [];
  for (let index = 0; index < 200; index++) {
    reads.count = 0;
    expect(store.create(profile(`profile-${index}`), [])).toEqual([]);
    perSave.push(reads.count);
  }
  // A save that re-read every sibling would read about 200 files by the end.
  expect(Math.max(...perSave)).toBeLessThanOrEqual(2);
  expect(store.listProfiles()).toHaveLength(200);
});

it("a corrupt profile a save depends on refuses the save before anything is written", () => {
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(store.create(profile("base"), [])).toEqual([]);
  expect(store.create(profile("child"), [])).toEqual([]);
  const childBytes = readFileSync(profileFile("child"));
  writeFileSync(profileFile("base"), "{broken base", { mode: 0o600 });

  expect(() =>
    store.save(profile("child", "2"), [{ profileId: "base", status: "available", revision: "1" }]),
  ).toThrow(SyntaxError);
  expect(readFileSync(profileFile("child"))).toEqual(childBytes);
  // Control: the same save without the corrupt dependency goes through.
  expect(store.save(profile("child", "2"), [])).toEqual([]);
  expect(store.loadProfile("child")).toMatchObject({
    status: "available",
    definition: { revision: "2" },
  });
});

it("a corrupt target refuses its own save, create and delete before anything is written", () => {
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(store.create(profile("target"), [])).toEqual([]);
  writeFileSync(profileFile("target"), "{broken target", { mode: 0o600 });
  expect(() => store.save(profile("target", "2"), [])).toThrow(SyntaxError);
  expect(() => store.create(profile("target", "2"), [])).toThrow(SyntaxError);
  expect(() => store.delete("target")).toThrow(SyntaxError);
  expect(readFileSync(profileFile("target"), "utf8")).toBe("{broken target");
});

it("creating a profile the store has already seen refuses instead of overwriting it", () => {
  const writer = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(writer.create(profile("existing"), [])).toEqual([]);
  const existingBytes = readFileSync(profileFile("existing"));
  const listed = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(listed.listProfiles().map(({ id }) => id)).toEqual(["existing"]);
  const loaded = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(loaded.loadProfile("existing")).toMatchObject({ status: "available" });

  for (const store of [writer, listed, loaded]) {
    expect(
      store.create(profile("existing", "2"), [
        { profileId: "existing", status: "available", revision: "1" },
      ]),
    ).toEqual(["existing"]);
    expect(readFileSync(profileFile("existing"))).toEqual(existingBytes);
  }
});

it("a dependency changed on disk since it was read is still reported as a conflict", () => {
  const writer = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(writer.create(profile("base"), [])).toEqual([]);
  expect(writer.create(profile("child"), [])).toEqual([]);
  const stale = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(stale.loadProfile("base")).toMatchObject({ status: "available" });
  expect(stale.loadProfile("child")).toMatchObject({ status: "available" });
  expect(writer.save(profile("base", "2"), [])).toEqual([]);
  const childBytes = readFileSync(profileFile("child"));

  expect(
    stale.save(profile("child", "2"), [{ profileId: "base", status: "available", revision: "1" }]),
  ).toEqual(["base"]);
  expect(readFileSync(profileFile("child"))).toEqual(childBytes);
});

it("the reply listing after a write matches a fresh listing of the catalog", () => {
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const id of ["alpha", "beta", "gamma", "delta"])
    expect(store.create(profile(id), [])).toEqual([]);
  const fresh = () =>
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).listProfiles();

  let before = store.listProfiles();
  expect(store.create(profile("epsilon"), [])).toEqual([]);
  expect(profilesAfterWrite(before, { saved: profile("epsilon") })).toEqual(fresh());

  before = store.listProfiles();
  expect(store.save(profile("beta", "2"), [])).toEqual([]);
  expect(profilesAfterWrite(before, { saved: profile("beta", "2") })).toEqual(fresh());

  before = store.listProfiles();
  expect(store.delete("gamma")).toBe(true);
  expect(profilesAfterWrite(before, { deleted: "gamma" })).toEqual(fresh());

  before = store.listProfiles();
  expect(profilesAfterWrite(before, { saved: undefined })).toEqual(fresh());
});
