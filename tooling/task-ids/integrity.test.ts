import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanTaskIntegrity } from "./integrity.ts";

const task = (id: string, status: string, body = ""): string =>
  `---\nid: ${id}\ntitle: ${id}\nstatus: ${status}\ntags: []\ndepends_on: []\n---\n${body}`;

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
