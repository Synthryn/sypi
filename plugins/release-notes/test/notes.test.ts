import { describe, expect, it } from "vitest";
import { parseCommit } from "../src/commits.ts";
import { DEFAULTS, configuration } from "../src/config.ts";
import { entriesOf, render, titleOf, type Title } from "../src/notes.ts";
import { parsePolish, polishTask, selection } from "../src/polish.ts";
import type { Range } from "../src/range.ts";
import { semverOf, type Semver } from "../src/semver.ts";

const HASH = "abcdef0123456789".repeat(2) + "abcdef01";
const commit = (subject: string, body = "") =>
  parseCommit({ hash: HASH, parents: 1, author: "Ada", subject, body });
const COMMITS = [
  commit("feat(ui): dark mode (#9)"),
  commit("fix: crash on start"),
  commit("feat!: drop flag", "BREAKING CHANGE: use --new"),
  commit("docs: setup"),
  commit("chore: deps"),
  commit("update stuff"),
];
const TITLE: Title = { text: "1.3.0", date: "2026-03-01", suggested: "1.3.0" };
const draft = (config = DEFAULTS) => render(entriesOf(COMMITS, config), TITLE, undefined, config);

describe("render", () => {
  it("groups by section in a fixed order, breaking first, with the breaking note nested", () => {
    expect(draft()).toBe(
      [
        "## 1.3.0 - 2026-03-01",
        "### Breaking changes",
        "- drop flag\n  - use --new",
        "### Features",
        "- **ui:** dark mode (#9)",
        "### Bug fixes",
        "- crash on start",
        "### Documentation",
        "- setup",
      ].join("\n\n"),
    );
  });

  it("include chooses the listed types; breaking changes always stay", () => {
    const text = draft({ ...DEFAULTS, include: ["fix", "other", "chore"] });
    expect(text).toContain("### Chores");
    expect(text).toContain("### Other changes\n\n- update stuff");
    expect(text).not.toContain("### Features");
    expect(text).toContain("### Breaking changes");
    expect(draft({ ...DEFAULTS, include: [] })).not.toContain("### Bug fixes");
  });

  it("showScopes, showHashes, showAuthors, showDate and repoUrl change the lines", () => {
    const text = draft({
      ...DEFAULTS,
      showScopes: false,
      showHashes: true,
      showAuthors: true,
      showDate: false,
      repoUrl: "https://example.com/acme/app",
    });
    expect(text.startsWith("## 1.3.0\n")).toBe(true);
    expect(text).toContain(
      "- dark mode ([#9](https://example.com/acme/app/issues/9)) (`abcdef0`) - Ada",
    );
  });

  it("says so when nothing is listed", () => {
    expect(render([], TITLE, undefined, DEFAULTS)).toContain("_No notable changes._");
  });

  it("polished wording replaces the description but keeps scope and references; highlights follow the heading", () => {
    const entries = entriesOf(COMMITS, DEFAULTS);
    const feat = entries.find((e) => e.section === "feat");
    const text = render(
      entries,
      TITLE,
      {
        texts: new Map([[feat?.id ?? "", "Dark mode for the whole interface"]]),
        highlights: "A big release.",
      },
      DEFAULTS,
    );
    expect(text).toContain("## 1.3.0 - 2026-03-01\n\nA big release.\n\n### Breaking");
    expect(text).toContain("- **ui:** Dark mode for the whole interface (#9)");
    expect(text).toContain("- crash on start");
  });
});

const range = (toTag?: string): Range => ({
  from: "a",
  to: "b",
  toTag: toTag ? { name: toTag, commit: "b", version: semverOf(toTag) as Semver } : undefined,
  base: semverOf("v1.2.0"),
  endDate: "2026-02-02",
  label: "x",
});

describe("titleOf", () => {
  it("a tagged range is that release, dated by its commit", () => {
    expect(titleOf(range("v1.3.0"), "minor", DEFAULTS, "2026-09-09")).toMatchObject({
      text: "1.3.0",
      date: "2026-02-02",
    });
  });

  it("an untagged range is headed with the suggested version, or Unreleased by setting or without one", () => {
    expect(titleOf(range(), "minor", DEFAULTS, "2026-09-09")).toMatchObject({
      text: "1.3.0",
      date: "2026-09-09",
      suggested: "1.3.0",
    });
    expect(titleOf(range(), "major", DEFAULTS, "x").text).toBe("2.0.0");
    const unreleased = titleOf(range(), "minor", { ...DEFAULTS, heading: "unreleased" }, "x");
    expect(unreleased).toMatchObject({ text: "Unreleased", date: undefined, suggested: "1.3.0" });
    expect(titleOf(range(), "none", DEFAULTS, "x")).toMatchObject({
      text: "Unreleased",
      suggested: undefined,
    });
  });
});

describe("polish", () => {
  const entries = entriesOf(COMMITS, DEFAULTS);
  const ids = entries.map((e) => e.id);

  it("the task carries the entries and the reply shape; highlights are asked only when enabled", () => {
    const task = polishTask(entries, "v1..HEAD", DEFAULTS);
    expect(task).toMatch(/^Polish these release notes/u);
    expect(task).toContain(`${ids[2]} [Breaking changes] drop flag -- breaking: use --new`);
    expect(task).toContain('"highlights"');
    expect(polishTask(entries, "x", { ...DEFAULTS, highlights: false })).not.toContain(
      '"highlights"',
    );
  });

  it("keeps usable rewrites, drops unknown ids and unusable texts, and tolerates a disclosure and fences", () => {
    const reply = `Handoff {note}\n\`\`\`json\n${JSON.stringify({
      highlights: "Dark mode  arrives.",
      entries: [
        { id: ids[1], text: "- Dark mode\n everywhere" },
        { id: "e99", text: "ghost" },
        { id: ids[2], text: "" },
        { id: ids[3], text: "x".repeat(500) },
        { id: ids[4], text: 5 },
      ],
    })}\n\`\`\``;
    const { polish, rejected } = parsePolish(reply, entries, DEFAULTS);
    expect([...polish.texts]).toEqual([[ids[1], "Dark mode everywhere"]]);
    expect(polish.highlights).toBe("Dark mode arrives.");
    expect(rejected).toBe(4);
    expect(parsePolish(reply, entries, { ...DEFAULTS, highlights: false }).polish.highlights).toBe(
      "",
    );
  });

  it("refuses a reply with nothing usable", () => {
    expect(() => parsePolish("I cannot.", entries, DEFAULTS)).toThrow(/no entries/u);
    expect(() =>
      parsePolish('{"entries": [{"id": "zz", "text": "a"}]}', entries, DEFAULTS),
    ).toThrow(/no usable/u);
  });

  it("selection stops at the request size and reports how many were left", () => {
    const many = entriesOf(
      Array.from({ length: 2000 }, (_, i) => commit(`feat: ${"w".repeat(60)} ${i}`)),
      DEFAULTS,
    );
    const { sent, left } = selection(many);
    expect(sent.length).toBeGreaterThan(100);
    expect(sent.length + left).toBe(2000);
  });
});

describe("configuration", () => {
  it("accepts a partial object and rejects values outside their ranges", () => {
    expect(configuration({ maxCommits: 5, repoUrl: "https://x.io/a/b/" })).toMatchObject({
      maxCommits: 5,
      repoUrl: "https://x.io/a/b",
    });
    for (const bad of [
      { maxCommits: 0 },
      { include: ["nonsense"] },
      { include: ["feat", "feat"] },
      { repoUrl: "ftp://x" },
      { tagPattern: "(" },
      { changelogPath: "../x" },
      { changelogPath: "/etc/x" },
      { heading: "both" },
      { role: "bad role" },
      { colour: 1 },
    ])
      expect(() => configuration(bad)).toThrow(/Invalid release-notes configuration/u);
  });
});
