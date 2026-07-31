import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { materializeTasks, resolveTaskTarget } from "../../core/taskstore.ts";
import { createHarness } from "../harness.ts";

const execFileAsync = promisify(execFile);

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

  it("does not adopt a bare task root from a linked task file", () => {
    const h = createHarness();
    const outside = mkdtempSync(join(tmpdir(), "sypi-bare-task-outside-"));
    const tasks = join(h.cwd, "tasks");
    const target = join(outside, "T-001.md");
    mkdirSync(tasks);
    writeFileSync(target, "---\nid: T-001\nstatus: todo\n---\nexternal\n");
    symlinkSync(target, join(tasks, "T-001.md"));

    try {
      expect(resolveTaskTarget(h.cwd).root).toBeUndefined();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("allocates distinct leaves for concurrent materializers", async () => {
    const h = createHarness();
    writeOrdnaConfig(h.cwd, "tasks");
    const moduleUrl = new URL("../../core/taskstore.ts", import.meta.url).href;
    const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
    const script = `
      const { materializeTasks } = await import(${JSON.stringify(moduleUrl)});
      materializeTasks(process.env.TASK_ROOT, ["concurrent task"]);
    `;
    await Promise.all(
      Array.from({ length: 8 }, () =>
        execFileAsync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
          cwd: repoRoot,
          env: { ...process.env, TASK_ROOT: h.cwd },
        }),
      ),
    );

    expect(readdirSync(join(h.cwd, "tasks")).toSorted()).toEqual(
      Array.from({ length: 8 }, (_, index) => `T-${String(index + 1).padStart(3, "0")}.md`),
    );
  }, 30_000);

  it("does not follow a leaf symlink swapped in before create", () => {
    const h = createHarness();
    writeOrdnaConfig(h.cwd, "tasks");
    mkdirSync(join(h.cwd, "tasks"));
    const outside = mkdtempSync(join(tmpdir(), "sypi-task-outside-"));
    const target = join(outside, "sentinel.md");
    const candidate = join(h.cwd, "tasks", "T-001.md");
    writeFileSync(target, "outside stays unchanged");
    let swapped = false;
    try {
      const ids = materializeTasks(h.cwd, ["safe task"], {
        beforeCreate: (path) => {
          if (swapped) return;
          swapped = true;
          symlinkSync(target, path);
        },
      });

      expect(ids).toEqual(["T-002"]);
      expect(readFileSync(target, "utf8")).toBe("outside stays unchanged");
      expect(readFileSync(candidate, "utf8")).toBe("outside stays unchanged");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
