import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keyOf, place, readChangelog, unifiedDiff } from "../src/changelog.ts";

const section = (version: string, line: string) =>
  `## ${version} - 2026-03-01\n\n### Features\n\n- ${line}`;

/** What the host does with a write: the one occurrence of oldText becomes newText. */
function hostApply(old: string, placed: { oldText: string | undefined; newText: string }): string {
  if (placed.oldText === undefined) return placed.newText;
  expect(old.split(placed.oldText).length - 1).toBe(1);
  return old.replace(placed.oldText, () => placed.newText);
}

describe("place", () => {
  const FILE = `# Changelog\n\nAll notable changes.\n\n${section("0.2.0", "second")}\n\n${section("0.1.0", "first")}\n`;

  it("keys headings by version, ignoring brackets, v and case", () => {
    expect(keyOf("## [v1.2.0] - 2026-01-01")).toBe("1.2.0");
    expect(keyOf("## Unreleased")).toBe("unreleased");
  });

  it("a new version goes above the newest release and the host patch gives the same file", () => {
    const placed = place(FILE, section("0.3.0", "third"));
    expect(placed.replaces).toBe(false);
    expect(placed.next.indexOf("## 0.3.0")).toBeLessThan(placed.next.indexOf("## 0.2.0"));
    expect(placed.next.startsWith("# Changelog\n\nAll notable changes.\n\n## 0.3.0")).toBe(true);
    expect(hostApply(FILE, placed)).toBe(placed.next);
    expect(placed.oldText).toBe("## 0.2.0 - 2026-03-01");
  });

  it("goes below an Unreleased section", () => {
    const file = `# Changelog\n\n## Unreleased\n\n- wip\n\n${section("0.1.0", "first")}\n`;
    const placed = place(file, section("0.2.0", "second"));
    const at = (h: string) => placed.next.indexOf(h);
    expect(at("## Unreleased")).toBeLessThan(at("## 0.2.0"));
    expect(at("## 0.2.0")).toBeLessThan(at("## 0.1.0"));
    expect(hostApply(file, placed)).toBe(placed.next);
  });

  it("replaces a section of the same version and leaves the others alone", () => {
    const placed = place(FILE, section("v0.2.0", "rewritten"));
    expect(placed.replaces).toBe(true);
    expect(placed.next).toContain("- rewritten");
    expect(placed.next).not.toContain("- second");
    expect(placed.next).toContain("- first");
    expect(hostApply(FILE, placed)).toBe(placed.next);
    expect(place(placed.next, section("v0.2.0", "rewritten")).next).toBe(placed.next);
  });

  it("replaces the last section too", () => {
    const placed = place(FILE, section("0.1.0", "again"));
    expect(placed.next.endsWith("- again\n")).toBe(true);
    expect(hostApply(FILE, placed)).toBe(placed.next);
  });

  it("a file with no release section gets the notes at its end; an empty file becomes a changelog", () => {
    const plain = "# Changelog\n\nIntro.";
    const placed = place(plain, section("1.0.0", "x"));
    expect(placed.next).toBe(`# Changelog\n\nIntro.\n\n${section("1.0.0", "x")}\n`);
    expect(hostApply(plain, placed)).toBe(placed.next);
    expect(place("", section("1.0.0", "x"))).toMatchObject({
      oldText: undefined,
      next: `# Changelog\n\n${section("1.0.0", "x")}\n`,
    });
  });

  it("extends the anchor until it is unique", () => {
    const file = "# Changelog\n\nnote\n\nnote\n";
    const placed = place(file, section("1.0.0", "x"));
    expect(hostApply(file, placed)).toBe(placed.next);
    const twin = "x\n## 0.1.0\nsame\n\n## 0.1.0b\nsame\n";
    expect(hostApply(twin, place(twin, section("0.2.0", "y")))).toContain("## 0.2.0");
  });
});

describe("unifiedDiff", () => {
  it("shows one hunk with context, and nothing when the file does not change", () => {
    const old = "a\nb\nc\nd\ne\nf\ng\n";
    const diff = unifiedDiff("C.md", old, "a\nb\nc\nX\nd\ne\nf\ng\n", 2);
    expect(diff).toBe("--- a/C.md\n+++ b/C.md\n@@ -2,4 +2,5 @@\n b\n c\n+X\n d\n e");
    expect(unifiedDiff("C.md", old, old, 2)).toBe("");
    expect(unifiedDiff("C.md", old, "a\nb\nc\nX\nd\ne\nf\ng\n", 0)).toBe(
      "--- a/C.md\n+++ b/C.md\n@@ -4,0 +4,1 @@\n+X",
    );
  });

  it("a file that does not exist yet is all additions", () => {
    expect(unifiedDiff("C.md", undefined, "# C\n", 3)).toContain("--- /dev/null");
  });
});

describe("readChangelog", () => {
  it("reads a file, reports a missing one, refuses a way out of the workspace", () => {
    const ws = realpathSync(mkdtempSync(join(tmpdir(), "sypi-notes-cl-")));
    const out = realpathSync(mkdtempSync(join(tmpdir(), "sypi-notes-out-")));
    writeFileSync(join(ws, "CHANGELOG.md"), "hi");
    mkdirSync(join(ws, "docs"));
    symlinkSync(out, join(ws, "link"));
    writeFileSync(join(out, "CHANGELOG.md"), "secret");
    expect(readChangelog(ws, "CHANGELOG.md").text).toBe("hi");
    expect(readChangelog(ws, "docs/CHANGELOG.md").text).toBeUndefined();
    expect(() => readChangelog(ws, "../x.md")).toThrow(/outside/u);
    expect(() => readChangelog(ws, "link/CHANGELOG.md")).toThrow(/outside/u);
    expect(() => readChangelog(ws, "docs")).toThrow(/not a regular file/u);
  });
});
