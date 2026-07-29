/**
 * The one input pipeline. Order is the contract: mouse bytes decode before
 * anything reads them as keys, the global gestures resolve before focus, and
 * only what is left reaches the surface that owns input.
 */
import { describe, expect, it } from "vitest";
import { type AbortReceipt, createAbortRoot } from "../../core/abort.ts";
import type { Fg } from "../../core/card.ts";
import { KEY_DOWN, KEY_ESC } from "../../core/tui/event.ts";
import { FocusStack } from "../../core/tui/focus.ts";
import { InputRouter, type RouterHost } from "../../core/tui/shell/router.ts";
import { ListSurface } from "../../core/tui/shell/surface.ts";
import { Transcript } from "../../core/tui/shell/transcript.ts";

const fg: Fg = (_role, text) => text;

/** A left-click report on terminal row `row` (SGR-1006, 1-based on the wire). */
function click(row: number): string {
  return `\x1b[<0;1;${row + 1}M`;
}

/** A wheel-down report on terminal row `row`. */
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
    Array.from({ length: 5 }, (_, i) => ({ header: `item ${i}`, summary: [`sum ${i}`] })),
  );
  const stack = new FocusStack();
  const state = { live: 0, clock: 0 };
  const router = new InputRouter({
    stack,
    surface: () => board,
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

describe("core/tui/shell router order", () => {
  it("decodes mouse bytes before anything reads them as keystrokes", async () => {
    const h = harness();
    h.stack.push(h.board.layer);
    h.board.render(60);
    const outcome = await h.router.feed(wheel(0));
    expect(outcome.kind).toBe("handled");
    expect(outcome.kind === "handled" && outcome.intent.source).toBe("pointer");
    expect(h.board.cursor.index).toBe(1);
  });

  it("drops a pointer intent addressed to the transcript, keys still land", async () => {
    const h = harness();
    h.board.render(60);
    const dropped = await h.router.feed(wheel(0));
    expect(dropped.kind).toBe("dropped");
    expect(dropped.kind === "dropped" && dropped.reason).toContain("no pointer input");

    const key = await h.router.feed(KEY_DOWN);
    expect(key.kind).toBe("handled");
  });

  it("subtracts a frame's chrome rows before placing a click", async () => {
    const h = harness({ rowOffset: () => 2 });
    h.stack.push(h.board.layer);
    const rows = h.board.render(60);
    const surfaceRow = rows.findIndex((line) => line.includes("item 2"));
    await h.router.feed(click(surfaceRow + 2));
    expect(h.opened).toEqual([2]);
  });
});

describe("core/tui/shell router escape ladder", () => {
  it("aborts while anything is running, from whatever owns focus", async () => {
    for (const depth of [0, 1, 3]) {
      const h = harness();
      for (let i = 0; i < depth; i++) h.stack.push({ id: `layer-${i}`, pointer: "full" });
      h.live = 2;
      const outcome = await h.router.feed(KEY_ESC);
      expect(outcome.kind).toBe("abort");
      expect(h.aborts.length).toBe(1);
    }
  });

  it("falls through to the surface's dismiss once nothing is running", async () => {
    const h = harness();
    h.stack.push(h.board.layer);
    h.board.render(60);
    const outcome = await h.router.feed(KEY_ESC);
    expect(outcome.kind).toBe("handled");
    expect(outcome.kind === "handled" && outcome.intent.kind).toBe("cancel");
    expect(h.aborts).toEqual([]);
  });

  it("opens the configured navigation on a second escape inside the window", async () => {
    const h = harness();
    await h.router.feed(KEY_ESC);
    const second = await h.router.feed(KEY_ESC);
    expect(second).toEqual({ kind: "navigate", to: "tree" });
  });

  it("leaves the double gesture unreachable while work is live, which is the point", async () => {
    const h = harness();
    h.live = 1;
    expect((await h.router.feed(KEY_ESC)).kind).toBe("abort");
    // The abort cleared the live work, so the next press arms the gesture.
    expect((await h.router.feed(KEY_ESC)).kind).not.toBe("abort");
  });

  it("leaves shell-command mode before it reaches the surface", async () => {
    const h = harness({ editor: () => ({ bashMode: true, editorEmpty: true }) });
    expect(await h.router.feed(KEY_ESC)).toEqual({ kind: "exit-bash-mode" });
  });
});

describe("core/tui/shell router unclaimed input", () => {
  it("hands bytes no binding claims back as text rather than eating them", async () => {
    const h = harness();
    const outcome = await h.router.feed("hello");
    expect(outcome).toEqual({ kind: "text", data: "hello" });
  });

  it("ignores a mouse report no binding claims instead of routing a guess", async () => {
    const h = harness();
    h.stack.push(h.board.layer);
    h.board.render(60);
    // A release report never activates: the press already did.
    expect((await h.router.feed("\x1b[<0;1;1m")).kind).toBe("ignored");
    expect(h.opened).toEqual([]);
  });
});

describe("core/tui/shell router with the real abort tree", () => {
  it("stops the request, its tools and its subagents in one press", async () => {
    const session = createAbortRoot("session", { now: () => 0 });
    const stopped: string[] = [];
    const h = harness({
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

    const outcome = await h.router.feed(KEY_ESC);
    expect(outcome.kind).toBe("abort");
    expect(stopped.toSorted()).toEqual(["bash", "request", "reviewer"]);
    expect(session.liveCount()).toBe(0);
  });
});

describe("core/tui/shell router over the transcript", () => {
  it("never delivers a pointer inline, and delivers it once the overlay owns focus", async () => {
    const transcript = new Transcript({ fg, now: () => 0 });
    for (let i = 0; i < 5; i++) {
      transcript.append({ id: String(i), role: "assistant", title: `turn ${i}` });
    }
    const inline = transcript.inline();
    const overlay = transcript.overlay();
    const stack = new FocusStack(inline.layer);
    let owner = inline;
    const router = new InputRouter({
      stack,
      surface: () => owner,
      liveCount: () => 0,
      abort: () =>
        Promise.resolve({
          cancelled: { request: 0, tool: 0, subagent: 0, stream: 0, timer: 0 },
          failures: [],
          total: 0,
          clean: true,
        }),
      editor: () => ({ bashMode: false, editorEmpty: true }),
      doubleEscapeAction: () => "none",
      now: () => 0,
    });

    inline.render(60);
    expect((await router.feed(wheel(0))).kind).toBe("dropped");

    stack.push(overlay.layer);
    owner = overlay;
    overlay.render(60);
    expect((await router.feed(wheel(0))).kind).toBe("handled");
  });
});
