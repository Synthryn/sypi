/**
 * sypi-tasks — native markdown store: ordna byte-compatible
 * round-trip, repo-agnostic store detection (interop vs native ~/.pi),
 * mixed-prefix ids, dependency-edge hiding, the `/tasks board` Kanban, and the
 * `tasks` tool + `/tasks` command (multi-column board with modal actions). Temp
 * dirs only; never the repo's real tasks/ or a real ~/.sypi.
 */
import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  Form,
  SearchablePicker,
  type ExtensionContext,
  projectStateKey,
  type Theme,
} from "@synthryn/sypi-coding-agent/extension-api";

import {
  TUI,
  type Component,
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../../test/harness.ts";
import { RecordingTerminal } from "../../../../tui/test/recording-terminal.ts";
import { cardLabel, createTaskKanban, KANBAN_HINT, PLAIN_STYLE, renderKanban } from "./board.ts";
import { findOrdnaRoot, readConfig } from "./config.ts";
import { parseTask, serializeTask, type TaskMeta } from "./frontmatter.ts";
import { taskFilterItems } from "./kanban-support.ts";
import {
  assignTask,
  blockingDeps,
  buildBoard,
  commitTasks,
  createTask,
  type ExecFn,
  isBlocked,
  listTasks,
  listTasksWithDiagnostics,
  materializeTasks,
  moveTask,
  nextId,
  normalizeId,
  openStore,
  readTask,
  reconcile,
  TEMPLATE_BODY,
  terminalStatus,
  updateTask,
  utcToday,
  visibleTasks,
  writeTask,
} from "./store.ts";
import { parseYamlBlock } from "./yaml.ts";
import extension, {
  BOARD_HINT,
  type BoardAction,
  buildTaskRows,
  createTaskKanbanBoard,
  createTaskModal,
  createTaskBoard,
} from "./index.ts";

const CONFIG_YAML = `# Ordna config — all keys optional.
storage: file
tasksDir: tasks
schema: ordna
statuses: [todo, doing, done]
idPrefix: T
zeroPaddedIds: 3
webPort: 7420
`;

const FIXTURE_PLAIN = `---
id: T-032
title: Add jpi CLI alias (rename/alias sypi)
status: doing
assignee: null
priority: low
tags:
  - cli
depends_on: []
created_at: 2026-07-14
updated_at: 2026-07-14
---

## Goal

Invoke the CLI as \`jpi\` (short), not only \`sypi\`.

## Progress
`;

const FIXTURE_QUOTED = `---
id: T-002
title: "CLI: colon title — with dash"
status: todo
assignee: alice
priority: high
tags:
  - cli
  - sync
depends_on: []
created_at: 2026-07-14
updated_at: 2026-07-14
---

## Goal

## Acceptance Criteria

- [ ]

## Notes

## Progress
`;

const FIXTURE_SINGLE_QUOTED = `---
id: T-003
title: 'Title with "quotes" and #hash'
status: todo
assignee: jarod
priority: null
tags: []
depends_on:
  - T-001
created_at: 2026-07-14
updated_at: 2026-07-14
---

## Goal
`;

const FIXTURE_FOLDED = `---
id: T-038
title: "Subagents: per-agent model+effort roster, configurable, gated by authed
  providers"
status: todo
assignee: null
priority: high
tags:
  - subagents
depends_on: []
created_at: 2026-07-14
updated_at: 2026-07-14
---

## Goal
`;

const FIXTURE_FOLDED_PLAIN = `---
id: T-050
title: Generate quarterly usage and billing summary reports for all tenants
  across regions
status: todo
assignee: null
priority: null
tags: []
depends_on: []
created_at: 2026-07-14
updated_at: 2026-07-14
---

## Goal
`;

const LONG_PLAIN_TITLE =
  "Generate quarterly usage and billing summary reports for all tenants across regions";
const execFileAsync = promisify(execFile);

/** A minimal interop project (`.ordna/config.yaml` + `tasks/`) in a temp dir. */
function makeProject(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-tasks-"));
  mkdirSync(join(root, ".ordna"));
  writeFileSync(join(root, ".ordna", "config.yaml"), CONFIG_YAML);
  mkdirSync(join(root, "tasks"));
  return root;
}

/** Serialize a task md from partial meta (dated 2026-07-14 unless overridden). */
function taskMd(over: Partial<TaskMeta> & { id: string; title: string }): string {
  const meta: TaskMeta = {
    id: over.id,
    title: over.title,
    status: over.status ?? "todo",
    assignee: over.assignee ?? null,
    priority: over.priority ?? null,
    tags: over.tags ?? [],
    depends_on: over.depends_on ?? [],
    created_at: over.created_at ?? "2026-07-14",
    updated_at: over.updated_at ?? "2026-07-14",
  };
  return serializeTask({ meta, body: TEMPLATE_BODY });
}

/** Write a task file straight into a store's tasksDir. */
function seed(tasksDir: string, over: Partial<TaskMeta> & { id: string; title: string }): void {
  writeFileSync(join(tasksDir, `${over.id}.md`), taskMd(over));
}

/** git-init a repo at `root` with a deterministic identity; returns a git runner. */
function initGit(root: string): (args: string[]) => string {
  const git = (args: string[]): string =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  git(["init", "-q"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "test"]);
  git(["config", "commit.gpgsign", "false"]);
  return git;
}

/** A host exec seam whose every call reports failure. */
const failingGitExec: ExecFn = async () => ({
  stdout: "",
  stderr: "fatal: not a git repository",
  code: 128,
  killed: false,
});

/** Stands in for the host exec seam, running the command for real. */
const realGitExec: ExecFn = async (command, args) => {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { encoding: "utf8" });
    return { stdout, stderr, code: 0, killed: false };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
      code: failure.code ?? 1,
      killed: false,
    };
  }
};

describe("yaml subset", () => {
  it("parses scalars, flow seqs, block seqs, comments", () => {
    const record = parseYamlBlock(
      "# header\nname: hello world\nport: 7420\nflag: true\nnothing: null\n" +
        "flow: [a, b]\nblock:\n  - one\n  - two\ninline: value # comment\n",
    );
    expect(record).toEqual({
      name: "hello world",
      port: 7420,
      flag: true,
      nothing: null,
      flow: ["a", "b"],
      block: ["one", "two"],
      inline: "value",
    });
  });

  it("still rejects indented nested keys (unsupported syntax, not a fold)", () => {
    expect(() => parseYamlBlock("a: b\n  nested: x\n")).toThrow(/cannot parse/);
  });
});

describe("task board SDK boundary", () => {
  it("uses public theme and TUI helpers rather than core representations", () => {
    const source = readFileSync(new URL("./board.ts", import.meta.url), "utf8");
    expect(source).toContain('from "@synthryn/sypi-coding-agent/extension-api"');
    expect(source).toContain('from "@synthryn/sypi-tui"');
    expect(source).not.toContain('from "@synthryn/sypi-coding-agent"');
    expect(source).not.toContain('from "../../core/markdown.ts"');
    expect(source).not.toContain('from "../../core/width.ts"');
  });

  it("takes task command theme helpers from the public extension SDK", () => {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(source).toContain('from "@synthryn/sypi-coding-agent/extension-api"');
    expect(source).not.toContain('from "@synthryn/sypi-coding-agent"');
  });
});

describe("frontmatter round-trip", () => {
  it.each([
    ["plain", FIXTURE_PLAIN],
    ["double-quoted title", FIXTURE_QUOTED],
    ["single-quoted title", FIXTURE_SINGLE_QUOTED],
    ["folded long title", FIXTURE_FOLDED],
    ["folded long plain title", FIXTURE_FOLDED_PLAIN],
  ])("is byte-compatible: %s", (_label, fixture) => {
    expect(serializeTask(parseTask(fixture))).toBe(fixture);
  });

  it("unfolds folded titles and canonicalizes over-quoting like upstream", () => {
    expect(parseTask(FIXTURE_FOLDED).meta.title).toBe(
      "Subagents: per-agent model+effort roster, configurable, gated by authed providers",
    );
    expect(parseTask(FIXTURE_FOLDED_PLAIN).meta.title).toBe(LONG_PLAIN_TITLE);
    const overQuoted = FIXTURE_PLAIN.replace(
      "title: Add jpi CLI alias (rename/alias sypi)",
      'title: "Add jpi CLI alias (rename/alias sypi)"',
    );
    expect(serializeTask(parseTask(overQuoted))).toBe(FIXTURE_PLAIN);
  });

  it("parses the typed fields", () => {
    const doc = parseTask(FIXTURE_QUOTED);
    expect(doc.meta.title).toBe("CLI: colon title — with dash");
    expect(doc.meta.assignee).toBe("alice");
    expect(doc.meta.priority).toBe("high");
    expect(doc.meta.tags).toEqual(["cli", "sync"]);
    expect(parseTask(FIXTURE_PLAIN).meta.assignee).toBeNull();
    expect(parseTask(FIXTURE_SINGLE_QUOTED).meta.depends_on).toEqual(["T-001"]);
  });
});

describe("config", () => {
  it("reads the real config shape with defaults for missing keys", () => {
    const root = makeProject();
    expect(readConfig(root)).toEqual({
      storage: "file",
      tasksDir: "tasks",
      statuses: ["todo", "doing", "done"],
      idPrefix: "T",
      zeroPaddedIds: 3,
    });
    writeFileSync(join(root, ".ordna", "config.yaml"), "idPrefix: J\n");
    expect(readConfig(root).idPrefix).toBe("J");
  });

  it("rejects non-file storage; finds root from nested dirs", () => {
    const root = makeProject();
    writeFileSync(join(root, ".ordna", "config.yaml"), "storage: hybrid\n");
    expect(() => readConfig(root)).toThrow(/file backend only/);
    const nested = join(root, "a", "b");
    mkdirSync(nested, { recursive: true });
    expect(findOrdnaRoot(nested)).toBe(root);
  });

  it("rejects unsafe task directories before opening an escaped store", () => {
    const root = makeProject();
    const outside = `${root}-outside`;
    writeFileSync(join(root, ".ordna", "config.yaml"), `tasksDir: ../${basename(outside)}\n`);

    expect(() => openStore(root)).toThrow(/tasksDir must be a nonempty relative path/);
    expect(existsSync(outside)).toBe(false);

    writeFileSync(join(root, ".ordna", "config.yaml"), `tasksDir: ${outside}\n`);
    expect(() => readConfig(root)).toThrow(/tasksDir must be a nonempty relative path/);
  });

  it("rejects a task directory symlink even when its target stays in the project", () => {
    const root = makeProject();
    const target = join(root, "real-tasks");
    mkdirSync(target);
    try {
      symlinkSync(target, join(root, "linked-tasks"), "dir");
      writeFileSync(join(root, ".ordna", "config.yaml"), "tasksDir: linked-tasks\n");

      expect(() => openStore(root)).toThrow(/tasksDir must be a nonempty relative path/);
    } finally {
      rmSync(join(root, "linked-tasks"), { recursive: true, force: true });
    }
  });
});

describe("store detection", () => {
  it("uses the in-repo .ordna source (interop mode)", () => {
    const root = makeProject();
    const store = openStore(root);
    expect(store.mode).toBe("interop");
    expect(store.tasksDir).toBe(join(root, "tasks"));
  });

  it("detects a bare in-repo tasks/ dir with no .ordna", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-bare-tasks-"));
    mkdirSync(join(root, "tasks"));
    seed(join(root, "tasks"), { id: "T-001", title: "loose task" });
    const store = openStore(root);
    expect(store.mode).toBe("interop");
    expect(store.tasksDir).toBe(join(root, "tasks"));
    expect(listTasks(store).map((d) => d.meta.id)).toEqual(["T-001"]);
  });

  it("does not adopt a bare task root from a linked task file", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-bare-linked-task-"));
    const h = createHarness({ cwd: root });
    const outside = mkdtempSync(join(tmpdir(), "sypi-bare-task-outside-"));
    const tasks = join(root, "tasks");
    const target = join(outside, "T-001.md");
    mkdirSync(tasks);
    writeFileSync(target, taskMd({ id: "T-001", title: "outside task" }));
    symlinkSync(target, join(tasks, "T-001.md"));

    try {
      expect(openStore(h.cwd).mode).toBe("native");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("falls back to the SDK-owned native store when no in-repo source exists", () => {
    const h = createHarness({ cwd: mkdtempSync(join(tmpdir(), "sypi-nosrc-")) });
    const store = openStore(h.cwd);
    expect(store.mode).toBe("native");
    // Per-repo state lives below the SDK's product root, never the working tree.
    expect(store.tasksDir).toBe(join(h.home, "tasks", projectStateKey(h.cwd)));
    expect(store.tasksDir.startsWith(h.cwd)).toBe(false);
    createTask(store, { title: "native one" });
    expect(listTasks(store).map((d) => d.meta.id)).toEqual(["T-001"]);
  });
});

describe("store", () => {
  it("creates tasks byte-identical to upstream ordna's template", () => {
    const store = openStore(makeProject());
    const doc = createTask(store, { title: "Plain title here" });
    expect(doc.meta.id).toBe("T-001");
    const today = utcToday();
    expect(readFileSync(join(store.tasksDir, "T-001.md"), "utf8")).toBe(
      `---
id: T-001
title: Plain title here
status: todo
assignee: null
priority: null
tags: []
depends_on: []
created_at: ${today}
updated_at: ${today}
---

## Goal

## Acceptance Criteria

- [ ]

## Notes

## Progress
`,
    );
    expect(createTask(store, { title: "Second" }).meta.id).toBe("T-002");
  });

  it("collapses whitespace (incl. embedded newlines) in a title to one parseable line", () => {
    const store = openStore(makeProject());
    const doc = createTask(store, { title: "Line one\nline two\t  spaced" });
    // The returned + on-disk title is single-line, whitespace runs collapsed.
    expect(doc.meta.title).toBe("Line one line two spaced");
    const text = readFileSync(join(store.tasksDir, `${doc.meta.id}.md`), "utf8");
    // Exactly one frontmatter line carries the title — no stray continuation line
    // that would misparse as a nested key (the failure a raw newline caused).
    expect(text.split("\n").filter((l) => l.startsWith("title:"))).toEqual([
      "title: Line one line two spaced",
    ]);
    // And the file round-trips: a raw multi-line title used to make it unparseable.
    expect(parseTask(text).meta.title).toBe("Line one line two spaced");
  });

  it("allocates ids past the zero-pad width and normalizes lookups", () => {
    const store = openStore(makeProject());
    writeFileSync(join(store.tasksDir, "T-999.md"), FIXTURE_PLAIN.replace("T-032", "T-999"));
    expect(nextId(store)).toBe("T-1000");
    expect(normalizeId(store, "32")).toBe("T-032");
    expect(normalizeId(store, "t-32")).toBe("T-032");
  });

  it("lists, looks up, and normalizes mixed id prefixes (never assumes T-)", () => {
    const store = openStore(makeProject());
    seed(store.tasksDir, { id: "MEM-005", title: "remember this", status: "doing" });
    seed(store.tasksDir, { id: "J-12", title: "jarod ticket" });
    createTask(store, { title: "native T task" }); // T-001
    expect(listTasks(store).map((d) => d.meta.id)).toEqual(["J-12", "MEM-005", "T-001"]);
    // Lookups accept the file's own prefix, any case, any zero-padding.
    expect(readTask(store, "MEM-5").meta.title).toBe("remember this");
    expect(readTask(store, "mem-005").meta.id).toBe("MEM-005");
    expect(readTask(store, "J-12").meta.id).toBe("J-12");
    expect(normalizeId(store, "mem-5")).toBe("MEM-005");
    // nextId only advances the config prefix's own sequence, ignoring MEM-/J-.
    expect(nextId(store)).toBe("T-002");
  });

  it("move/assign update fields + updated_at; statuses come from config", () => {
    const store = openStore(makeProject());
    writeFileSync(
      join(store.tasksDir, "T-032.md"),
      FIXTURE_PLAIN.replaceAll("2026-07-14", "2020-01-01"),
    );
    const moved = moveTask(store, "32", "done");
    expect(moved.meta.status).toBe("done");
    expect(moved.meta.updated_at).toBe(utcToday());
    expect(moved.meta.created_at).toBe("2020-01-01");
    expect(() => moveTask(store, "32", "shipped")).toThrow(/invalid status/);
    expect(assignTask(store, "T-032", "jarod").meta.assignee).toBe("jarod");
    expect(assignTask(store, "T-032", null).meta.assignee).toBeNull();
    expect(() => readTask(store, "T-777")).toThrow(/not found/);
    expect(() => createTask(store, { title: "x", priority: "urgent" })).toThrow(/invalid priority/);
  });

  it("updateTask patches title/priority/tags/body and bumps updated_at", () => {
    const store = openStore(makeProject());
    writeFileSync(
      join(store.tasksDir, "T-032.md"),
      FIXTURE_PLAIN.replaceAll("2026-07-14", "2020-01-01"),
    );
    const doc = updateTask(store, "32", {
      title: "Renamed\n  with   runs",
      priority: "high",
      tags: ["cli", "sync"],
      body: "\nNew body text\n",
    });
    expect(doc.meta.title).toBe("Renamed with runs");
    expect(doc.meta.priority).toBe("high");
    expect(doc.meta.tags).toEqual(["cli", "sync"]);
    expect(doc.body).toBe("\nNew body text\n");
    expect(doc.meta.updated_at).toBe(utcToday());
    expect(doc.meta.created_at).toBe("2020-01-01");
    // Round-trips on disk.
    const reread = readTask(store, "T-032");
    expect(reread.meta.title).toBe("Renamed with runs");
    expect(reread.body).toBe("\nNew body text\n");
    // priority: null clears; absent fields stay untouched.
    const cleared = updateTask(store, "T-032", { priority: null });
    expect(cleared.meta.priority).toBeNull();
    expect(cleared.meta.title).toBe("Renamed with runs");
  });

  it("updateTask rejects an empty title and an unknown priority", () => {
    const store = openStore(makeProject());
    createTask(store, { title: "keep me" });
    expect(() => updateTask(store, "T-001", { title: "   " })).toThrow(/title cannot be empty/);
    expect(() => updateTask(store, "T-001", { priority: "urgent" })).toThrow(/invalid priority/);
    expect(readTask(store, "T-001").meta.title).toBe("keep me");
  });

  it("lists tasks sorted and only task-shaped files", () => {
    const store = openStore(makeProject());
    createTask(store, { title: "One" });
    createTask(store, { title: "Two", status: "doing" });
    writeFileSync(join(store.tasksDir, "notes.md"), "not a task\n");
    expect(listTasks(store).map((doc) => doc.meta.id)).toEqual(["T-001", "T-002"]);
  });

  it("skips a corrupt task file and still lists the well-formed ones", () => {
    const store = openStore(makeProject());
    createTask(store, { title: "One" });
    createTask(store, { title: "Two", status: "doing" });
    // A task-shaped filename (passes the id pattern) whose contents can't parse.
    writeFileSync(join(store.tasksDir, "T-099.md"), "not valid frontmatter\n");
    const { docs, skipped } = listTasksWithDiagnostics(store);
    expect(docs.map((doc) => doc.meta.id)).toEqual(["T-001", "T-002"]);
    expect(skipped.map((s) => s.file)).toEqual(["T-099.md"]);
    expect(skipped[0]?.error).toMatch(/frontmatter/);
    // The convenience wrapper hides the corrupt file too, and never throws.
    expect(listTasks(store).map((doc) => doc.meta.id)).toEqual(["T-001", "T-002"]);
  });

  it("does not read or overwrite a linked task file", () => {
    const store = openStore(makeProject());
    const outside = mkdtempSync(join(tmpdir(), "sypi-linked-task-outside-"));
    const target = join(outside, "sentinel.md");
    const linked = join(store.tasksDir, "T-001.md");
    const doc = parseTask(taskMd({ id: "T-001", title: "safe task" }));
    writeFileSync(target, "outside stays unchanged");
    symlinkSync(target, linked);

    try {
      const { docs, skipped } = listTasksWithDiagnostics(store);
      expect(docs).toEqual([]);
      expect(skipped).toEqual([
        { file: "T-001.md", error: "task file must be an unlinked regular file" },
      ]);
      expect(() => readTask(store, "T-001")).toThrow(/not found/);
      expect(() => writeTask(store, doc)).toThrow(/not an unlinked regular file/);
      expect(readFileSync(target, "utf8")).toBe("outside stays unchanged");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("atomically replaces a task after a linked-leaf swap", () => {
    const store = openStore(makeProject());
    const existing = createTask(store, { title: "safe task" });
    const path = join(store.tasksDir, `${existing.meta.id}.md`);
    const outside = mkdtempSync(join(tmpdir(), "sypi-linked-update-outside-"));
    const target = join(outside, "sentinel.md");
    const updated = readTask(store, existing.meta.id);
    updated.meta.title = "updated task";
    writeFileSync(target, "outside stays unchanged");

    try {
      writeTask(store, updated, {
        beforeReplace: (candidate) => {
          expect(candidate).toBe(path);
          rmSync(candidate);
          symlinkSync(target, candidate);
        },
      });

      expect(readFileSync(target, "utf8")).toBe("outside stays unchanged");
      expect(readTask(store, existing.meta.id).meta.title).toBe("updated task");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("revalidates a task directory before writes after it becomes a symlink", () => {
    const store = openStore(makeProject());
    const outside = mkdtempSync(join(tmpdir(), "sypi-linked-dir-outside-"));
    try {
      rmSync(store.tasksDir, { recursive: true, force: true });
      symlinkSync(outside, store.tasksDir, "dir");

      expect(() => createTask(store, { title: "must stay in project" })).toThrow(
        /tasksDir must be a nonempty relative path/,
      );
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(store.tasksDir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("allocates distinct leaves for concurrent materializers", async () => {
    const root = makeProject();
    const moduleUrl = new URL("./store.ts", import.meta.url).href;
    const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
    const script = `
      const { materializeTasks } = await import(${JSON.stringify(moduleUrl)});
      materializeTasks(process.env.TASK_ROOT, ["concurrent task"]);
    `;
    await Promise.all(
      Array.from({ length: 8 }, () =>
        execFileAsync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
          cwd: repoRoot,
          env: { ...process.env, TASK_ROOT: root },
        }),
      ),
    );
    expect(readdirSync(join(root, "tasks")).toSorted()).toEqual(
      Array.from({ length: 8 }, (_, index) => `T-${String(index + 1).padStart(3, "0")}.md`),
    );
  }, 30_000);

  it("does not follow a leaf symlink swapped in before create", () => {
    const root = makeProject();
    const outside = mkdtempSync(join(tmpdir(), "sypi-task-outside-"));
    const target = join(outside, "sentinel.md");
    const candidate = join(root, "tasks", "T-001.md");
    writeFileSync(target, "outside stays unchanged");
    let swapped = false;
    try {
      const ids = materializeTasks(root, ["safe task"], {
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

  it("commit stages tasksDir and commits; no-op when clean; native store is a no-op", async () => {
    const root = makeProject();
    initGit(root);
    const store = openStore(root);
    createTask(store, { title: "One" });
    expect(await commitTasks(store, realGitExec)).toBe("committed 1 file(s)");
    expect(await commitTasks(store, realGitExec, "custom")).toBe("nothing to commit");

    const h = createHarness({ cwd: mkdtempSync(join(tmpdir(), "sypi-native-commit-")) });
    const native = openStore(h.cwd);
    expect(native.mode).toBe("native");
    expect(await commitTasks(native, realGitExec)).toMatch(/native store/);
  });

  it("commit runs every git call through the host exec seam, never a child process", async () => {
    const store = openStore(makeProject());
    createTask(store, { title: "One" });
    const calls: string[][] = [];
    const exec: ExecFn = async (command, args) => {
      calls.push([command, ...args]);
      // The staged-file probe is the only call whose stdout is read.
      const stdout = args.includes("--cached") ? "tasks/T-001.md\n" : "";
      return { stdout, stderr: "", code: 0, killed: false };
    };
    expect(await commitTasks(store, exec, "subject")).toBe("committed 1 file(s)");
    expect(calls).toEqual([
      ["git", "-C", store.root, "add", "--", "tasks"],
      ["git", "-C", store.root, "diff", "--cached", "--name-only"],
      ["git", "-C", store.root, "commit", "-m", "subject"],
    ]);
  });

  it("commit fails closed when git exits non-zero", async () => {
    const store = openStore(makeProject());
    createTask(store, { title: "One" });
    await expect(commitTasks(store, failingGitExec)).rejects.toThrow(
      "git add failed: fatal: not a git",
    );
  });
});

describe("dependency edges", () => {
  it("hides a blocked task until its dependency reaches the terminal status", () => {
    const store = openStore(makeProject());
    seed(store.tasksDir, { id: "T-001", title: "base", status: "todo" });
    seed(store.tasksDir, {
      id: "T-002",
      title: "dependent",
      status: "todo",
      depends_on: ["T-001"],
    });

    expect(terminalStatus(store)).toBe("done");
    const before = visibleTasks(store);
    expect(before.docs.map((d) => d.meta.id)).toEqual(["T-001"]);
    expect(before.blocked.map((d) => d.meta.id)).toEqual(["T-002"]);
    expect(isBlocked(readTask(store, "T-002"), listTasks(store), store)).toBe(true);

    moveTask(store, "T-001", "done");
    const after = visibleTasks(store);
    expect(after.docs.map((d) => d.meta.id)).toEqual(["T-001", "T-002"]);
    expect(after.blocked).toEqual([]);
  });

  it("matches deps across prefix case + zero-padding, and ignores dangling deps", () => {
    const store = openStore(makeProject());
    seed(store.tasksDir, { id: "MEM-001", title: "gate", status: "todo" });
    // Dep written as `mem-1` still resolves to MEM-001 → blocks.
    seed(store.tasksDir, { id: "T-005", title: "waits", depends_on: ["mem-1"] });
    // Dep on a non-existent id must NOT hide the task forever.
    seed(store.tasksDir, { id: "T-006", title: "dangling", depends_on: ["T-900"] });

    const vis = visibleTasks(store);
    expect(vis.blocked.map((d) => d.meta.id)).toEqual(["T-005"]);
    expect(vis.docs.map((d) => d.meta.id)).toContain("T-006");
    expect(blockingDeps(readTask(store, "T-005"), listTasks(store), "done")).toEqual(["mem-1"]);
  });
});

describe("reconcile", () => {
  it("flags an open ticket whose id shipped in a commit subject", () => {
    const root = makeProject();
    const git = initGit(root);
    const store = openStore(root);
    seed(store.tasksDir, { id: "T-001", title: "reconciler", status: "doing" });
    // A commit references T-001, but the task is still open (non-terminal).
    writeFileSync(join(root, "src.txt"), "work\n");
    git(["add", "src.txt"]);
    git(["commit", "-q", "-m", "feat(tasks): T-001 add reconciler"]);

    const { stale, divergent } = reconcile(store);
    expect(stale.map((f) => f.id)).toEqual(["T-001"]);
    expect(stale[0]?.status).toBe("doing");
    expect(stale[0]?.subject).toContain("T-001");
    // T-001.md was never committed, so it is new — not a divergence.
    expect(divergent).toEqual([]);
  });

  it("handles multi-prefix ids and ignores terminal + unknown ids", () => {
    const root = makeProject();
    const git = initGit(root);
    const store = openStore(root);
    seed(store.tasksDir, { id: "MEM-005", title: "remember", status: "doing" });
    seed(store.tasksDir, { id: "J-2", title: "shipped + closed", status: "done" });
    seed(store.tasksDir, { id: "T-004", title: "open, never shipped", status: "todo" });
    writeFileSync(join(root, "a.txt"), "x\n");
    git(["add", "a.txt"]);
    // References mem-5 (open → stale), J-2 (done/terminal → not), T-999 (no such task → not).
    git(["commit", "-q", "-m", "chore: land mem-5, J-2, and T-999"]);

    // Only the open, existing MEM-005 is flagged; T-004 is open but never shipped.
    expect(reconcile(store).stale.map((f) => f.id)).toEqual(["MEM-005"]);
  });

  it("flags status divergence between the .md (truth) and the committed board", () => {
    const root = makeProject();
    const git = initGit(root);
    const store = openStore(root);
    seed(store.tasksDir, { id: "T-001", title: "shift status", status: "todo" });
    git(["add", "--", "tasks"]);
    git(["commit", "-q", "-m", "chore(tasks): seed"]); // subject carries no id → no stale
    // Local truth advances; the committed copy at HEAD still says todo.
    moveTask(store, "T-001", "doing");

    const { stale, divergent } = reconcile(store);
    expect(stale).toEqual([]);
    expect(divergent).toEqual([{ id: "T-001", status: "doing", committed: "todo" }]);
  });

  it("reports nothing for a clean board (no stale ids, no divergence)", () => {
    const root = makeProject();
    const git = initGit(root);
    const store = openStore(root);
    seed(store.tasksDir, { id: "T-001", title: "committed + synced", status: "todo" });
    git(["add", "--", "tasks"]);
    git(["commit", "-q", "-m", "chore(tasks): seed board"]);

    expect(reconcile(store)).toEqual({ stale: [], divergent: [] });
  });

  it("is empty (never throws) for a native store with no git history", () => {
    const h = createHarness({ cwd: mkdtempSync(join(tmpdir(), "sypi-recon-native-")) });
    const store = openStore(h.cwd);
    expect(store.mode).toBe("native");
    createTask(store, { title: "native one" });
    expect(reconcile(store)).toEqual({ stale: [], divergent: [] });
  });

  it("tool op:reconcile renders both stale and divergent tasks", async () => {
    const root = makeProject();
    const git = initGit(root);
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const store = openStore(root);
    seed(store.tasksDir, { id: "T-001", title: "shipped, still open", status: "doing" });
    seed(store.tasksDir, { id: "T-002", title: "moved locally", status: "todo" });
    git(["add", "--", "tasks"]);
    git(["commit", "-q", "-m", "feat: implement T-001"]); // references T-001 only
    moveTask(store, "T-002", "doing"); // diverges from the committed todo

    const res = await h.callTool("tasks", { op: "reconcile" });
    expect(res.isError).toBeFalsy();
    const text = res.content[0]?.text ?? "";
    expect(text).toContain("T-001 doing → feat: implement T-001");
    expect(text).toContain("T-002 doing (committed: todo)");
  });

  it("tool op:reconcile reports the reconciled message on a clean board", async () => {
    const root = makeProject();
    const git = initGit(root);
    const h = createHarness({ cwd: root });
    await h.load(extension);
    seed(openStore(root).tasksDir, { id: "T-001", title: "synced", status: "todo" });
    git(["add", "--", "tasks"]);
    git(["commit", "-q", "-m", "chore(tasks): seed"]);

    const res = await h.callTool("tasks", { op: "reconcile" });
    expect(res.content[0]?.text).toBe("board reconciled — no stale or divergent tasks");
  });

  it("surfaces stale flags as advisory, not as a shipped claim", async () => {
    const root = makeProject();
    const git = initGit(root);
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const store = openStore(root);
    seed(store.tasksDir, { id: "T-001", title: "work in flight", status: "doing" });
    // An in-progress-style commit still references the id — the looseness is
    // intentional (a subject can't prove completion), so it stays flagged but
    // is framed as advisory rather than "shipped".
    writeFileSync(join(root, "wip.txt"), "partial\n");
    git(["add", "wip.txt"]);
    git(["commit", "-q", "-m", "wip(tasks): start T-001"]);

    const res = await h.callTool("tasks", { op: "reconcile" });
    const text = res.content[0]?.text ?? "";
    expect(text).toContain("advisory");
    expect(text).not.toContain("shipped in a commit");
    expect(text).toContain("T-001 doing → wip(tasks): start T-001");
  });
});

describe("board / Kanban", () => {
  it("buildBoard groups visible tasks by column and holds blocked ones out", () => {
    const store = openStore(makeProject());
    seed(store.tasksDir, { id: "T-001", title: "in progress", status: "doing" });
    seed(store.tasksDir, { id: "T-002", title: "backlog", status: "todo", depends_on: ["T-001"] });
    seed(store.tasksDir, { id: "T-003", title: "shipped", status: "done" });

    const board = buildBoard(store);
    expect(board.statuses).toEqual(["todo", "doing", "done"]);
    expect(board.columns.get("doing")?.map((d) => d.meta.id)).toEqual(["T-001"]);
    expect(board.columns.get("done")?.map((d) => d.meta.id)).toEqual(["T-003"]);
    // T-002 depends on the still-open T-001, so it is blocked, not in "todo".
    expect(board.columns.get("todo")).toEqual([]);
    expect(board.blocked.map((d) => d.meta.id)).toEqual(["T-002"]);
  });

  it("renderKanban paints column headers, cards, and the blocked footer", () => {
    const store = openStore(makeProject());
    seed(store.tasksDir, { id: "T-001", title: "ship it", status: "doing", priority: "high" });
    seed(store.tasksDir, { id: "T-002", title: "later", status: "todo", depends_on: ["T-001"] });

    const text = renderKanban(buildBoard(store), 80, PLAIN_STYLE).join("\n");
    expect(text).toContain("TODO 0");
    expect(text).toContain("DOING 1");
    expect(text).toContain("DONE 0");
    expect(text).toContain("T-001 !! ship it");
    expect(text).toContain("blocked (deps pending): T-002");
    expect(text).toContain(KANBAN_HINT);
  });

  it("re-reads the terminal row budget on every render instead of freezing it at module load", () => {
    const store = openStore(makeProject());
    for (let index = 1; index <= 20; index += 1) {
      seed(store.tasksDir, {
        id: `T-${String(index).padStart(3, "0")}`,
        title: `task ${index}`,
        status: "todo",
      });
    }
    const board = buildBoard(store);
    const originalRows = process.stdout.rows;
    try {
      // Tall terminal: the row budget hits its 12-card ceiling, so 8 of the
      // 20 todo cards overflow into "+N more".
      process.stdout.rows = 40;
      expect(renderKanban(board, 80, PLAIN_STYLE).join("\n")).toContain("+8 more");

      // A resize to a short terminal must lower the cap on the very next
      // render — a cap fixed once at module import would still show "+8
      // more" here.
      process.stdout.rows = 10;
      expect(renderKanban(board, 80, PLAIN_STYLE).join("\n")).toContain("+15 more");
    } finally {
      process.stdout.rows = originalRows;
    }
  });

  it("cardLabel is a compact id + priority + title line", () => {
    expect(cardLabel(parseTask(taskMd({ id: "T-001", title: "Hi", priority: "high" })))).toBe(
      "T-001 !! Hi",
    );
    expect(cardLabel(parseTask(taskMd({ id: "MEM-9", title: "note", priority: "medium" })))).toBe(
      "MEM-9 ! note",
    );
    expect(cardLabel(parseTask(taskMd({ id: "J-3", title: "plain" })))).toBe("J-3 plain");
  });

  it("createTaskKanban renders the board and closes only on q/esc", () => {
    const store = openStore(makeProject());
    createTask(store, { title: "card one", status: "doing" });
    let closed = 0;
    const component = createTaskKanban(buildBoard(store), PLAIN_STYLE, () => {
      closed += 1;
    });
    expect(component.render(80).join("\n")).toContain("card one");
    // The legend advertises q/esc close — a stray key must not close it.
    expect(KANBAN_HINT).toContain("q/esc close");
    component.handleInput?.("\r");
    component.handleInput?.("x");
    component.handleInput?.("\x1b[A"); // arrow-up escape sequence
    expect(closed).toBe(0);
    component.handleInput?.("q");
    component.handleInput?.("\x1b"); // esc byte
    expect(closed).toBe(2);
  });

  it("interactive Kanban renders ticket metadata and opens the focused card", () => {
    const store = openStore(makeProject());
    const first = createTask(store, { title: "ship the board", priority: "high", tags: ["ui"] });
    first.body = "\n- [x] sketch\n- [ ] polish\n";
    writeTask(store, first);
    createTask(store, { title: "review the modal", status: "doing", assignee: "jarod" });
    createTask(store, { title: "archive the notes", status: "done" });
    const results: Array<BoardAction | undefined> = [];
    const board = createTaskKanbanBoard(buildBoard(store), (result) => results.push(result), {
      fullScreen: true,
    });

    const lines = board.renderViewport?.(120, 32) ?? [];
    const text = lines.join("\n");
    expect(text).toContain("TODO  1");
    expect(text).toContain("DOING  1");
    expect(text).toContain("DONE  1");
    expect(text).toContain("T-001 !!");
    expect(text).toContain("#ui");
    expect(text).toContain("1/2");
    expect(text).toContain("@jarod");
    expect(lines.every((line) => visibleWidth(line) <= 120)).toBe(true);
    const regions: RenderedRegion[] = [];
    board.renderViewport?.(120, 32, shiftedContext(regions));
    expect(regions.find((region) => region.id === "task-column-0")?.activateOnRelease).toBe(true);
    expect(regions.find((region) => region.id === "task-T-001")?.activateOnRelease).toBe(true);

    board.handleInput?.("\r");
    board.handleInput?.("l");
    board.handleInput?.("\r");
    expect(results).toEqual([
      { kind: "show", id: "T-001" },
      { kind: "show", id: "T-002" },
    ]);
  });

  it("interactive Kanban expands the focused column safely at 20 columns", () => {
    const store = openStore(makeProject());
    createTask(store, { title: "first", status: "todo" });
    createTask(store, { title: "second", status: "doing" });
    const results: Array<BoardAction | undefined> = [];
    const board = createTaskKanbanBoard(buildBoard(store), (result) => results.push(result), {
      fullScreen: true,
    });
    const firstRegions: RenderedRegion[] = [];
    const firstLines = board.renderViewport?.(20, 12, shiftedContext(firstRegions)) ?? [];
    const firstText = firstLines.join("\n");
    expect(firstLines).toHaveLength(12);
    expect(firstLines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(firstText).toContain("T-001");
    expect(firstText).not.toContain("T-002");
    expect(firstText).toContain("q close");
    expect(firstRegions.some((region) => region.id === "task-T-001")).toBe(true);
    expect(firstRegions.some((region) => region.id === "task-T-002")).toBe(false);
    expect(firstRegions.find((region) => region.id === "task-column-0")?.activateOnRelease).toBe(
      true,
    );

    board.handleInput?.("l");
    const secondRegions: RenderedRegion[] = [];
    const secondLines = board.renderViewport?.(20, 12, shiftedContext(secondRegions)) ?? [];
    const secondText = secondLines.join("\n");
    expect(secondText).toContain("T-002");
    expect(secondText).not.toContain("T-001");
    expect(secondRegions.some((region) => region.id === "task-T-001")).toBe(false);
    const second = secondRegions.find((region) => region.id === "task-T-002");
    expect(second).toBeDefined();
    second?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(results).toEqual([{ kind: "show", id: "T-002" }]);
  });

  it("moves focus when hovering a collapsed narrow Kanban column", () => {
    const board = createTaskKanbanBoard(
      {
        statuses: ["todo", "doing"],
        columns: new Map([
          ["todo", [sidebarTestTask("T-001", "todo", [])]],
          ["doing", [sidebarTestTask("T-002", "doing", [])]],
        ]),
        blocked: [],
        skipped: [],
      },
      () => undefined,
      { fullScreen: true },
    );
    const regions: RenderedRegion[] = [];
    const first = board.renderViewport?.(20, 24, shiftedContext(regions)) ?? [];
    expect(first.join("\n")).toContain("T-001");
    expect(first.join("\n")).not.toContain("T-002");

    const collapsed = regions.find((region) => region.id === "task-column-1");
    expect(collapsed).toBeDefined();
    collapsed?.handlePointer({ kind: "hover", column: 0, row: 0 });

    regions.length = 0;
    const after = board.renderViewport?.(20, 24, shiftedContext(regions)) ?? [];
    expect(after.join("\n")).toContain("T-002");
    expect(after.join("\n")).not.toContain("T-001");
  });

  it("reuses one board snapshot for input and reads fresh data once per render", () => {
    const data = {
      statuses: ["todo", "doing"],
      columns: new Map([
        ["todo", [sidebarTestTask("T-001", "todo", [])]],
        ["doing", [sidebarTestTask("T-002", "doing", [])]],
      ]),
      blocked: [],
      skipped: [],
    };
    let reads = 0;
    const board = createTaskKanbanBoard(data, () => undefined, {
      fullScreen: true,
      readData: () => {
        reads += 1;
        return data;
      },
    });
    expect(reads).toBe(1);

    board.renderViewport?.(80, 20);
    expect(reads).toBe(2);
    board.handleInput?.("j");
    board.handleInput?.("l");
    expect(reads).toBe(2);

    board.renderViewport?.(80, 20);
    expect(reads).toBe(3);
  });

  it("windows a 500-ticket board, searches it, and keeps ticket opening nested", () => {
    const statuses = ["todo", "doing", "done"];
    const columns = new Map(
      statuses.map((status) => [
        status,
        Array.from({ length: 166 + (status === "todo" ? 2 : 0) }, (_, index) => ({
          meta: {
            id: `${status[0]?.toUpperCase() ?? "T"}-${index + 1}`,
            title:
              status === "todo" && index === 37
                ? "find this needle"
                : `${status} task ${index + 1}`,
            status,
            assignee: index % 9 === 0 ? "jarod" : null,
            priority: index % 11 === 0 ? "high" : null,
            tags: index % 7 === 0 ? ["ui"] : [],
            depends_on: [],
            created_at: "2026-08-11",
            updated_at: "2026-08-11",
          },
          body: "",
        })),
      ]),
    );
    const boardData = { statuses, columns, blocked: [], skipped: [] };
    const opened: Array<{ id: string; mode: "view" | "edit" | undefined }> = [];
    const regions: RenderedRegion[] = [];
    const board = createTaskKanbanBoard(boardData, () => undefined, {
      fullScreen: true,
      openTicket: (id, mode) => opened.push({ id, mode }),
    });
    const lines = board.renderViewport?.(120, 24, shiftedContext(regions)) ?? [];
    expect(lines.join("\n")).toContain("500/500 tickets");
    expect(lines.join("\n")).toContain("+164 below");
    expect(regions.filter((region) => region.id.startsWith("task-T-")).length).toBeLessThan(15);
    board.handleInput?.("\r");
    expect(opened).toEqual([{ id: "T-1", mode: "view" }]);
    board.handleInput?.("e");
    expect(opened).toEqual([
      { id: "T-1", mode: "view" },
      { id: "T-1", mode: "edit" },
    ]);

    regions
      .find((region) => region.id === "task-search")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    board.handleInput?.("needle");
    const searchRegions: RenderedRegion[] = [];
    expect(board.renderViewport?.(120, 24, shiftedContext(searchRegions)).join("\n")).toContain(
      "enter/click apply",
    );
    expect(searchRegions.find((region) => region.id === "task-search")?.clickOnly).toBe(true);
    searchRegions
      .find((region) => region.id === "task-search")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(board.renderViewport?.(120, 24).join("\n")).toContain("1/500 tickets");
    expect(board.renderViewport?.(120, 24).join("\n")).toContain("find this needle");
  });

  it("opens the filter menu and applies a pointer-selected view", () => {
    const board = createTaskKanbanBoard(
      {
        statuses: ["todo", "done"],
        columns: new Map([
          ["todo", [sidebarTestTask("T-001", "todo", ["ui"])]],
          ["done", [sidebarTestTask("T-002", "done", [])]],
        ]),
        blocked: [],
        skipped: [],
      },
      () => undefined,
      { fullScreen: true },
    );
    const regions: RenderedRegion[] = [];
    const lines = board.renderViewport?.(160, 20, shiftedContext(regions)) ?? [];
    const text = lines.join("\n");
    expect(text).toContain("filters");
    expect(text).toContain("[ filters ] all tickets");
    expect(lines.findIndex((line) => line.includes("TODO"))).toBeLessThan(
      lines.findIndex((line) => line.includes("filters")),
    );
    const filterButton = regions.find((region) => region.id === "task-filter-button");
    expect(filterButton).toBeDefined();
    expect(filterButton?.activateOnRelease).toBe(true);
    filterButton?.handlePointer({ kind: "activate", column: 0, row: 0 });
    const menuRegions: RenderedRegion[] = [];
    board.renderViewport?.(160, 20, shiftedContext(menuRegions));
    const doneFilter = menuRegions.find((region) => region.id === "task-filter-status:done");
    expect(doneFilter).toBeDefined();
    expect(doneFilter?.activateOnRelease).toBe(true);
    doneFilter?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(board.renderViewport?.(160, 20).join("\n")).toContain("1/2 tickets");
    expect(board.renderViewport?.(160, 20).join("\n")).toContain("T-002");
  });

  it("renders dependency-held tickets as openable cards in the deps-pending filter", () => {
    const store = openStore(makeProject());
    seed(store.tasksDir, { id: "T-001", title: "base", status: "todo" });
    seed(store.tasksDir, {
      id: "T-002",
      title: "waiting on base",
      status: "todo",
      depends_on: ["T-001"],
    });
    const results: Array<BoardAction | undefined> = [];
    const board = createTaskKanbanBoard(buildBoard(store), (result) => results.push(result), {
      fullScreen: true,
    });

    board.handleInput?.("f");
    const filterRegions: RenderedRegion[] = [];
    board.renderViewport?.(120, 20, shiftedContext(filterRegions));
    const blockedFilter = filterRegions.find((region) => region.id === "task-filter-blocked");
    expect(blockedFilter).toBeDefined();
    blockedFilter?.handlePointer({ kind: "activate", column: 0, row: 0 });

    const ticketRegions: RenderedRegion[] = [];
    const text = board.renderViewport?.(120, 20, shiftedContext(ticketRegions)).join("\n") ?? "";
    expect(text).toContain("DEPS PENDING  1");
    expect(text).toContain("T-002");
    const blockedTicket = ticketRegions.find((region) => region.id === "task-T-002");
    expect(blockedTicket).toBeDefined();
    blockedTicket?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(results).toEqual([{ kind: "show", id: "T-002" }]);
  });

  it("counts searched filter facets without double-counting repeated tags", () => {
    const todo = parseTask(
      taskMd({
        id: "T-001",
        title: "needle todo",
        status: "todo",
        priority: "high",
        assignee: "jarod",
        tags: ["ui", "ui"],
      }),
    );
    const done = parseTask(taskMd({ id: "T-002", title: "other", status: "done", tags: ["api"] }));
    const blocked = parseTask(
      taskMd({
        id: "T-003",
        title: "needle held",
        status: "todo",
        assignee: "kim",
        tags: ["ui"],
      }),
    );
    const items = taskFilterItems(
      {
        statuses: ["todo", "done"],
        columns: new Map([
          ["todo", [todo]],
          ["done", [done]],
        ]),
        blocked: [blocked],
        skipped: [],
      },
      "needle",
    );
    const counts = new Map(items.map((item) => [item.key, item.count]));
    expect(counts.get("all")).toBe(2);
    expect(counts.get("blocked")).toBe(1);
    expect(counts.get("status:todo")).toBe(1);
    expect(counts.get("status:done")).toBe(0);
    expect(counts.get("priority:high")).toBe(1);
    expect(counts.get("priority:none")).toBe(1);
    expect(counts.get("tag:ui")).toBe(2);
    expect(counts.get("assignee:jarod")).toBe(1);
    expect(counts.get("assignee:kim")).toBe(1);
  });

  it("cancels the filter menu with Esc without closing the board", () => {
    let closed = 0;
    const board = createTaskKanbanBoard(
      {
        statuses: ["todo"],
        columns: new Map([["todo", [sidebarTestTask("T-001", "todo", [])]]]),
        blocked: [],
        skipped: [],
      },
      () => {
        closed += 1;
      },
      { fullScreen: true },
    );

    board.handleInput?.("f");
    expect(board.renderViewport?.(120, 20).join("\n")).toContain("filter by");
    board.cancelClaim?.settle({ kind: "keyboard", data: "\x1b" });

    expect(closed).toBe(0);
    expect(board.renderViewport?.(120, 20).join("\n")).not.toContain("filter by");
    board.handleInput?.("f");
    board.handleInput?.("\x1b");
    expect(closed).toBe(0);
  });

  it("navigates and confirms the filter sidebar with terminal arrow sequences", () => {
    const board = createTaskKanbanBoard(
      {
        statuses: ["todo", "done"],
        columns: new Map([
          ["todo", [sidebarTestTask("T-001", "todo", [])]],
          ["done", [sidebarTestTask("T-002", "done", [])]],
        ]),
        blocked: [],
        skipped: [],
      },
      () => undefined,
      { fullScreen: true },
    );

    board.renderViewport?.(160, 20);
    board.handleInput?.("\t");
    board.handleInput?.("\x1b[B");
    board.handleInput?.("\x1b[B");
    board.handleInput?.("\r");

    const text = board.renderViewport?.(160, 20).join("\n") ?? "";
    expect(text).toContain("1/2 tickets");
    expect(text).toContain("T-002");
    expect(text).not.toContain("T-001");
  });

  it("fills the fullscreen board viewport instead of leaving terminal gaps", () => {
    const board = createTaskKanbanBoard(
      {
        statuses: ["todo"],
        columns: new Map([["todo", [sidebarTestTask("T-001", "todo", [])]]]),
        blocked: [],
        skipped: [],
      },
      () => undefined,
      { fullScreen: true },
    );

    const lines = board.renderViewport?.(120, 30) ?? [];
    expect(lines).toHaveLength(30);
    expect(lines.every((line) => visibleWidth(line) === 120)).toBe(true);
  });

  it("scrolls a long ticket body without losing the modal actions", () => {
    const originalRows = process.stdout.rows;
    try {
      process.stdout.rows = 24;
      let renders = 0;
      const doc = parseTask(taskMd({ id: "T-010", title: "Long body" }));
      doc.body = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
      const modal = createTaskModal(
        doc,
        [],
        () => undefined,
        (_color, text) => text,
        {
          requestRender: () => {
            renders += 1;
          },
        },
      );
      const beforeScroll = modal.render(60);
      expect(beforeScroll.join("\n")).toContain("line 1");
      modal.handleInput?.("\x1b[B");
      expect(renders).toBe(1);
      const afterScroll = modal.render(60);
      expect(afterScroll.join("\n")).toContain("line 2");
      expect(afterScroll.join("\n")).toContain("e edit  m move  a assign");
      expect(afterScroll).toHaveLength(beforeScroll.length);
    } finally {
      process.stdout.rows = originalRows;
    }
  });

  it("ticket modal exposes metadata, body, keyboard actions, and safe cancel", () => {
    const doc = parseTask(
      taskMd({
        id: "T-009",
        title: "Inspect the board",
        status: "doing",
        priority: "medium",
        assignee: "jarod",
        tags: ["ui", "tui"],
      }),
    );
    doc.body = "\n## Goal\n\nOpen the card in context.\n";
    const results: Array<{ kind: "edit" | "move" | "assign" } | undefined> = [];
    const modal = createTaskModal(
      doc,
      ["T-001"],
      (result) => results.push(result),
      (_color, text) => text,
    );
    const lines = modal.render(34);
    expect(lines.join("\n")).toContain("T-009");
    expect(lines.join("\n")).toContain("Inspect the board");
    expect(lines.join("\n")).toContain("blocked by: T-001");
    expect(lines.join("\n")).toContain("Open the card in context.");
    expect(lines.every((line) => visibleWidth(line) <= 34)).toBe(true);

    modal.handleInput?.("e");
    expect(results).toEqual([{ kind: "edit" }]);
    modal.handleInput?.("q");
    expect(results).toEqual([{ kind: "edit" }, undefined]);
    modal.handleInput?.("q");
    expect(results).toEqual([{ kind: "edit" }, undefined]);
  });
});

describe("tasks tool + /tasks command", () => {
  it("creates, lists, shows, moves, assigns via the tool", async () => {
    const h = createHarness({ cwd: makeProject() });
    await h.load(extension);

    const created = await h.callTool("tasks", {
      op: "create",
      title: "First task",
      priority: "high",
    });
    expect(created.content[0]?.text).toBe("T-001 created");

    await h.callTool("tasks", { op: "create", title: "Second", status: "doing" });
    const list = await h.callTool("tasks", { op: "list" });
    expect(list.content[0]?.text).toBe("T-001 todo !high First task\nT-002 doing Second");

    const filtered = await h.callTool("tasks", { op: "list", status: "doing" });
    expect(filtered.content[0]?.text).toBe("T-002 doing Second");

    const moved = await h.callTool("tasks", { op: "move", id: "1", status: "done" });
    expect(moved.content[0]?.text).toBe("T-001 → done");

    const assigned = await h.callTool("tasks", { op: "assign", id: "T-001", name: "jarod" });
    expect(assigned.content[0]?.text).toBe("T-001 → @jarod");

    const shown = await h.callTool("tasks", { op: "show", id: "1" });
    expect(shown.content[0]?.text).toContain("T-001 done !high @jarod First task");
  });

  it("works against a native store when the repo has no in-repo source", async () => {
    const h = createHarness({ cwd: mkdtempSync(join(tmpdir(), "sypi-native-tool-")) });
    await h.load(extension);
    const created = await h.callTool("tasks", { op: "create", title: "native task" });
    expect(created.isError).toBeFalsy();
    expect(created.content[0]?.text).toBe("T-001 created");
    const list = await h.callTool("tasks", { op: "list" });
    expect(list.content[0]?.text).toBe("T-001 todo native task");
    expect(openStore(h.cwd).tasksDir.startsWith(h.home)).toBe(true);
  });

  it("tool op:show finds a task by a non-T prefix id", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    seed(openStore(root).tasksDir, { id: "MEM-005", title: "remember this", status: "doing" });
    const res = await h.callTool("tasks", { op: "show", id: "MEM-5" });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]?.text).toContain("MEM-005 doing remember this");
  });

  it("tool op:list hides a blocked task and notes it, until its dep is done", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const dir = openStore(root).tasksDir;
    seed(dir, { id: "T-001", title: "base", status: "todo" });
    seed(dir, { id: "T-002", title: "dep", status: "todo", depends_on: ["T-001"] });

    const before = await h.callTool("tasks", { op: "list" });
    expect(before.content[0]?.text).toContain("T-001 todo base");
    expect(before.content[0]?.text).not.toContain("T-002");
    expect(before.content[0]?.text).toContain("(1 blocked, hidden until deps clear)");
    // show still reveals a blocked task, with its blockers.
    const shown = await h.callTool("tasks", { op: "show", id: "T-002" });
    expect(shown.content[0]?.text).toContain("blocked by: T-001");

    await h.callTool("tasks", { op: "move", id: "T-001", status: "done" });
    const after = await h.callTool("tasks", { op: "list" });
    expect(after.content[0]?.text).toContain("T-002 todo dep");
  });

  it("tool op:list skips a corrupt file, reports it, and still lists valid tasks", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    await h.callTool("tasks", { op: "create", title: "First task" });
    writeFileSync(join(openStore(root).tasksDir, "T-042.md"), "corrupt, no frontmatter\n");
    const res = await h.callTool("tasks", { op: "list" });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]?.text).toContain("T-001 todo First task");
    expect(res.content[0]?.text).toContain("skipped 1 unreadable file(s): T-042.md");
  });

  it("tool op:show returns isError when the task is missing", async () => {
    const h = createHarness({ cwd: makeProject() });
    await h.load(extension);
    const res = await h.callTool("tasks", { op: "show", id: "999" });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toMatch(/not found/);
  });

  it("tool op:commit refuses without a confirmed yes, leaving the repo untouched", async () => {
    const root = makeProject();
    const git = initGit(root);
    const h = createHarness({ cwd: root });
    await h.load(extension);
    await h.callTool("tasks", { op: "create", title: "First task" });

    h.queueConfirm(false);
    const res = await h.callTool("tasks", { op: "commit" });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toBe("commit refused — not confirmed");
    expect(h.confirmations.at(-1)?.title).toBe("commit tasks");
    // Nothing reached the index, so there is no commit to count.
    expect(git(["status", "--porcelain"])).toContain("?? tasks/");
    expect(git(["rev-list", "--all", "--count"]).trim()).toBe("0");
  });

  it("tool op:commit refuses when no UI can ask, without prompting", async () => {
    const root = makeProject();
    const git = initGit(root);
    const h = createHarness({ cwd: root });
    await h.load(extension);
    await h.callTool("tasks", { op: "create", title: "First task" });

    h.hasUI = false;
    const res = await h.callTool("tasks", { op: "commit" });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toBe("commit refused — not confirmed");
    expect(h.confirmations).toEqual([]);
    expect(git(["rev-list", "--all", "--count"]).trim()).toBe("0");
  });

  it("/tasks commit gates on the same confirm and warns when refused", async () => {
    const root = makeProject();
    const git = initGit(root);
    const h = createHarness({ cwd: root });
    await h.load(extension);
    await h.runCommand("tasks", "create A first task");

    h.queueConfirm(false);
    await h.runCommand("tasks", "commit -m subject");
    expect(h.confirmations.at(-1)?.message).toContain("message: subject");
    expect(h.notifications.at(-1)).toEqual({
      message: "commit refused — not confirmed",
      level: "warning",
    });
    expect(git(["rev-list", "--all", "--count"]).trim()).toBe("0");
  });

  it("/tasks command creates and lists, notifying compact output", async () => {
    const h = createHarness({ cwd: makeProject() });
    await h.load(extension);

    await h.runCommand("tasks", "create A first task -p low -t cli");
    await h.runCommand("tasks", "list");
    const last = h.notifications.at(-1);
    expect(last?.message).toBe("T-001 todo !low A first task");
    expect(last?.level).toBe("info");
  });

  it("/tasks help reports usage; bad flags still warn", async () => {
    const h = createHarness({ cwd: makeProject() });
    await h.load(extension);
    await h.runCommand("tasks", "help");
    expect(h.notifications.at(-1)?.message).toContain("/tasks list");
    expect(h.notifications.at(-1)?.message).toContain("approved /plan groups");
    expect(h.notifications.at(-1)?.message).toContain("plan:<slug>");
    await h.runCommand("tasks", "create no title -x bad");
    expect(h.notifications.at(-1)?.level).toBe("warning");
  });

  it("bare /tasks falls back to USAGE when there is no interactive UI", async () => {
    const h = createHarness({ cwd: makeProject() });
    await h.load(extension);
    h.hasUI = false;
    await h.runCommand("tasks", "");
    expect(h.notifications.at(-1)?.message).toContain("/tasks list");
  });
});

describe("/tasks board (kanban)", () => {
  it("notifies a plain-text Kanban when non-interactive", async () => {
    const h = createHarness({ cwd: makeProject() });
    await h.load(extension);
    await h.runCommand("tasks", "create Do the thing -s doing");
    h.hasUI = false;
    await h.runCommand("tasks", "board");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("DOING 1");
    expect(message).toContain("Do the thing");
    // Transcript text, not a board: no key is live, so none is advertised.
    expect(message).not.toContain(KANBAN_HINT);
  });

  it("opens the anchored Kanban in TUI mode without warning", async () => {
    const h = createHarness({ cwd: makeProject() });
    await h.load(extension);
    await h.runCommand("tasks", "create A task");
    // The fake ctx.ui.custom resolves undefined (esc) — the board just closes.
    await h.runCommand("tasks", "board");
    expect(h.notifications.some((n) => n.level === "warning")).toBe(false);
  });
});

// ── /tasks board-on-enter ────────────────────────────────────────────

/** Identity SelectListTheme so the board renders without an initialized theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

/**
 * A ctx whose `ui.custom` and `ui.runBoard` resolve each queued value in turn
 * (undefined once the queue is empty), so `/tasks`'s board loop is drivable
 * end-to-end. Submenu pickers and drill-ins resolve strings from the same
 * queue, in fire order.
 */
function boardCtx(
  h: Harness,
  actions: readonly (BoardAction | string | undefined)[],
  onBoardFrame?: (size: string | undefined) => void,
): ExtensionContext {
  const queue = [...actions];
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  const take = (): unknown => (queue.length > 0 ? queue.shift() : undefined);
  return {
    ...base,
    ui: {
      ...ui,
      custom: async () => take(),
      runBoard: async (options: { frame?: { size?: string } }) => {
        onBoardFrame?.(options.frame?.size);
        return { route: "overlay", value: take() };
      },
    },
  } as unknown as ExtensionContext;
}

function fallbackBoardCtx(
  h: Harness,
  actions: readonly (BoardAction | string | undefined)[],
  overlays: Array<boolean | undefined>,
): ExtensionContext {
  const queue = [...actions];
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  return {
    ...base,
    ui: {
      ...ui,
      runBoard: undefined,
      custom: async (
        _factory: unknown,
        options?: { readonly overlay?: boolean },
      ): Promise<unknown> => {
        overlays.push(options?.overlay);
        return queue.shift();
      },
    },
  } as unknown as ExtensionContext;
}

function shiftedContext(regions: RenderedRegion[]): RenderContext {
  const build = (rowOffset: number, columnOffset: number): RenderContext => ({
    publish: (region): void => {
      regions.push({
        ...region,
        row: region.row + rowOffset,
        column: region.column + columnOffset,
      });
    },
    offset: (rows, columns = 0): RenderContext => build(rowOffset + rows, columnOffset + columns),
  });
  return build(0, 0);
}

function sidebarTestTask(id: string, status: string, tags: string[]) {
  return {
    meta: {
      id,
      title: id,
      status,
      assignee: null,
      priority: null,
      tags,
      depends_on: [],
      created_at: "2026-08-11",
      updated_at: "2026-08-11",
    },
    body: "",
  };
}

describe("/tasks board", () => {
  it("builds board rows from every task, showing id/status/title", () => {
    const store = openStore(makeProject());
    createTask(store, { title: "First task", priority: "high" });
    createTask(store, { title: "Second", status: "doing" });
    const rows = buildTaskRows(listTasks(store));
    expect(rows.map((r) => r.label)).toEqual(["T-001 todo !high First task", "T-002 doing Second"]);
  });

  it("maps enter/c/e/m/a/esc to show/create/edit/move/assign/cancel on the hovered row", () => {
    const items = [
      { value: "T-001", label: "T-001 todo First" },
      { value: "T-002", label: "T-002 todo Second" },
    ];
    const results: Array<BoardAction | undefined> = [];
    const board = createTaskBoard(items, FAKE_LIST_THEME, (r) => results.push(r));
    expect(board.render(80).join("\n")).toContain("q/esc close");
    board.handleInput?.("c"); // create — no hovered-row requirement
    board.handleInput?.("e"); // edit on the hovered (first) row
    board.handleInput?.("m"); // move on the hovered row
    board.handleInput?.("a"); // assign on the hovered row
    board.handleInput?.("\r"); // enter → show (SelectList confirm)
    board.handleInput?.("\x1b"); // esc → cancel (the ESC byte, kitty-state independent)
    expect(results).toEqual([
      { kind: "create" },
      { kind: "edit", id: "T-001" },
      { kind: "move", id: "T-001" },
      { kind: "assign", id: "T-001" },
      { kind: "show", id: "T-001" },
      undefined,
    ]);
  });

  it("stops trackpad momentum at the first task", () => {
    const items = [
      { value: "T-001", label: "T-001 todo First" },
      { value: "T-002", label: "T-002 todo Second" },
    ];
    const results: Array<BoardAction | undefined> = [];
    const board = createTaskBoard(items, FAKE_LIST_THEME, (result) => results.push(result));
    const regions: RenderedRegion[] = [];
    board.render(80, shiftedContext(regions));
    const first = regions.find((region) => region.id === "task-T-001");
    expect(first).toBeDefined();
    first?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    board.handleInput?.("\r");
    expect(results).toEqual([{ kind: "show", id: "T-001" }]);
  });

  it("uses the terminal height and keeps the full legend usable at 20 columns", () => {
    const originalRows = process.stdout.rows;
    try {
      process.stdout.rows = 12;
      const items = Array.from({ length: 8 }, (_, index) => ({
        value: `T-${index + 1}`,
        label: `T-${index + 1} todo task ${index + 1}`,
      }));
      const board = createTaskBoard(items, FAKE_LIST_THEME, () => undefined, undefined, {
        fullScreen: true,
      });
      const lines = board.render(20);
      const text = lines.join("\n");
      expect(lines.length).toBeLessThanOrEqual(12);
      expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
      const compact = board.renderViewport?.(20, 8) ?? [];
      expect(compact).toHaveLength(8);
      expect(compact.join("\n")).toContain("q/esc close");
      for (const key of [
        "↑↓/wheel focus",
        "enter/click show",
        "c create",
        "e edit",
        "m move",
        "a assign",
        "tab detail",
        "q/esc close",
      ]) {
        expect(text).toContain(key);
      }
    } finally {
      process.stdout.rows = originalRows;
    }
  });

  it("expands the focused task and gives mouse hover/click the keyboard path", () => {
    const items = [
      { value: "T-001", label: "T-001 todo First" },
      { value: "T-002", label: "T-002 doing Second" },
    ];
    const details = new Map<string, (width: number) => string[]>([
      ["T-001", () => ["detail one"]],
      ["T-002", () => ["detail two"]],
    ]);
    const results: Array<BoardAction | undefined> = [];
    const regions: RenderedRegion[] = [];
    const board = createTaskBoard(
      items,
      FAKE_LIST_THEME,
      (result) => results.push(result),
      details,
      { fullScreen: true },
    );
    board.render(80, shiftedContext(regions));
    const second = regions.find((region) => region.id === "task-T-002");
    expect(second).toBeDefined();
    second?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(board.render(80).join("\n")).toContain("detail two");
    second?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(results).toEqual([{ kind: "show", id: "T-002" }]);
  });

  it("offers a useful empty state and settles cancel only once", () => {
    const results: Array<BoardAction | undefined> = [];
    const regions: RenderedRegion[] = [];
    const board = createTaskBoard(
      [],
      FAKE_LIST_THEME,
      (result) => results.push(result),
      undefined,
      {
        fullScreen: true,
      },
    );
    const lines = board.render(20, shiftedContext(regions));
    expect(lines.join("\n")).toContain("no tasks yet");
    expect(lines.join("\n")).toContain("press c");
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(regions.find((region) => region.id === "tasks-empty")?.clickOnly).toBe(true);
    regions
      .find((region) => region.id === "tasks-empty")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    const cancelBoard = createTaskBoard(
      [],
      FAKE_LIST_THEME,
      (result) => results.push(result),
      undefined,
      { fullScreen: true },
    );
    cancelBoard.inputLayer?.handleInput({ type: "key", data: "\x1b" });
    cancelBoard.handleInput?.("q");
    expect(results).toEqual([{ kind: "create" }, undefined]);
  });

  it("marks the Kanban empty surface as click-only", () => {
    const regions: RenderedRegion[] = [];
    const board = createTaskKanbanBoard(
      { statuses: ["todo"], columns: new Map([["todo", []]]), blocked: [], skipped: [] },
      () => undefined,
      { fullScreen: true },
    );
    board.renderViewport?.(80, 12, shiftedContext(regions));
    expect(regions.find((region) => region.id === "tasks-empty")?.clickOnly).toBe(true);
  });

  it("covers an empty column's placeholder row with its pointer region", async () => {
    let renders = 0;
    const regions: RenderedRegion[] = [];
    const board = createTaskKanbanBoard(
      {
        statuses: ["todo", "done"],
        columns: new Map([
          ["todo", [sidebarTestTask("T-001", "todo", [])]],
          ["done", []],
        ]),
        blocked: [],
        skipped: [],
      },
      () => undefined,
      { fullScreen: true, requestRender: () => renders++ },
    );
    const lines = board.renderViewport?.(80, 12, shiftedContext(regions)) ?? [];
    const placeholderRow = lines.findIndex((line) => line.includes("no tickets"));
    const emptyColumn = regions.find((region) => region.id === "task-column-1");

    expect(placeholderRow).toBeGreaterThanOrEqual(0);
    expect(emptyColumn).toBeDefined();
    expect(placeholderRow).toBeGreaterThanOrEqual(emptyColumn?.row ?? Number.MAX_SAFE_INTEGER);
    expect(placeholderRow).toBeLessThan((emptyColumn?.row ?? 0) + (emptyColumn?.height ?? 0));

    const terminal = new RecordingTerminal(80, 12);
    const tui = new TUI(terminal);
    tui.addChild(board);
    tui.setFocus(board);
    tui.start();
    try {
      await tui.waitForRenderForTest();
      const column = (emptyColumn?.column ?? 0) + 1;
      const row = placeholderRow + 1;
      terminal.sendInput(`\x1b[<0;${column};${row}M`);
      terminal.sendInput(`\x1b[<0;${column};${row}m`);
      expect(renders).toBe(1);
    } finally {
      tui.stop();
    }
  });

  it("routes bare /tasks through the shared fullscreen board frame", async () => {
    const h = createHarness({ cwd: makeProject() });
    await h.load(extension);
    const frames: string[] = [];
    await h.commands.get("tasks")?.handler(
      "",
      boardCtx(h, [undefined], (size) => {
        if (size !== undefined) frames.push(size);
      }),
    );
    expect(frames).toEqual(["fullscreen"]);
  });

  it("uses shared Form and SearchablePicker components for task creation", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const base = h.ctx as unknown as Record<string, unknown>;
    const ui = base["ui"] as Record<string, unknown>;
    const theme = ui["theme"] as Theme;
    let route = 0;
    const mounted: Component[] = [];
    const ctx = {
      ...base,
      ui: {
        ...ui,
        runBoard: async (rawOptions: unknown): Promise<unknown> => {
          route += 1;
          if (route === 1) return { route: "overlay", value: { kind: "create" } };
          if (route === 4) return { route: "overlay", value: undefined };
          const options = rawOptions as {
            readonly factory: (
              tui: { requestRender(): void },
              theme: Theme,
              keybindings: unknown,
              done: (value: unknown) => void,
            ) => Component;
          };
          return new Promise((resolve) => {
            const component = options.factory(
              { requestRender: (): void => {} },
              theme,
              undefined,
              (value): void => resolve({ route: "overlay", value }),
            );
            mounted.push(component);
            if (route === 2) {
              component.handleInput?.("shared task");
            } else {
              component.handleInput?.("hi");
            }
            component.handleInput?.("\r");
          });
        },
      },
    } as unknown as ExtensionContext;

    await h.commands.get("tasks")?.handler("", ctx);

    expect(h.notifications.at(-1)?.message).toBe("tasks: T-001 created");
    expect(route).toBe(4);
    expect(mounted[0]).toBeInstanceOf(Form);
    expect(mounted[1]).toBeInstanceOf(SearchablePicker);
    const created = readTask(openStore(root), "T-001");
    expect(created.meta.title).toBe("shared task");
    expect(created.meta.priority).toBe("high");
  });

  it("keeps task inputs and pickers centered when the host has no runBoard seam", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const overlays: Array<boolean | undefined> = [];

    await h.commands
      .get("tasks")
      ?.handler(
        "",
        fallbackBoardCtx(h, [{ kind: "create" }, "A new task", "high", undefined], overlays),
      );

    expect(overlays).toEqual([true, true, true, true]);
    expect(readTask(openStore(root), "T-001").meta.title).toBe("A new task");
  });

  it("the board's advertised `q` actually closes", () => {
    const items = [{ value: "T-001", label: "T-001 todo First" }];
    const results: Array<BoardAction | undefined> = [];
    const board = createTaskBoard(items, FAKE_LIST_THEME, (r) => results.push(r));
    expect(BOARD_HINT).toContain("q/esc close");
    board.handleInput?.("q");
    expect(results).toEqual([undefined]);
  });

  it("bare /tasks with a 'show' board action notifies that task's full detail", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const store = openStore(root);
    createTask(store, { title: "First task", priority: "high" });

    await h.commands.get("tasks")?.handler("", boardCtx(h, [{ kind: "show", id: "T-001" }]));
    expect(h.notifications.at(-1)?.message).toContain("T-001 todo !high First task");
  });

  it("board create captures title + priority; move picks a status from a submenu", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const store = openStore(root);
    createTask(store, { title: "First task" });

    // create: title via a centered `askInput`, then the priority submenu resolves "high".
    await h.commands
      .get("tasks")
      ?.handler("", boardCtx(h, [{ kind: "create" }, "A new task", "high"]));
    expect(readTask(store, "T-002").meta.title).toBe("A new task");
    expect(readTask(store, "T-002").meta.priority).toBe("high");

    // create: "none" on the priority submenu leaves priority unset.
    await h.commands
      .get("tasks")
      ?.handler("", boardCtx(h, [{ kind: "create" }, "No priority task", "none"]));
    expect(readTask(store, "T-003").meta.priority).toBeNull();

    // create: esc on the priority submenu (queue exhausted after the title) aborts the
    // whole create.
    await h.commands.get("tasks")?.handler("", boardCtx(h, [{ kind: "create" }, "Aborted task"]));
    expect(listTasks(store).map((d) => d.meta.id)).toEqual(["T-001", "T-002", "T-003"]);

    // move: the status submenu resolves "done" — no free-text status.
    await h.commands
      .get("tasks")
      ?.handler("", boardCtx(h, [{ kind: "move", id: "T-001" }, "done"]));
    expect(readTask(store, "T-001").meta.status).toBe("done");

    await h.commands
      .get("tasks")
      ?.handler("", boardCtx(h, [{ kind: "assign", id: "T-001" }, "jarod"]));
    expect(readTask(store, "T-001").meta.assignee).toBe("jarod");

    await h.commands.get("tasks")?.handler("", boardCtx(h, [{ kind: "assign", id: "T-001" }, ""]));
    expect(readTask(store, "T-001").meta.assignee).toBeNull();
  });

  it("board edit changes title/description/priority/tags/status/assignee inline", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const store = openStore(root);
    createTask(store, { title: "Original title" });
    const edit: BoardAction = { kind: "edit", id: "T-001" };
    const run = (actions: readonly (BoardAction | string | undefined)[]): Promise<void> | void =>
      h.commands.get("tasks")?.handler("", boardCtx(h, actions));

    await run([edit, "title", "Renamed title"]);
    expect(readTask(store, "T-001").meta.title).toBe("Renamed title");
    expect(h.notifications.at(-1)?.message).toBe("tasks: T-001 title updated");

    await run([edit, "description", "Fresh description"]);
    expect(readTask(store, "T-001").body).toBe("\nFresh description\n");

    await run([edit, "priority", "medium"]);
    expect(readTask(store, "T-001").meta.priority).toBe("medium");

    await run([edit, "tags", " cli , sync ,"]);
    expect(readTask(store, "T-001").meta.tags).toEqual(["cli", "sync"]);

    await run([edit, "status", "doing"]);
    expect(readTask(store, "T-001").meta.status).toBe("doing");

    await run([edit, "assignee", "jarod"]);
    expect(readTask(store, "T-001").meta.assignee).toBe("jarod");
  });

  it("board edit: esc on the field submenu leaves the task untouched", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const store = openStore(root);
    createTask(store, { title: "Untouched" });
    const before = readTask(store, "T-001");

    await h.commands.get("tasks")?.handler("", boardCtx(h, [{ kind: "edit", id: "T-001" }]));
    expect(readTask(store, "T-001")).toEqual(before);
  });

  it("esc cancels the board with no mutation", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const store = openStore(root);
    createTask(store, { title: "First task" });
    const before = listTasks(store);

    await h.commands.get("tasks")?.handler("", boardCtx(h, []));
    expect(listTasks(store)).toEqual(before);
  });
});
