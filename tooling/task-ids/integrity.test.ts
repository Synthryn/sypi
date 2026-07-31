import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanTaskIntegrity } from "./integrity.ts";

const task = (id: string, status: string, body = ""): string =>
  `---\nid: ${id}\ntitle: ${id}\nstatus: ${status}\ntags: []\ndepends_on: []\n---\n${body}`;

describe("task integrity", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sypi-task-integrity-"));
    mkdirSync(join(root, ".ordna"));
    mkdirSync(join(root, "tasks", "archive"), { recursive: true });
    writeFileSync(join(root, ".ordna", "config.yaml"), "statuses: [todo, doing, done]\n");
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("uses YAML scalars, not regexes, for the configured status", () => {
    writeFileSync(join(root, "tasks", "T-001.md"), task("T-001", "'done'"));
    expect(scanTaskIntegrity(root).findings).toEqual([]);
  });

  it("names a done task with an unchecked acceptance criterion", () => {
    writeFileSync(
      join(root, "tasks", "T-001.md"),
      task("T-001", "done", "## Acceptance Criteria\n\n- [ ] prove it\n"),
    );
    expect(scanTaskIntegrity(root).findings).toEqual([
      { kind: "unchecked-acceptance", path: join(root, "tasks", "T-001.md") },
    ]);
  });

  it("rejects undeclared statuses and epic dependency edges", () => {
    writeFileSync(
      join(root, "tasks", "T-001.md"),
      task("T-001", "todo").replace("tags: []", "tags: [epic]"),
    );
    writeFileSync(
      join(root, "tasks", "T-002.md"),
      task("T-002", "waiting").replace("depends_on: []", "depends_on: [T-001]"),
    );
    expect(scanTaskIntegrity(root).findings).toEqual([
      { kind: "epic-dependency", path: join(root, "tasks", "T-002.md"), epic: "T-001" },
      { kind: "unknown-status", path: join(root, "tasks", "T-002.md"), status: "waiting" },
    ]);
  });

  it("scans archived files without treating numbering overlap as an error", () => {
    writeFileSync(join(root, "tasks", "T-001.md"), task("T-001", "todo"));
    writeFileSync(join(root, "tasks", "archive", "T-001.md"), task("T-001", "done"));
    const result = scanTaskIntegrity(root);
    expect(result.findings).toEqual([]);
    expect(result).toMatchObject({ liveCount: 1, archiveCount: 1 });
  });
});
