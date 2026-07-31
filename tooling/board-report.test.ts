import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildBoardStatusReport } from "./board-report.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function task(id: string, status: string, dependsOn: readonly string[] = []): string {
  return [
    "---",
    `id: ${id}`,
    "title: report fixture",
    `status: ${status}`,
    "assignee: null",
    "priority: medium",
    "tags: []",
    dependsOn.length === 0
      ? "depends_on: []"
      : "depends_on:\n" + dependsOn.map((dep) => `  - ${dep}`).join("\n"),
    "created_at: 2026-07-31",
    "updated_at: 2026-07-31",
    "---",
    "",
  ].join("\n");
}

function board(entries: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-board-report-"));
  roots.push(root);
  for (const [name, content] of Object.entries(entries)) writeFileSync(join(root, name), content);
  return root;
}

describe("board status report", () => {
  it("derives status counts and scheduler eligibility from frontmatter", () => {
    const root = board({
      "T-001.md": task("T-001", "done"),
      "T-002.md": task("T-002", "todo", ["T-001"]),
      "T-003.md": task("T-003", "todo", ["T-004", "T-999"]),
      "T-004.md": task("T-004", "doing"),
      "T-005.md": task("T-005", "blocked"),
      "T-006.md": task("T-006", "backlog"),
    });

    expect(buildBoardStatusReport(root)).toMatchObject({
      schema_revision: 2,
      source_file_count: 6,
      status_counts: { blocked: 1, backlog: 1, todo: 2, doing: 1, done: 1 },
      schedule: {
        ready: ["T-002"],
        dependency_held: [{ id: "T-003", unmetDependencies: ["T-004"] }],
        active: ["T-004"],
        owner_or_external_held: ["T-005"],
        backlog: ["T-006"],
        done: ["T-001"],
      },
    });
  });

  it("keeps receipt stable across directory enumeration order", () => {
    const entries = { "T-010.md": task("T-010", "done"), "T-002.md": task("T-002", "todo") };
    const first = buildBoardStatusReport(board(entries));
    const second = buildBoardStatusReport(board({ ...entries }));
    expect(first.source_receipt).toEqual(second.source_receipt);
  });

  it("rejects malformed status facts instead of publishing a partial schedule", () => {
    const root = board({ "T-001.md": task("T-001", "unplanned") });
    expect(() => buildBoardStatusReport(root)).toThrow('unknown status "unplanned"');
  });
});
