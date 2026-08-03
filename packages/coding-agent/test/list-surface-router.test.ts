import { describe, expect, it } from "vitest";
import { type AbortReceipt, createAbortRoot } from "../src/core/abort.ts";
import { KEY_DOWN, KEY_ESC } from "../src/core/tui/list-surface-event.ts";
import { FocusStack } from "../src/core/tui/list-surface-focus.ts";
import {
  InputRouter,
  type PositionedMouse,
  type RouterHost,
} from "../src/core/tui/list-surface-router.ts";
import { ListSurface } from "../src/core/tui/list-surface.ts";
import type { Foreground } from "../src/core/tui/span.ts";

const fg: Foreground = (_role, text) => text;

// ESC (U+001B) prefix for SGR mouse reports; assembled via String.fromCharCode
// so the control character is not embedded in a regex literal.
const MOUSE_REPORT_PATTERN = new RegExp(
  `^${String.fromCharCode(27)}\\[<(\\d+);(\\d+);(\\d+)([Mm])$`,
  "u",
);

function mouse(data: string): PositionedMouse | null {
  const match = MOUSE_REPORT_PATTERN.exec(data);
  if (match === null) return null;
  const [, buttonText, columnText, rowText, suffix] = match;
  const button = Number(buttonText);
  const column = Number(columnText);
  const row = Number(rowText);
  if (![button, column, row].every(Number.isSafeInteger) || column < 1 || row < 1) return null;
  const release = suffix === "m";
  const wheelDelta = (button & 64) !== 0 ? ((button & 1) !== 0 ? 1 : -1) : null;
  const motion = (button & 32) !== 0 && wheelDelta === null;
  return {
    row: row - 1,
    release,
    wheel: wheelDelta,
    motion,
    leftClick: !release && wheelDelta === null && !motion && (button & 3) === 0,
  };
}

function click(row: number): string {
  return `\x1b[<0;1;${row + 1}M`;
}

function wheel(row: number): string {
  return `\x1b[<65;1;${row + 1}M`;
}

interface Harness {
  readonly router: InputRouter;
  readonly stack: FocusStack;
  readonly board: ListSurface;
  readonly opened: number[];
  readonly aborts: number[];
  live: number;
  clock: number;
}

function harness(overrides: Partial<RouterHost> = {}): Harness {
  const opened: number[] = [];
  const aborts: number[] = [];
  const board = new ListSurface({
    id: "board",
    pointer: "full",
    fg,
    density: "dense",
    budget: 20,
    emptyState: "board: nothing here yet - q/esc close",
    onActivate: (index) => opened.push(index),
  });
  board.setItems(
    Array.from({ length: 5 }, (_, index) => ({
      header: `item ${index}`,
      summary: [`sum ${index}`],
    })),
  );
  const stack = new FocusStack();
  const state = { live: 0, clock: 0 };
  const router = new InputRouter({
    stack,
    surface: () => board,
    decodeMouse: mouse,
    liveCount: () => state.live,
    abort: (): Promise<AbortReceipt> => {
      aborts.push(state.clock);
      state.live = 0;
      return Promise.resolve({
        cancelled: { request: 0, tool: 0, subagent: 0, stream: 0, timer: 0 },
        failures: [],
        total: 0,
        clean: true,
      });
    },
    editor: () => ({ bashMode: false, editorEmpty: true }),
    doubleEscapeAction: () => "tree",
    now: () => (state.clock += 1),
    ...overrides,
  });
  return {
    router,
    stack,
    board,
    opened,
    aborts,
    get live(): number {
      return state.live;
    },
    set live(value: number) {
      state.live = value;
    },
    get clock(): number {
      return state.clock;
    },
    set clock(value: number) {
      state.clock = value;
    },
  };
}

describe("list-surface router order", () => {
  it("decodes mouse bytes before anything reads them as keystrokes", async () => {
    const subject = harness();
    subject.stack.push(subject.board.layer);
    subject.board.render(60);
    const outcome = await subject.router.feed(wheel(0));
    expect(outcome.kind).toBe("handled");
    expect(outcome.kind === "handled" && outcome.intent.source).toBe("pointer");
    expect(subject.board.cursor.index).toBe(1);
  });

  it("drops a pointer intent addressed to the transcript while keys still land", async () => {
    const subject = harness();
    subject.board.render(60);
    const dropped = await subject.router.feed(wheel(0));
    expect(dropped.kind).toBe("dropped");
    expect(dropped.kind === "dropped" && dropped.reason).toContain("no pointer input");
    expect((await subject.router.feed(KEY_DOWN)).kind).toBe("handled");
  });

  it("subtracts frame chrome rows before placing a click", async () => {
    const subject = harness({ rowOffset: () => 2 });
    subject.stack.push(subject.board.layer);
    const rows = subject.board.render(60);
    const row = rows.findIndex((line) => line.includes("item 2"));
    await subject.router.feed(click(row + 2));
    expect(subject.opened).toEqual([2]);
  });
});

describe("list-surface router escape ladder", () => {
  it("aborts while anything is running from every focus depth", async () => {
    for (const depth of [0, 1, 3]) {
      const subject = harness();
      for (let index = 0; index < depth; index += 1) {
        subject.stack.push({ id: `layer-${index}`, pointer: "full" });
      }
      subject.live = 2;
      expect((await subject.router.feed(KEY_ESC)).kind).toBe("abort");
      expect(subject.aborts).toHaveLength(1);
    }
  });

  it("falls through to surface dismissal once nothing is running", async () => {
    const subject = harness();
    subject.stack.push(subject.board.layer);
    subject.board.render(60);
    const outcome = await subject.router.feed(KEY_ESC);
    expect(outcome.kind).toBe("handled");
    expect(outcome.kind === "handled" && outcome.intent.kind).toBe("cancel");
    expect(subject.aborts).toEqual([]);
  });

  it("opens the configured navigation on a second escape inside the window", async () => {
    const subject = harness();
    await subject.router.feed(KEY_ESC);
    expect(await subject.router.feed(KEY_ESC)).toEqual({ kind: "navigate", to: "tree" });
  });

  it("keeps the double gesture unreachable while work is live", async () => {
    const subject = harness();
    subject.live = 1;
    expect((await subject.router.feed(KEY_ESC)).kind).toBe("abort");
    expect((await subject.router.feed(KEY_ESC)).kind).not.toBe("abort");
  });

  it("leaves shell-command mode before reaching the surface", async () => {
    const subject = harness({ editor: () => ({ bashMode: true, editorEmpty: true }) });
    expect(await subject.router.feed(KEY_ESC)).toEqual({ kind: "exit-bash-mode" });
  });
});

describe("list-surface router unclaimed input", () => {
  it("hands unclaimed bytes back as text", async () => {
    expect(await harness().router.feed("hello")).toEqual({ kind: "text", data: "hello" });
  });

  it("ignores an unclaimed mouse report", async () => {
    const subject = harness();
    subject.stack.push(subject.board.layer);
    subject.board.render(60);
    expect((await subject.router.feed("\x1b[<0;1;1m")).kind).toBe("ignored");
    expect(subject.opened).toEqual([]);
  });
});

describe("list-surface router with the real abort tree", () => {
  it("stops the request, tools, and subagents in one press", async () => {
    const session = createAbortRoot("session", { now: () => 0 });
    const stopped: string[] = [];
    const subject = harness({
      liveCount: () => session.liveCount(),
      abort: () => session.abort(),
    });
    const request = session.child("request", "turn-1");
    request.onCancel(() => {
      stopped.push("request");
    });
    request.child("tool", "bash").onCancel(() => {
      stopped.push("bash");
    });
    request.child("subagent", "reviewer").onCancel(() => {
      stopped.push("reviewer");
    });

    expect((await subject.router.feed(KEY_ESC)).kind).toBe("abort");
    expect(stopped.toSorted()).toEqual(["bash", "request", "reviewer"]);
    expect(session.liveCount()).toBe(0);
  });
});
