import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";

let temporary: string;
let stateDirectory: string;
let workspaceDirectory: string;

beforeEach(() => {
  temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-cache-"));
  workspaceDirectory = join(temporary, "workspace");
  stateDirectory = join(temporary, "private-state");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const [id, displayName] of [
    ["profile-a", "A"],
    ["profile-b", "B"],
    ["profile-c", "C"],
  ] as const)
    if (store.create({ id, displayName, revision: "1", sections: {} }, []).length > 0)
      throw new Error(`could not seed ${id}`);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(temporary, { recursive: true, force: true });
});

function profileFile(id: string): string {
  return join(stateDirectory, "profiles", `${createHash("sha256").update(id).digest("hex")}.json`);
}

function displayNames(store: ReturnType<typeof openPrivateProfileStore>): string[] {
  return store
    .listProfiles()
    .map((profile) => profile.displayName)
    .toSorted();
}

function parsesDuring(work: () => void): number {
  const parse = JSON.parse.bind(JSON);
  const spy = vi.spyOn(JSON, "parse").mockImplementation(parse);
  work();
  const count = spy.mock.calls.length;
  spy.mockRestore();
  return count;
}

it("listing profiles again parses only the files whose text changed", () => {
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(parsesDuring(() => expect(displayNames(store)).toEqual(["A", "B", "C"]))).toBe(3);
  expect(parsesDuring(() => expect(displayNames(store)).toEqual(["A", "B", "C"]))).toBe(0);

  const path = profileFile("profile-b");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.definition.displayName = "Bee";
  writeFileSync(path, JSON.stringify(record));
  expect(parsesDuring(() => expect(displayNames(store)).toEqual(["A", "Bee", "C"]))).toBe(1);
});

it("a same-size rewrite that keeps the timestamp still returns the new record", () => {
  const path = profileFile("profile-a");
  const stamp = new Date(1_700_000_000_000);
  utimesSync(path, stamp, stamp);
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(displayNames(store)).toEqual(["A", "B", "C"]);

  const before = statSync(path);
  const text = readFileSync(path, "utf8");
  const rewritten = text.replace('"displayName":"A"', '"displayName":"Z"');
  expect(rewritten).not.toBe(text);
  expect(rewritten).toHaveLength(text.length);
  writeFileSync(path, rewritten);
  utimesSync(path, stamp, stamp);
  expect(statSync(path)).toMatchObject({
    size: before.size,
    mtimeMs: before.mtimeMs,
    ino: before.ino,
  });

  expect(displayNames(store)).toEqual(["B", "C", "Z"]);
});

it("a profile whose file is removed or tombstoned is never served from an earlier read", () => {
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect([...store.loadProfiles().keys()].toSorted()).toEqual([
    "profile-a",
    "profile-b",
    "profile-c",
  ]);

  unlinkSync(profileFile("profile-b"));
  expect(store.delete("profile-c")).toBe(true);

  const entries = store.loadProfiles();
  expect([...entries.keys()].toSorted()).toEqual(["profile-a", "profile-c"]);
  expect(entries.get("profile-c")).toEqual({ status: "deleted" });
  expect(displayNames(store)).toEqual(["A"]);
});

it("a cached profile rewritten as invalid JSON fails the next read, not the earlier record", () => {
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(displayNames(store)).toEqual(["A", "B", "C"]);

  writeFileSync(profileFile("profile-a"), "{not json");

  expect(() => store.listProfiles()).toThrow(/JSON/u);
  // A store save reads only what it writes and depends on; the write RPC refuses a corrupt sibling.
  expect(
    store.save({ id: "profile-b", displayName: "B2", revision: "2", sections: {} }, []),
  ).toEqual([]);
  expect(readFileSync(profileFile("profile-a"), "utf8")).toBe("{not json");
});

it("profiles shared between reads are frozen all the way down", () => {
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  store.loadProfiles();
  const objects: object[] = [];
  const walk = (value: unknown) => {
    if (value === null || typeof value !== "object") return;
    objects.push(value);
    for (const child of Object.values(value)) walk(child);
  };
  for (const entry of store.loadProfiles().values()) walk(entry);
  expect(objects.length).toBeGreaterThan(3);
  expect(objects.filter((value) => !Object.isFrozen(value))).toEqual([]);
});
