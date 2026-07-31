/**
 * Tracker-id hygiene, enforced: ticket ids are internal working state and
 * never belong in tracked file content or a commit subject — the tracker
 * is not part of the shipped artifact.
 *
 * The task-store code and its callers are the sole exemption: they implement
 * and test the generic `PREFIX-NUMBER` task-id format as their own shipped
 * default behavior — a fixture like `T-001` there is sample data for a feature
 * that works on any prefix, not a reference to one of our own tickets.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TRACKER_ID = /(^|[^A-Za-z0-9])T-[0-9]{3,}([^0-9]|$)/;

/** Paths exempt from the scan: vendored upstream, and the code and tests that
 * ship the generic id format itself (see file header). */
const EXEMPT = [
  "packages/",
  "core/taskstore.ts",
  "extensions/sypi-plan/",
  "extensions/sypi-tasks/",
  "test/core/plan.test.ts",
  "test/core/taskstore.test.ts",
  "tooling/task-ids/check-ids.test.ts",
  "tooling/task-ids/scan.test.ts",
];

/**
 * Files we authored that happen to live inside the vendored tree. The blanket
 * exemption above exists for inherited source, and this one is not — it is our
 * own record of what was vendored and why, so our own rules apply to it.
 */
const OURS_INSIDE_INHERITED = ["packages/UPSTREAM.md"];

/**
 * This file states the rule and feeds the hook a rejectable subject, so it
 * cannot describe what it forbids without containing it. Exempting itself is
 * the honest resolution; spelling the ids in pieces to slip the regex would
 * hide the fixtures from the reader to satisfy the scanner.
 */
const SELF = "test/tracker-ids.test.ts";

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files"], { encoding: "utf8", cwd: ROOT })
    .trim()
    .split("\n")
    .filter(
      (f) =>
        f !== SELF &&
        (OURS_INSIDE_INHERITED.includes(f) || !EXEMPT.some((prefix) => f.startsWith(prefix))),
    );
}

function offenders(files: readonly string[]): string[] {
  const out: string[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), "utf8");
    } catch {
      continue;
    }
    text.split("\n").forEach((line, i) => {
      const match = TRACKER_ID.exec(line);
      if (match) out.push(`${file}:${i + 1} — ${match[0].trim()}`);
    });
  }
  return out;
}

describe("tracker-id hygiene", () => {
  it("no ticket ids in tracked files outside the task-tool extensions", () => {
    const bad = offenders(trackedFiles());
    expect(
      bad,
      `Ticket ids are internal tracker state — reword the comment/description ` +
        `to explain the change in its own words.\n\n${bad.join("\n")}`,
    ).toEqual([]);
  });

  it("the commit-msg hook rejects a subject that references a tracker id", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-commit-msg-"));
    try {
      const msgFile = join(dir, "MSG");
      writeFileSync(msgFile, "fix(hashline): patch the anchor resolver for T-404\n");
      expect(() =>
        execFileSync("sh", [join(ROOT, "scripts/git-hooks/commit-msg"), msgFile], {
          stdio: ["ignore", "ignore", "pipe"],
        }),
      ).toThrow(/Command failed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the commit-msg hook accepts a clean Conventional Commits subject", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-commit-msg-"));
    try {
      const msgFile = join(dir, "MSG");
      writeFileSync(msgFile, "fix(hashline): patch the anchor resolver\n");
      expect(() =>
        execFileSync("sh", [join(ROOT, "scripts/git-hooks/commit-msg"), msgFile], {
          stdio: "ignore",
        }),
      ).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
