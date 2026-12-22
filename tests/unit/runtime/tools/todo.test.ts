import { appendFileSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  applyTodoOperation,
  formatTodos,
  parseTodoArguments,
  summarizeTodos,
  TodoStore,
  type TodoPhase,
} from "../../../../packages/runtime/src/tools/todo.ts";

const plan = (phases: Record<string, string[]>) =>
  ({
    op: "init",
    phases: Object.entries(phases).map(([name, items]) => ({ name, items })),
  }) as const;

const states = (phases: readonly TodoPhase[]): string[] =>
  phases.flatMap((phase) => phase.items.map((item) => `${item.content}:${item.status}`));

function applied(current: readonly TodoPhase[], args: Parameters<typeof applyTodoOperation>[1]) {
  const result = applyTodoOperation(current, args);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.phases;
}

const three = () => applied([], plan({ A: ["a1", "a2"], B: ["b1"], C: ["c1"] }));

it("rm deletes tasks or a whole phase and drops phases left empty", () => {
  const start = three();
  expect(states(applied(start, { op: "rm", task: "a2" }))).toEqual([
    "a1:in_progress",
    "b1:pending",
    "c1:pending",
  ]);
  const noB = applied(start, { op: "rm", phase: "B" });
  expect(noB.map((phase) => phase.name)).toEqual(["A", "C"]);
  const emptied = applied(start, { op: "rm", items: ["b1", "c1"] });
  expect(emptied.map((phase) => phase.name)).toEqual(["A"]);
  // Removing the active task promotes the next pending one.
  expect(states(applied(start, { op: "rm", task: "a1" }))).toEqual([
    "a2:in_progress",
    "b1:pending",
    "c1:pending",
  ]);
  expect(applyTodoOperation(start, { op: "rm", task: "nope" })).toMatchObject({ ok: false });
  expect(applyTodoOperation(start, { op: "rm", phase: "Z" })).toMatchObject({ ok: false });
  expect(applyTodoOperation(start, { op: "rm" })).toMatchObject({ ok: false });
});

it("view changes nothing and the list renders compactly", () => {
  const start = applied(three(), { op: "done", task: "a1" });
  expect(applied(start, { op: "view" })).toEqual(start);
  expect(formatTodos(start)).toBe(
    ["A 1/2", "[x] a1", "[>] a2", "B 0/1", "[ ] b1", "C 0/1", "[ ] c1"].join("\n"),
  );
  expect(summarizeTodos(start)).toBe('1/4 finished; in progress: "a2".');
});

it("keeps exactly one task in progress and advances when it finishes", () => {
  let list = three();
  expect(states(list)[0]).toBe("a1:in_progress");
  list = applied(list, { op: "start", task: "b1" });
  expect(states(list)).toEqual(["a1:pending", "a2:pending", "b1:in_progress", "c1:pending"]);
  // Finishing out of order is allowed and does not disturb the active task.
  list = applied(list, { op: "done", task: "c1" });
  expect(states(list)).toEqual(["a1:pending", "a2:pending", "b1:in_progress", "c1:done"]);
  list = applied(list, { op: "done", task: "b1" });
  expect(states(list)).toEqual(["a1:in_progress", "a2:pending", "b1:done", "c1:done"]);
  list = applied(list, { op: "drop", phase: "A" });
  expect(states(list).filter((entry) => entry.endsWith(":in_progress"))).toEqual([]);
  expect(summarizeTodos(list)).toBe("4/4 finished; all finished.");
});

it("refuses invalid operations without touching the list", () => {
  const start = three();
  const refused = (args: Parameters<typeof applyTodoOperation>[1]) =>
    applyTodoOperation(start, args);
  expect(refused({ op: "init" })).toMatchObject({ ok: false });
  expect(refused(plan({ A: [] }))).toMatchObject({ ok: false });
  expect(refused({ op: "start" })).toMatchObject({ ok: false });
  expect(refused({ op: "start", items: ["a1", "a2"] })).toMatchObject({ ok: false });
  expect(refused({ op: "done", task: "A1" })).toMatchObject({ ok: false });
  expect(refused({ op: "append" })).toMatchObject({ ok: false });
  expect(refused({ op: "append", items: ["b1"] })).toMatchObject({ ok: false });
  expect(refused({ op: "drop", phase: "Nope" })).toMatchObject({ ok: false });
  expect(parseTodoArguments({ op: "view" })).toEqual({ op: "view" });
  expect(parseTodoArguments({ op: "rm", task: "x", phases: null })).toEqual({
    op: "rm",
    task: "x",
  });
  expect(parseTodoArguments({ op: "delete" })).toHaveProperty("error");
  expect(parseTodoArguments({ op: "rm", items: [1] })).toHaveProperty("error");
});

it("a resumed session restores progress; view and refused ops are not journaled", () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-todo-resume-"));
  try {
    const store = new TodoStore(directory);
    store.apply("s", plan({ A: ["a1", "a2"], B: ["b1"] }));
    store.apply("s", { op: "done", task: "a1" });
    store.apply("s", { op: "view" });
    store.apply("s", { op: "done", task: "missing" });
    store.apply("s", { op: "rm", task: "b1" });
    const resumed = new TodoStore(directory);
    expect(states(resumed.read("s"))).toEqual(["a1:done", "a2:in_progress"]);
    expect(resumed.apply("s", { op: "done", task: "a2" }).ok).toBe(true);
    expect(states(new TodoStore(directory).read("s"))).toEqual(["a1:done", "a2:done"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("rm naming one task twice removes only that task", () => {
  expect(states(applied(three(), { op: "rm", items: ["a1", "a1"] }))).toEqual([
    "a2:in_progress",
    "b1:pending",
    "c1:pending",
  ]);
});

it("keeps a write made after a torn last line", () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "sypi-todo-")));
  try {
    new TodoStore(directory).apply("s", plan({ A: ["a1"] }));
    const [name] = readdirSync(directory);
    appendFileSync(join(directory, name as string), '[{"name":"A","ite');
    new TodoStore(directory).apply("s", { op: "append", items: ["a2"] });
    expect(states(new TodoStore(directory).read("s"))).toEqual(["a1:in_progress", "a2:pending"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
