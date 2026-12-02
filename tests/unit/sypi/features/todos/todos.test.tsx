import { afterEach, describe, expect, it, vi } from "vitest";
import type { TodoPhase } from "../../../../../apps/sypi/src/state/entities.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { todos } from "../../../../../apps/sypi/src/features/todos/index.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  mounted = await mountFeature(todos, ["todos"], { settings });
  mounted.client.switchSession("s1");
  return mounted;
}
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

describe("todo list", () => {
  it("is hidden while empty, shows phases and items, and follows a new event", async () => {
    const { view, emit, settle } = await mount();
    expect(view.frame().trim()).toBe("");
    emit({ type: "todo.updated", sessionId: "s1", seq: 1, phases: plan });
    await settle();
    const frame = view.frame();
    expect(frame).toContain("Todos 1/3");
    for (const text of ["Investigate", "Read the logs", "Reproduce the crash", "Fix 0/1"]) {
      expect(frame).toContain(text);
    }
    expect(frame).not.toContain("Patch the parser");
    expect(frame).toContain("\u25cf Read the logs");
    expect(frame).toContain("\u25ba Reproduce the crash");
    expect(frame).toContain("\u25b8 Fix");
    emit({
      type: "todo.updated",
      sessionId: "s1",
      seq: 2,
      phases: [{ name: "Fix", items: [{ content: "Patch the parser", status: "dropped" }] }],
    });
    await settle();
    expect(view.frame()).not.toContain("Investigate");
    expect(view.frame()).toContain("\u00d7 Patch the parser");
    emit({ type: "todo.updated", sessionId: "s1", seq: 3, phases: [] });
    await settle();
    expect(view.frame().trim()).toBe("");
  });

  it("clears a finished task from view once it has been done long enough", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { view, emit, settle } = await mount({ todos: { clearAfterSeconds: 30 } });
      emit({ type: "todo.updated", sessionId: "s1", seq: 1, phases: plan });
      await settle();
      expect(view.frame()).toContain("Read the logs");
      vi.setSystemTime(Date.now() + 29_000);
      emit({ type: "todo.updated", sessionId: "s1", seq: 2, phases: plan });
      await settle();
      expect(view.frame()).toContain("Read the logs");
      vi.setSystemTime(Date.now() + 2_000);
      emit({ type: "todo.updated", sessionId: "s1", seq: 3, phases: plan });
      await settle();
      expect(view.frame()).not.toContain("Read the logs");
      expect(view.frame()).toContain("Todos 1/3");
      expect(view.frame()).toContain("Reproduce the crash");
    } finally {
      vi.useRealTimers();
    }
  });

  it("never clears a finished task while the setting is 0", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { view, emit, settle } = await mount();
      emit({ type: "todo.updated", sessionId: "s1", seq: 1, phases: plan });
      await settle();
      vi.setSystemTime(Date.now() + 86_400_000);
      emit({ type: "todo.updated", sessionId: "s1", seq: 2, phases: plan });
      await settle();
      expect(view.frame()).toContain("Read the logs");
    } finally {
      vi.useRealTimers();
    }
  });

  it("collapses to its heading through the toggle action and expands again", async () => {
    const { view, emit, actions, settle } = await mount();
    emit({ type: "todo.updated", sessionId: "s1", seq: 1, phases: plan });
    await settle();
    await actions.run("todos.toggle");
    await settle();
    expect(view.frame()).toContain("Todos 1/3");
    expect(view.frame()).not.toContain("Read the logs");
    await actions.run("todos.toggle");
    await settle();
    expect(view.frame()).toContain("Read the logs");
  });

  it("glyphs, title and visibility come from settings", async () => {
    const { view, emit, config, settle } = await mount({
      todos: { glyphDone: "X", title: "Plan" },
    });
    emit({ type: "todo.updated", sessionId: "s1", seq: 1, phases: plan });
    await settle();
    expect(view.frame()).toContain("X Read the logs");
    expect(view.frame()).toContain("Plan 1/3");
    config.set(configWith({ todos: { enabled: false } }));
    await settle();
    expect(view.frame().trim()).toBe("");
  });

  it("offers a Board button that follows the board setting", async () => {
    const { view, emit, config, settle } = await mount();
    emit({ type: "todo.updated", sessionId: "s1", seq: 1, phases: plan });
    await settle();
    expect(view.frame()).toContain("Board");
    config.set(configWith({ todoBoard: { enabled: false } }));
    await settle();
    expect(view.frame()).not.toContain("Board");
  });
});
