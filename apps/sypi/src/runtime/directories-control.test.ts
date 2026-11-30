import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_ADDED_DIRECTORIES } from "../../../../packages/runtime/src/context/added-directories.ts";
import { profileDirectories } from "./directories-control.ts";

const boxes: string[] = [];
afterEach(() => {
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
});

function folders() {
  const base = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-dirs-control-")));
  boxes.push(base);
  const one = join(base, "one");
  const two = join(base, "two");
  mkdirSync(one);
  mkdirSync(two);
  writeFileSync(join(base, "file.txt"), "x");
  symlinkSync(one, join(base, "link"));
  return { base, one, two };
}

/** A peer holding one saved and one draft value per profile, as the runtime keeps them. */
function fakePeer(save: "saved" | "conflict" | "invalid" = "saved") {
  const draft: Record<string, string> = {};
  const saved: Record<string, string> = {};
  return {
    draft,
    saved,
    peer: {
      loadDraft: (id: string) =>
        Promise.resolve({
          sections: { context: { values: { directories: draft[id] ?? saved[id] ?? "[]" } } },
        }),
      setContextSettings: (id: string, patch: { updates?: { directories?: string } }) => {
        draft[id] = patch.updates?.directories ?? "[]";
        return Promise.resolve({});
      },
      saveDraft: (id: string) => {
        if (save === "conflict")
          return Promise.resolve({ status: "conflict", changedProfileIds: [id] });
        if (save === "invalid") return Promise.resolve({ status: "invalid", error: "bad profile" });
        saved[id] = draft[id] ?? "[]";
        return Promise.resolve({ status: "saved", profile: {} });
      },
    } as never,
  };
}

describe("profileDirectories", () => {
  it("adds the physical path, saves it with the profile and lists it", async () => {
    const { base, one, two } = folders();
    const { peer, saved } = fakePeer();
    const control = profileDirectories(peer, () => "p1");
    // A link names the directory it points to, so one root has one spelling.
    await expect(control.add(join(base, "link"))).resolves.toEqual({
      ok: true,
      directories: [one],
    });
    await expect(control.add(two)).resolves.toEqual({ ok: true, directories: [one, two] });
    expect(JSON.parse(saved["p1"] ?? "")).toEqual([one, two]);
    await expect(control.list()).resolves.toEqual({ ok: true, directories: [one, two] });
  });

  it("keeps each profile's directories apart", async () => {
    const { one, two } = folders();
    const { peer, saved } = fakePeer();
    let profile = "p1";
    const control = profileDirectories(peer, () => profile);
    await control.add(one);
    profile = "p2";
    await control.add(two);
    expect(JSON.parse(saved["p1"] ?? "")).toEqual([one]);
    expect(JSON.parse(saved["p2"] ?? "")).toEqual([two]);
  });

  it("removes what was added and refuses what was not", async () => {
    const { one, two } = folders();
    const { peer, saved } = fakePeer();
    const control = profileDirectories(peer, () => "p1");
    await control.add(one);
    await control.add(two);
    await expect(control.remove(one)).resolves.toEqual({ ok: true, directories: [two] });
    expect(JSON.parse(saved["p1"] ?? "")).toEqual([two]);
    await expect(control.remove(one)).resolves.toMatchObject({
      ok: false,
      reason: `${one} was not added`,
    });
  });

  it("refuses a relative path, a missing one, a file, a duplicate and a full list", async () => {
    const { base, one } = folders();
    const { peer } = fakePeer();
    const control = profileDirectories(peer, () => "p1");
    await expect(control.add("one")).resolves.toMatchObject({ ok: false });
    await expect(control.add(join(base, "gone"))).resolves.toMatchObject({ ok: false });
    await expect(control.add(join(base, "file.txt"))).resolves.toMatchObject({
      reason: `${join(base, "file.txt")} is not a directory`,
    });
    await control.add(one);
    await expect(control.add(one)).resolves.toMatchObject({ reason: `${one} is already added` });
    for (let at = 1; at < MAX_ADDED_DIRECTORIES; at++) {
      const extra = join(base, `extra-${at}`);
      mkdirSync(extra);
      await control.add(extra);
    }
    const last = join(base, "last");
    mkdirSync(last);
    await expect(control.add(last)).resolves.toMatchObject({
      reason: `a session holds at most ${MAX_ADDED_DIRECTORIES} added directories`,
    });
  });

  it("reports a failed save and a missing profile instead of claiming success", async () => {
    const { one } = folders();
    await expect(
      profileDirectories(fakePeer("conflict").peer, () => "p1").add(one),
    ).resolves.toEqual({
      ok: false,
      reason: "the profile changed elsewhere; try again",
    });
    await expect(
      profileDirectories(fakePeer("invalid").peer, () => "p1").add(one),
    ).resolves.toEqual({
      ok: false,
      reason: "bad profile",
    });
    await expect(profileDirectories(fakePeer().peer, () => undefined).list()).resolves.toEqual({
      ok: false,
      reason: "no profile is open",
    });
  });
});
