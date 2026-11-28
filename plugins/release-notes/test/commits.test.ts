import { describe, expect, it } from "vitest";
import { parseCommit, pullRequestMerge, suggestBump, type Raw } from "../src/commits.ts";
import { DEFAULTS } from "../src/config.ts";
import { compareSemver, nextVersion, semverOf } from "../src/semver.ts";

const raw = (subject: string, body = "", parents = 1): Raw => ({
  hash: "a".repeat(40),
  parents,
  author: "Ada",
  subject,
  body,
});

function mustSemver(name: string) {
  const found = semverOf(name);
  if (!found) throw new Error(`no version in ${name}`);
  return found;
}

describe("parseCommit", () => {
  it("reads type, scope, description and a trailing pull request number", () => {
    expect(parseCommit(raw("feat(ui): dark mode (#9)", "Closes #3 and fixes #4"))).toMatchObject({
      kind: "feat",
      scope: "ui",
      description: "dark mode",
      breaking: false,
      refs: [9, 3, 4],
    });
  });

  it("`!` and a BREAKING CHANGE footer both mark a breaking change; the footer is kept", () => {
    expect(parseCommit(raw("feat!: drop flag")).breaking).toBe(true);
    const footer = parseCommit(
      raw("fix: x", "why\n\nBREAKING CHANGE: --old is\n  gone\n\nRefs: 1"),
    );
    expect(footer.breaking).toBe(true);
    expect(footer.breakingNote).toBe("--old is gone");
  });

  it("an unknown type or free text is `other` and keeps its whole subject", () => {
    expect(parseCommit(raw("wip: thing"))).toMatchObject({
      kind: "other",
      description: "wip: thing",
    });
    expect(parseCommit(raw("update stuff"))).toMatchObject({ kind: "other", scope: "" });
  });

  it("a pull request merge takes its title and number from the merge", () => {
    const merge = raw("Merge pull request #12 from ada/dark", "\nfix(ui): contrast\n\nmore", 2);
    const pr = pullRequestMerge(merge);
    expect(pr).toEqual({ number: 12, title: "fix(ui): contrast" });
    expect(parseCommit(merge, pr)).toMatchObject({ kind: "fix", scope: "ui", refs: [12] });
    expect(
      pullRequestMerge(raw("Merge pull request 'feat: a' (#7) from x/y into main", "", 2)),
    ).toEqual({
      number: 7,
      title: "feat: a",
    });
    expect(pullRequestMerge(raw("Merge branch 'dev'", "", 2))).toBeUndefined();
    expect(pullRequestMerge(raw("Merge pull request #1 from a/b", "", 1))).toBeUndefined();
  });
});

describe("suggestBump", () => {
  const commits = (...subjects: string[]) => subjects.map((s) => parseCommit(raw(s)));
  const one = semverOf("v1.2.3");
  const zero = semverOf("v0.2.3");

  it("breaking > feature > fix > nothing", () => {
    expect(suggestBump(commits("feat!: a", "feat: b"), one, DEFAULTS)).toBe("major");
    expect(suggestBump(commits("feat: b", "fix: c"), one, DEFAULTS)).toBe("minor");
    expect(suggestBump(commits("fix: c", "docs: d"), one, DEFAULTS)).toBe("patch");
    expect(suggestBump(commits("docs: d", "chore: e"), one, DEFAULTS)).toBe("none");
    expect(suggestBump([], one, DEFAULTS)).toBe("none");
  });

  it("preOneBreaking decides what a breaking change means before 1.0.0", () => {
    expect(suggestBump(commits("fix!: a"), zero, DEFAULTS)).toBe("minor");
    expect(suggestBump(commits("fix!: a"), zero, { ...DEFAULTS, preOneBreaking: "major" })).toBe(
      "major",
    );
    expect(suggestBump(commits("fix!: a"), one, DEFAULTS)).toBe("major");
  });
});

describe("semver", () => {
  it("finds the version in a tag name and orders releases above their pre-releases", () => {
    const sorted = ["v1.2.0-rc.2", "v1.10.0", "v1.2.0", "app-1.2.0-rc.10", "v1.9.9"]
      .map((n) => mustSemver(n))
      .toSorted(compareSemver)
      .map((v) => v.text);
    expect(sorted).toEqual(["1.2.0-rc.2", "1.2.0-rc.10", "1.2.0", "1.9.9", "1.10.0"]);
    expect(semverOf("latest")).toBeUndefined();
  });

  it("nextVersion raises one part; a pre-release becomes its release", () => {
    const base = mustSemver("1.2.3");
    expect(nextVersion(base, "major")).toBe("2.0.0");
    expect(nextVersion(base, "minor")).toBe("1.3.0");
    expect(nextVersion(base, "patch")).toBe("1.2.4");
    expect(nextVersion(mustSemver("1.3.0-rc.1"), "minor")).toBe("1.3.0");
  });
});
