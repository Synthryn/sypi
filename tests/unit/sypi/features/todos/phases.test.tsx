import { afterEach, describe, expect, it } from "vitest";
import type { TodoPhase } from "../../../../../apps/sypi/src/state/entities.ts";
import { Slot } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import { todos } from "../../../../../apps/sypi/src/features/todos/index.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const plan: TodoPhase[] = [
  {
    name: "Investigate",
    items: [
      { content: "Read the logs", status: "done" },
      { content: "Reproduce the crash", status: "in_progress" },
    ],
  },
  { name: "Fix", items: [{ content: "Patch the parser", status: "pending" }] },
];

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(todos, ["todos", "stop"], { settings });
  mounted = m;
  m.client.switchSession("s1");
  m.emit({ type: "todo.updated", sessionId: "s1", seq: 1, phases: plan });
  await m.settle();
  return m;
}

const press = async (m: Awaited<ReturnType<typeof mount>>, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};

/** Draws a `todo` tool call the way the transcript does, through its card slot. */
async function callTodo(settings: Record<string, Record<string, unknown>>, args: object) {
  const m = await mountFeature(todos, ["stop"], { settings });
  mounted = m;
  m.client.switchSession("s1");
  m.emit(
    { type: "message.started", sessionId: "s1", seq: 1, messageId: "m1", role: "assistant" },
    {
      type: "toolcall.started",
      sessionId: "s1",
      seq: 2,
      messageId: "m1",
      toolCallId: "c1",
      name: "todo",
      input: JSON.stringify(args),
    },
    { type: "toolcall.finished", sessionId: "s1", seq: 3, toolCallId: "c1", ok: true },
  );
  m.slots.register({
    slot: "stop",
    owner: "test",
    op: { kind: "add" },
    render: () => <Slot id="tool.card.todo" props={{ toolCallId: "c1" }} />,
  });
  await m.settle();
  return m;
}

describe("todo phases", () => {
  it("shows each phase with its progress count", async () => {
    const { view } = await mount();
    expect(view.frame()).toContain("Investigate 1/2");
    expect(view.frame()).toContain("Fix 0/1");
  });

  it("opens only the current phase; pressing a heading flips it", async () => {
    const m = await mount();
    expect(m.view.frame()).toContain("Reproduce the crash");
    expect(m.view.frame()).toContain("Fix 0/1");
    expect(m.view.frame()).not.toContain("Patch the parser");
    await press(m, /Fix/u);
    expect(m.view.frame()).toContain("Patch the parser");
    await press(m, /Investigate/u);
    expect(m.view.frame()).toContain("Investigate 1/2");
    expect(m.view.frame()).not.toContain("Read the logs");
    await press(m, /Investigate/u);
    expect(m.view.frame()).toContain("Read the logs");
  });

  it("the keyboard action collapses the phase holding the active task", async () => {
    const m = await mount();
    await m.actions.run("todos.togglePhase");
    await m.settle();
    expect(m.view.frame()).not.toContain("Reproduce the crash");
    expect(m.view.frame()).not.toContain("Patch the parser");
  });

  it("collapseOtherPhases=false opens every phase, and phaseCount reshapes the count", async () => {
    const m = await mount({
      todos: { collapseOtherPhases: false, phaseCount: "({done} of {total})" },
    });
    expect(m.view.frame()).toContain("Investigate (1 of 2)");
    expect(m.view.frame()).toContain("Patch the parser");
    expect(m.view.frame()).toContain("Read the logs");
    m.config.set(configWith({ todos: { collapseOtherPhases: true } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("Patch the parser");
  });

  it("a finished phase is collapsed once the next one is current", async () => {
    const m = await mount();
    m.emit({
      type: "todo.updated",
      sessionId: "s1",
      seq: 2,
      phases: [
        { name: "Done phase", items: [{ content: "Old task", status: "done" }] },
        { name: "Now", items: [{ content: "Current task", status: "in_progress" }] },
      ],
    });
    await m.settle();
    expect(m.view.frame()).toContain("Done phase 1/1");
    expect(m.view.frame()).not.toContain("Old task");
    expect(m.view.frame()).toContain("Current task");
  });
});

describe("todo update card", () => {
  it("names the task a done update changed, with the configured wording", async () => {
    const args = { op: "done", task: "Read the logs" };
    const m = await callTodo({}, args);
    expect(m.view.frame()).toContain("Completed");
    expect(m.view.frame()).toContain("\u25cf Read the logs");
    await m.view.unmount();
    mounted = await callTodo({ todos: { cardDone: "Finished", glyphDone: "X" } }, args);
    expect(mounted.view.frame()).toContain("Finished");
    expect(mounted.view.frame()).toContain("X Read the logs");
  });

  it("lists the tasks of a new plan up to the limit and counts the rest", async () => {
    const m = await callTodo(
      { todos: { cardMaxTasks: 2 } },
      { op: "init", phases: [{ name: "A", items: ["one", "two", "three", "four"] }] },
    );
    expect(m.view.frame()).toContain("Planned");
    expect(m.view.frame()).toContain("two");
    expect(m.view.frame()).not.toContain("three");
    expect(m.view.frame()).toContain("+2 more");
  });

  it("names removed tasks and a whole phase with the remove wording", async () => {
    const m = await callTodo({}, { op: "rm", items: ["one", "two"] });
    expect(m.view.frame()).toContain("Removed");
    expect(m.view.frame()).toContain("two");
    await m.view.unmount();
    mounted = await callTodo({}, { op: "done", phase: "Investigate" });
    expect(mounted.view.frame()).toContain("Investigate");
  });

  it("cardEnabled=false falls back to the generic tool card", async () => {
    const m = await callTodo(
      { todos: { cardEnabled: false } },
      { op: "done", task: "Read the logs" },
    );
    expect(m.view.frame()).not.toContain("Completed");
  });
});
