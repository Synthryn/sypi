import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanTaskIntegrity } from "./integrity.ts";

const task = (id: string, status: string, body = ""): string =>
  `---\nid: ${id}\ntitle: ${id}\nstatus: ${status}\nassignee: null\npriority: null\ntags: []\ndepends_on: []\ncreated_at: 2026-07-31\nupdated_at: 2026-07-31\n---\n${body}`;

const firstFixtureId = ["T", "001"].join("-");
const secondFixtureId = ["T", "002"].join("-");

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
    writeFileSync(join(root, "tasks", `${firstFixtureId}.md`), task(firstFixtureId, "'done'"));
    expect(scanTaskIntegrity(root).findings).toEqual([]);
  });

  it("rejects incomplete task metadata", () => {
    const path = join(root, "tasks", `${firstFixtureId}.md`);
    writeFileSync(path, task(firstFixtureId, "todo").replace("title: T-001\n", ""));
    expect(scanTaskIntegrity(root).findings).toEqual([
      {
        kind: "invalid-frontmatter",
        path,
        detail: "title: expected string",
      },
    ]);
  });

  it("rejects invalid task dates", () => {
    const path = join(root, "tasks", `${firstFixtureId}.md`);
    writeFileSync(
      path,
      task(firstFixtureId, "todo").replace("updated_at: 2026-07-31", "updated_at: 2026-02-30"),
    );
    expect(scanTaskIntegrity(root).findings).toEqual([
      {
        kind: "invalid-frontmatter",
        path,
        detail: "updated_at: expected calendar date",
      },
    ]);
  });

  it("requires canonical metadata and ordered task dates", () => {
    const path = join(root, "tasks", `${firstFixtureId}.md`);
    writeFileSync(
      path,
      task(firstFixtureId, "todo").replace("updated_at: 2026-07-31", "updated_at: 2026-07-30"),
    );
    expect(scanTaskIntegrity(root).findings).toEqual([
      {
        kind: "invalid-frontmatter",
        path,
        detail: "updated_at: must not precede created_at",
      },
    ]);
  });

  it("names a done task with an unchecked acceptance criterion", () => {
    writeFileSync(
      join(root, "tasks", `${firstFixtureId}.md`),
      task(firstFixtureId, "done", "## Acceptance Criteria\n\n- [ ] prove it\n"),
    );
    expect(scanTaskIntegrity(root).findings).toEqual([
      { kind: "unchecked-acceptance", path: join(root, "tasks", `${firstFixtureId}.md`) },
    ]);
  });

  it("rejects undeclared statuses and epic dependency edges", () => {
    writeFileSync(
      join(root, "tasks", `${firstFixtureId}.md`),
      task(firstFixtureId, "todo").replace("tags: []", "tags: [epic]"),
    );
    writeFileSync(
      join(root, "tasks", `${secondFixtureId}.md`),
      task(secondFixtureId, "waiting").replace("depends_on: []", `depends_on: [${firstFixtureId}]`),
    );
    expect(scanTaskIntegrity(root).findings).toEqual([
      {
        kind: "epic-dependency",
        path: join(root, "tasks", `${secondFixtureId}.md`),
        epic: firstFixtureId,
      },
      {
        kind: "unknown-status",
        path: join(root, "tasks", `${secondFixtureId}.md`),
        status: "waiting",
      },
    ]);
  });

  it("scans archived files without treating numbering overlap as an error", () => {
    writeFileSync(join(root, "tasks", `${firstFixtureId}.md`), task(firstFixtureId, "todo"));
    writeFileSync(
      join(root, "tasks", "archive", `${firstFixtureId}.md`),
      task(firstFixtureId, "done"),
    );
    const result = scanTaskIntegrity(root);
    expect(result.findings).toEqual([]);
    expect(result).toMatchObject({ liveCount: 1, archiveCount: 1 });
  });
});
