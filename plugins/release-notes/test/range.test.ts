import { afterEach, describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/config.ts";
import { readCommits, resolveRange } from "../src/range.ts";
import { history, makeRepo } from "./repo.ts";

let repo = makeRepo();
afterEach(() => repo.remove());

const subjects = async (arg: string, config = DEFAULTS) => {
  const range = await resolveRange(repo.root, arg, config);
  const read = await readCommits(repo.root, range, config);
  return { range, descriptions: read.commits.map((c) => c.description), read };
};

describe("resolveRange", () => {
  it("with nothing given, covers the commits since the newest release tag", async () => {
    repo = history();
    const { range, descriptions } = await subjects("");
    expect(range.label).toBe("v0.2.0..HEAD");
    expect(range.toTag).toBeUndefined();
    expect(range.base?.text).toBe("0.2.0");
    expect(descriptions).toEqual(["dark mode", "crash on start", "update stuff"]);
  });

  it("when HEAD is the newest release, covers that release since the one before it", async () => {
    repo = history();
    repo.git("tag", "v0.3.0");
    const { range, descriptions } = await subjects("");
    expect(range.toTag?.name).toBe("v0.3.0");
    expect(range.label).toBe("v0.2.0..v0.3.0");
    expect(descriptions).toEqual(["dark mode", "crash on start", "update stuff"]);
  });

  it("with no tags, covers the whole history", async () => {
    repo = makeRepo();
    repo.commit("feat: a");
    repo.commit("fix: b");
    const { range, descriptions } = await subjects("");
    expect(range.base).toBeUndefined();
    expect(range.label).toBe("the first commit..HEAD");
    expect(descriptions).toEqual(["a", "b"]);
  });

  it("takes from..to, a lone from, and a tag name for either end", async () => {
    repo = history();
    const both = await subjects("v0.1.0..v0.2.0");
    expect(both.range.toTag?.name).toBe("v0.2.0");
    expect(both.range.endDate).toBe("2026-03-02");
    expect(both.descriptions).toEqual([
      "handle empty input",
      "drop the old flag",
      "explain setup",
      "tidy",
    ]);
    expect((await subjects("v0.2.0")).descriptions).toHaveLength(3);
    expect((await subjects("v0.2.0..")).descriptions).toHaveLength(3);
  });

  it("tagPattern picks which tags are releases and sorts by version, not name", async () => {
    repo = history();
    repo.git("tag", "v0.10.0", "HEAD~1");
    repo.git("tag", "app-9.9.9", "HEAD~1");
    expect((await resolveRange(repo.root, "", DEFAULTS)).label).toBe("v0.10.0..HEAD");
    const only = { ...DEFAULTS, tagPattern: "^app-" };
    expect((await resolveRange(repo.root, "", only)).label).toBe("app-9.9.9..HEAD");
  });

  it("refuses bad ranges, unknown refs and option-looking refs", async () => {
    repo = history();
    for (const arg of ["a..b..c", "..v0.2.0", "v0.1.0...v0.2.0", "nope", "--all", "v0.1.0..nope"])
      await expect(resolveRange(repo.root, arg, DEFAULTS)).rejects.toThrow(
        /revision|commit|Use \/release-notes/u,
      );
    await expect(resolveRange("/private/tmp", "", DEFAULTS)).rejects.toThrow(
      /not inside a git repository/u,
    );
  });
});

describe("readCommits", () => {
  it("lists a pull request merge once, under its title, instead of its branch commits", async () => {
    repo = makeRepo();
    repo.commit("feat: base");
    repo.git("tag", "v1.0.0");
    repo.git("checkout", "-q", "-b", "dark");
    repo.commit("wip");
    repo.commit("fix typo");
    repo.git("checkout", "-q", "main");
    repo.git(
      "merge",
      "--no-ff",
      "-q",
      "dark",
      "-m",
      "Merge pull request #12 from ada/dark",
      "-m",
      "feat(ui): dark mode",
    );
    repo.git("checkout", "-q", "-b", "side");
    repo.commit("fix: side one");
    repo.git("checkout", "-q", "main");
    repo.git("merge", "--no-ff", "-q", "side", "-m", "Merge branch 'side'");
    const { read } = await subjects("");
    expect(read.commits.map((c) => [c.kind, c.description, c.refs])).toEqual([
      ["feat", "dark mode", [12]],
      ["fix", "side one", []],
    ]);
  });

  it("maxCommits keeps the newest commits and says so", async () => {
    repo = history();
    const config = { ...DEFAULTS, maxCommits: 2 };
    const { read } = await subjects("v0.2.0", config);
    expect(read.truncated).toBe(true);
    expect(read.commits.map((c) => c.description)).toEqual(["crash on start", "update stuff"]);
    expect((await subjects("v0.2.0", { ...DEFAULTS, maxCommits: 3 })).read.truncated).toBe(false);
  });
});
