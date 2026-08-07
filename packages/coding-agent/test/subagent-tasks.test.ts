import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collisionReport, listTasks, renderCollisionReport } from "../src/core/subagent-tasks.ts";

function writeTask(dir: string, id: string, status = "todo"): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.md`), `---\nid: ${id}\nstatus: ${status}\n---\n\nbody\n`);
}

describe("listTasks", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      // Some fixtures lock down a subpath; restore before recursive removal.
      chmodSync(root, 0o755);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns an empty result with no errors for a genuinely empty board", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-tasks-empty-"));
    roots.push(dir);

    const result = listTasks(dir);

    expect(result).toEqual({ tasks: [], errors: [] });
  });

  // Root ignores permission bits, so chmod 0o000 never makes a directory
  // unreadable there and these tests would pass without exercising anything.
  it.skipIf(process.getuid?.() === 0)(
    "reports an unreadable board directory instead of a clean empty board",
    () => {
      const root = mkdtempSync(join(tmpdir(), "sypi-tasks-locked-"));
      roots.push(root);
      const dir = join(root, "tasks");
      mkdirSync(dir, { recursive: true });
      chmodSync(dir, 0o000);

      const result = listTasks(dir);

      expect(result.tasks).toEqual([]);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatch(/^tasks: /);

      chmodSync(dir, 0o755);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "reports a ticket file that fails to read instead of silently skipping it",
    () => {
      const root = mkdtempSync(join(tmpdir(), "sypi-tasks-locked-file-"));
      roots.push(root);
      writeTask(root, "T-1");
      const lockedFile = join(root, "T-2.md");
      writeFileSync(lockedFile, "---\nid: T-2\nstatus: todo\n---\n\nbody\n");
      chmodSync(lockedFile, 0o000);

      const result = listTasks(root);

      expect(result.tasks.map((t) => t.id)).toEqual(["T-1"]);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain("T-2.md");

      chmodSync(lockedFile, 0o644);
    },
  );
});

describe("collisionReport / renderCollisionReport", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      chmodSync(root, 0o755);
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Root ignores permission bits, so chmod 0o000 never makes a directory
  // unreadable there and this test would pass without exercising anything.
  it.skipIf(process.getuid?.() === 0)(
    "surfaces a board read failure in the rendered report instead of an empty-board message",
    () => {
      const root = mkdtempSync(join(tmpdir(), "sypi-collision-locked-"));
      roots.push(root);
      const ordnaDir = join(root, ".ordna");
      mkdirSync(ordnaDir, { recursive: true });
      writeFileSync(join(ordnaDir, "config.yaml"), "tasksDir: tasks\n");
      const tasksDir = join(root, "tasks");
      mkdirSync(tasksDir, { recursive: true });
      chmodSync(tasksDir, 0o000);

      const report = collisionReport(root);
      expect(report.errors).toHaveLength(1);
      expect(report.errors[0]).toMatch(/^tasks: /);

      const rendered = renderCollisionReport(report);
      expect(rendered).not.toBe("no tasks found to analyze");
      expect(rendered).toContain(report.errors[0]);

      chmodSync(tasksDir, 0o755);
    },
  );
});
