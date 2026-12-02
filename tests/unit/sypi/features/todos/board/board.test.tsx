import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeControl } from "../../../../../../apps/sypi/src/runtime/control.ts";
import type { TodoPhase } from "../../../../../../apps/sypi/src/state/entities.ts";
import { mountFeature } from "../../testing.tsx";
import { todoBoardFeature } from "../../../../../../apps/sypi/src/features/todos/board/index.tsx";
import {
  BOARD_OPEN,
  formatElapsed,
} from "../../../../../../apps/sypi/src/features/todos/board/model.ts";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

const plan: TodoPhase[] = [
  {
    name: "Investigate",
    items: [
      { content: "Read the logs", status: "done" },
      { content: "Reproduce the crash", status: "in_progress" },
    ],
  },
  {
    name: "Fix",
    items: [
      { content: "Patch the parser", status: "pending" },
      { content: "Rewrite the lexer", status: "dropped" },
    ],
  },
];

async function mountBoard(
  options: { settings?: Record<string, Record<string, unknown>>; columns?: number } = {},
) {
  const clock = { at: 1_000_000 };
  const send = vi.fn<(text: string) => Promise<{ ok: true }>>(async () => ({ ok: true }));
  const m = await mountFeature(
    todoBoardFeature({ control: { send } as unknown as RuntimeControl, now: () => clock.at }),
    ["transcript", "composer"],
    {
      columns: options.columns ?? 120,
      rows: 30,
      ...(options.settings === undefined ? {} : { settings: options.settings }),
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
  unmounts.push(() => m.view.unmount());
  m.client.switchSession("s1");
  m.emit({ type: "todo.updated", sessionId: "s1", seq: 1, phases: plan });
  await m.actions.run(BOARD_OPEN);
  await m.settle();
  return { ...m, clock, send };
}

describe("todo board", () => {
  it("replaces the transcript with a column per status and a card per task", async () => {
    const { view } = await mountBoard();
    const frame = view.frame();
    expect(frame).not.toContain("TRANSCRIPT");
    for (const text of ["To do", "In progress", "Done", "Skipped"]) expect(frame).toContain(text);
    for (const task of [
      "Read the logs",
      "Reproduce the crash",
      "Patch the parser",
      "Rewrite the lexer",
    ]) {
      expect(frame).toContain(task);
    }
    // The nested steps of a card: tasks done in its phase.
    expect(frame).toContain("1/2 in Investigate");
  });

  it("shows how long a task has been running, to the minute", async () => {
    const { view, clock, settle } = await mountBoard();
    clock.at += 5 * 60_000;
    await settle();
    expect(view.frame()).toContain("5m");
    expect(formatElapsed(30_000)).toBe("<1m");
    expect(formatElapsed(65 * 60_000)).toBe("1h 5m");
  });

  it("clears a done card after the configured time and leaves the agent's list alone", async () => {
    const { view, clock, client, emit, settle } = await mountBoard({
      settings: { todoBoard: { clearDoneSeconds: 60 } },
    });
    expect(view.frame()).toContain("Read the logs");
    clock.at += 61_000;
    emit({ type: "todo.updated", sessionId: "s1", seq: 2, phases: plan });
    await settle();
    expect(view.frame()).not.toContain("Read the logs");
    expect(view.frame()).toContain("Reproduce the crash");
    expect(view.frame()).toContain("Rewrite the lexer");
    expect(client.get().entities.activity["s1"]?.todos).toEqual(plan);
  });

  it("moves with the arrow keys and queues a note for the focused card", async () => {
    const { view, send, settle } = await mountBoard();
    await view.user.keyboard("{ArrowLeft}");
    await view.user.keyboard("n");
    await view.user.keyboard("check edge cases");
    await view.user.keyboard("{Enter}");
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toContain('"Patch the parser"');
    expect(send.mock.calls[0]?.[0]).toContain("check edge cases");
    expect(view.frame()).toContain("Queued your note for the agent.");
  });

  it("asks the agent to skip the focused task and never edits its list", async () => {
    const { view, send, client } = await mountBoard();
    await view.user.keyboard("s");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toContain('skip your todo "Reproduce the crash"');
    expect(client.get().entities.activity["s1"]?.todos).toEqual(plan);
  });

  it("does not offer to skip a finished task", async () => {
    const { view, send } = await mountBoard();
    await view.user.keyboard("{ArrowRight}");
    await view.user.keyboard("s");
    expect(send).not.toHaveBeenCalled();
  });

  it("folds the done column to its heading and count", async () => {
    const { view } = await mountBoard();
    expect(view.frame()).toContain("Read the logs");
    await view.user.keyboard("c");
    const frame = view.frame();
    expect(frame).not.toContain("Read the logs");
    expect(frame).toContain("Done 1");
  });

  it("closes with Escape and brings the transcript back", async () => {
    const { view, settle } = await mountBoard();
    await view.user.keyboard("{Escape}");
    await settle();
    expect(view.frame()).toContain("TRANSCRIPT");
  });

  it("falls back to one stacked list below the configured width", async () => {
    const wide = await mountBoard();
    expect(rowOf(wide.view.frame(), "To do")).toBe(rowOf(wide.view.frame(), "In progress"));
    const narrow = await mountBoard({ columns: 60 });
    expect(rowOf(narrow.view.frame(), "To do")).toBeLessThan(
      rowOf(narrow.view.frame(), "In progress"),
    );
  });

  it("follows its settings", async () => {
    const hidden = await mountBoard({ settings: { todoBoard: { showDropped: false } } });
    expect(hidden.view.frame()).not.toContain("Skipped");
    expect(hidden.view.frame()).not.toContain("Rewrite the lexer");
    const folded = await mountBoard({ settings: { todoBoard: { collapseDone: true } } });
    expect(folded.view.frame()).not.toContain("Read the logs");
    const compact = await mountBoard({ settings: { todoBoard: { density: "compact" } } });
    expect(compact.view.frame()).not.toContain("1/2 in Investigate");
    const quiet = await mountBoard({ settings: { todoBoard: { showElapsed: false } } });
    quiet.clock.at += 5 * 60_000;
    await quiet.settle();
    expect(quiet.view.frame()).not.toContain("5m");
    const named = await mountBoard({ settings: { todoBoard: { pending: "Backlog" } } });
    expect(named.view.frame()).toContain("Backlog");
  });

  it("offers no command while disabled", async () => {
    const m = await mountFeature(todoBoardFeature({ control: {} as RuntimeControl }), [], {
      settings: { todoBoard: { enabled: false } },
    });
    unmounts.push(() => m.view.unmount());
    await expect(Promise.resolve().then(() => m.actions.run(BOARD_OPEN))).rejects.toThrow(
      "unknown action",
    );
  });
});
