import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { materializeTasks, resolveTaskTarget } from "../../core/taskstore.ts";
import { createHarness } from "../harness.ts";

function writeOrdnaConfig(cwd: string, value: string): void {
  mkdirSync(join(cwd, ".ordna"));
  writeFileSync(join(cwd, ".ordna", "config.yaml"), `tasksDir: ${value}\n`);
}

describe("core taskstore config", () => {
  it.each(["null", "~", "true", "false", "0", "-1", "2.5"])(
    "rejects non-string tasksDir scalar %s",
    (value) => {
      const h = createHarness();
      writeOrdnaConfig(h.cwd, value);

      expect(() => resolveTaskTarget(h.cwd)).toThrow(/tasksDir must be a nonempty relative path/);
    },
  );

  it("keeps quoted scalar spellings as directory names", () => {
    const h = createHarness();
    writeOrdnaConfig(h.cwd, '"null"');

    expect(resolveTaskTarget(h.cwd).dir).toBe(join(h.cwd, "null"));
  });

  it("rejects a task directory symlink, even when its target is inside the project", () => {
    const h = createHarness();
    const actual = join(h.cwd, "actual-tasks");
    mkdirSync(actual);
    try {
      symlinkSync(actual, join(h.cwd, "linked-tasks"), "dir");
      writeOrdnaConfig(h.cwd, "linked-tasks");

      expect(() => resolveTaskTarget(h.cwd)).toThrow(/tasksDir must be a nonempty relative path/);
    } finally {
      rmSync(join(h.cwd, "linked-tasks"), { recursive: true, force: true });
    }
  });

  it("refuses an external task symlink before task materialization writes through it", () => {
    const h = createHarness();
    const outside = `${h.cwd}-outside`;
    mkdirSync(outside);
    try {
      symlinkSync(outside, join(h.cwd, "linked-tasks"), "dir");
      writeOrdnaConfig(h.cwd, "linked-tasks");

      expect(() => materializeTasks(h.cwd, ["must stay in project"])).toThrow(
        /tasksDir must be a nonempty relative path/,
      );
      expect(existsSync(join(outside, "T-001.md"))).toBe(false);
    } finally {
      rmSync(join(h.cwd, "linked-tasks"), { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
