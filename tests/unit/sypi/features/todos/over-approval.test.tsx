import { expect, it } from "vitest";
import { todos } from "../../../../../apps/sypi/src/features/todos/index.tsx";
import { mountFeature } from "../testing.tsx";

const phases = [
  {
    name: "Greeting",
    items: ["One", "Two", "Three"].map((content) => ({ content, status: "pending" as const })),
  },
];

it.each([
  { rows: 24, whole: false },
  { rows: 36, whole: true },
])(
  "over a waiting permission the stack is one line where it does not fit: %o",
  async ({ rows, whole }) => {
    const m = await mountFeature(todos, ["todos"], { columns: 80, rows });
    m.client.switchSession("s1");
    m.emit({ type: "todo.updated", sessionId: "s1", seq: 1, phases });
    await m.settle();
    expect(m.view.frame()).toContain("Three");
    m.emit({
      type: "approval.requested",
      sessionId: "s1",
      seq: 2,
      approvalId: "a1",
      prompt: "edit",
    });
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("Todos 0/3");
    expect(frame.includes("Three")).toBe(whole);
    await m.view.unmount();
  },
);
