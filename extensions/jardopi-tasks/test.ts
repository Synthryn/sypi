/**
 * jardopi-tasks — ordna on-disk format round-trip (byte-compatible), config-
 * driven IDs/statuses, store CRUD, git commit, and the `tasks` tool + `/tasks`
 * command wrapper. Temp dirs only; never the repo's real tasks/ or .ordna/.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SelectListTheme } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import { findOrdnaRoot, readConfig } from "./config.ts";
import { parseTask, serializeTask } from "./frontmatter.ts";
import {
  assignTask,
  commitTasks,
  createTask,
  listTasks,
  listTasksWithDiagnostics,
  moveTask,
  nextId,
  normalizeId,
  openStore,
  readTask,
  utcToday,
} from "./store.ts";
import { parseYamlBlock } from "./yaml.ts";
import extension, {
  BOARD_HINT,
  type BoardAction,
  buildTaskRows,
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
title: Add jpi CLI alias (rename/alias jardopi)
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

Invoke the CLI as \`jpi\` (short), not only \`jardopi\`.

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

function makeProject(): string {
  const root = mkdtempSync(join(tmpdir(), "jardopi-tasks-"));
  mkdirSync(join(root, ".ordna"));
  writeFileSync(join(root, ".ordna", "config.yaml"), CONFIG_YAML);
  mkdirSync(join(root, "tasks"));
  return root;
}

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
      "title: Add jpi CLI alias (rename/alias jardopi)",
      'title: "Add jpi CLI alias (rename/alias jardopi)"',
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

  it("allocates ids past the zero-pad width and normalizes lookups", () => {
    const store = openStore(makeProject());
    writeFileSync(join(store.tasksDir, "T-999.md"), FIXTURE_PLAIN.replace("T-032", "T-999"));
    expect(nextId(store)).toBe("T-1000");
    expect(normalizeId(store, "32")).toBe("T-032");
    expect(normalizeId(store, "t-32")).toBe("T-032");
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

  it("commit stages tasksDir and commits; no-op when clean", () => {
    const root = makeProject();
    const git = (args: string[]): string =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
    git(["init", "-q"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "test"]);
    git(["config", "commit.gpgsign", "false"]);
    const store = openStore(root);
    createTask(store, { title: "One" });
    expect(commitTasks(store)).toBe("committed 1 file(s)");
    expect(commitTasks(store, "custom")).toBe("nothing to commit");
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

  it("tool surfaces a clear error outside an ordna project", async () => {
    const h = createHarness({ cwd: mkdtempSync(join(tmpdir(), "jardopi-no-ordna-")) });
    await h.load(extension);
    const res = await h.callTool("tasks", { op: "list" });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toMatch(/not an ordna project/);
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

// ── T-109: /tasks board-on-enter ────────────────────────────────────────────

/** Identity SelectListTheme so the board renders without an initialized theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

/**
 * A ctx whose `ui.custom` resolves each queued board action in turn (undefined
 * once the queue is empty, i.e. esc/cancel), so `/tasks`'s board loop is
 * drivable end-to-end. `ui.input` stays bound to the harness's input queue.
 */
function boardCtx(h: Harness, actions: readonly (BoardAction | undefined)[]): ExtensionContext {
  const queue = [...actions];
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  return {
    ...base,
    ui: { ...ui, custom: async () => (queue.length > 0 ? queue.shift() : undefined) },
  } as unknown as ExtensionContext;
}

describe("/tasks board (T-109)", () => {
  it("builds board rows from every task, showing id/status/title", () => {
    const store = openStore(makeProject());
    createTask(store, { title: "First task", priority: "high" });
    createTask(store, { title: "Second", status: "doing" });
    const rows = buildTaskRows(listTasks(store));
    expect(rows.map((r) => r.label)).toEqual(["T-001 todo !high First task", "T-002 doing Second"]);
  });

  it("maps enter/c/m/a/esc to show/create/move/assign/cancel on the hovered row", () => {
    const items = [
      { value: "T-001", label: "T-001 todo First" },
      { value: "T-002", label: "T-002 todo Second" },
    ];
    const results: Array<BoardAction | undefined> = [];
    const board = createTaskBoard(items, FAKE_LIST_THEME, (r) => results.push(r));
    expect(board.render(80).at(-1)).toBe(BOARD_HINT);
    board.handleInput?.("c"); // create — no hovered-row requirement
    board.handleInput?.("m"); // move on the hovered (first) row
    board.handleInput?.("a"); // assign on the hovered row
    board.handleInput?.("\r"); // enter → show (SelectList confirm)
    board.handleInput?.(""); // esc → cancel
    expect(results).toEqual([
      { kind: "create" },
      { kind: "move", id: "T-001" },
      { kind: "assign", id: "T-001" },
      { kind: "show", id: "T-001" },
      undefined,
    ]);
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

  it("board create/move/assign each mutate the store and refresh the rows", async () => {
    const root = makeProject();
    const h = createHarness({ cwd: root });
    await h.load(extension);
    const store = openStore(root);
    createTask(store, { title: "First task" });

    h.queueInput("A new task");
    await h.commands.get("tasks")?.handler("", boardCtx(h, [{ kind: "create" }]));
    expect(listTasks(store).map((d) => d.meta.id)).toEqual(["T-001", "T-002"]);

    h.queueInput("done");
    await h.commands.get("tasks")?.handler("", boardCtx(h, [{ kind: "move", id: "T-001" }]));
    expect(readTask(store, "T-001").meta.status).toBe("done");

    h.queueInput("jarod");
    await h.commands.get("tasks")?.handler("", boardCtx(h, [{ kind: "assign", id: "T-001" }]));
    expect(readTask(store, "T-001").meta.assignee).toBe("jarod");

    h.queueInput("");
    await h.commands.get("tasks")?.handler("", boardCtx(h, [{ kind: "assign", id: "T-001" }]));
    expect(readTask(store, "T-001").meta.assignee).toBeNull();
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
