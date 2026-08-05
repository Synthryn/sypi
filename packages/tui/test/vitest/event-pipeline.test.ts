/**
 * The seam the app shell sits on, exercised end to end: raw bytes in, one
 * pipeline, and a global abort that reaches every running scope from whatever
 * surface happens to own focus.
 *
 * This is the contract the shell rewrite has to honour. It is deliberately
 * built from the same pieces a host would wire, not from a shell — the shell
 * itself is separately ticketed.
 */
import { describe, expect, it } from "vitest";
import {
  type AbortScope,
  createAbortRoot,
  describeReceipt,
} from "../../../coding-agent/src/core/abort.ts";
import {
  BindingTable,
  type Intent,
  KEY_DOWN,
  KEY_ESC,
  type PointerHit,
} from "../../../coding-agent/src/core/tui/list-surface-event.ts";
import { resolveEscape } from "../../../coding-agent/src/core/tui/escape.ts";
import {
  FocusCursor,
  type FocusLayer,
  FocusStack,
} from "../../../coding-agent/src/core/tui/list-surface-focus.ts";
import { parseMouse } from "../../../coding-agent/src/core/tui/list-surface-mount.ts";

const BOARD: FocusLayer = { id: "board", pointer: "full" };

/** What the host does with one chunk of input, in the order it must do it. */
interface Pipeline {
  readonly stack: FocusStack;
  readonly cursor: FocusCursor;
  readonly session: AbortScope;
  readonly delivered: Intent[];
  readonly dropped: string[];
  feed(data: string, hit: PointerHit): Promise<void>;
}

function pipeline(itemCount: number): Pipeline {
  const table = new BindingTable();
  const stack = new FocusStack();
  const cursor = new FocusCursor(itemCount, { now: () => 0 });
  let tick = 0;
  const session = createAbortRoot("session", { now: () => (tick += 1) });
  const delivered: Intent[] = [];
  const dropped: string[] = [];
  let lastEscapeAt = Number.NEGATIVE_INFINITY;
  let clock = 0;

  const route = async (intent: Intent): Promise<void> => {
    const decision = stack.route(intent);
    if (decision.to === "dropped") {
      dropped.push(decision.reason);
      return;
    }
    if (decision.to === "global") {
      await session.abort();
      return;
    }
    cursor.apply(intent);
    delivered.push(intent);
  };

  return {
    stack,
    cursor,
    session,
    delivered,
    dropped,
    async feed(data, hit): Promise<void> {
      clock += 1;
      // 1. Mouse bytes decode first, before anything treats them as keys.
      const mouseEvent = parseMouse(data);
      if (mouseEvent !== undefined) {
        const intent = table.pointer(mouseEvent, hit);
        if (intent !== undefined) await route(intent);
        return;
      }
      // 2. Global gestures resolve before focus, so abort works from anywhere.
      if (data === KEY_ESC) {
        const outcome = resolveEscape({
          cancellableLive: session.liveCount() > 0,
          bashMode: false,
          editorEmpty: true,
          doubleEscapeAction: "tree",
          sinceLastEscapeMs: clock - lastEscapeAt,
        });
        lastEscapeAt = clock;
        if (outcome.kind === "abort") {
          await route({ kind: "abort", source: "key", delta: 0, index: undefined, data: "" });
          return;
        }
      }
      // 3. Whatever is left goes to the focused layer's table.
      await route(table.key(data));
    },
  };
}

const onItem = (index: number): PointerHit => ({ index, zone: "item" });

describe("input pipeline", () => {
  it("keeps mouse bytes off the transcript while keys still reach it", async () => {
    const p = pipeline(5);
    await p.feed("\x1b[<0;1;3M", onItem(2));
    expect(p.delivered).toEqual([]);
    expect(p.dropped).toEqual(["transcript takes no pointer input"]);

    await p.feed(KEY_DOWN, onItem(2));
    expect(p.delivered.map((i) => i.kind)).toEqual(["move"]);
  });

  it("lands both devices on the same item once a board owns focus", async () => {
    const byKey = pipeline(5);
    byKey.stack.push(BOARD);
    await byKey.feed(KEY_DOWN, onItem(0));
    await byKey.feed(KEY_DOWN, onItem(0));

    const byPointer = pipeline(5);
    byPointer.stack.push(BOARD);
    await byPointer.feed("\x1b[<35;1;3M", onItem(2));

    expect(byPointer.cursor.index).toBe(byKey.cursor.index);
    expect(byPointer.cursor.isExpanded(2)).toBe(byKey.cursor.isExpanded(2));
    expect(byKey.cursor.source).toBe("key");
    expect(byPointer.cursor.source).toBe("pointer");
  });
});

describe("global abort", () => {
  it("stops the request, its tools, its subagents and its streams in one press", async () => {
    const p = pipeline(3);
    const stopped: string[] = [];
    const request = p.session.child("request", "turn-1");
    request.onCancel(() => {
      stopped.push("request");
    });
    request.child("tool", "bash").onCancel(() => {
      stopped.push("bash");
    });
    request.child("tool", "read").onCancel(() => {
      stopped.push("read");
    });
    request.child("subagent", "reviewer").onCancel(() => {
      stopped.push("reviewer");
    });
    request.child("stream", "assistant").onCancel(() => {
      stopped.push("stream");
    });

    await p.feed(KEY_ESC, onItem(0));

    expect(stopped.toSorted()).toEqual(["bash", "read", "request", "reviewer", "stream"]);
    expect(p.session.liveCount()).toBe(0);
  });

  it("works from any focus state, including under a stack of overlays", async () => {
    for (const depth of [0, 1, 3]) {
      const p = pipeline(3);
      for (let i = 0; i < depth; i++) p.stack.push({ id: `layer-${i}`, pointer: "full" });
      let torn = false;
      p.session.child("subagent", "detached").onCancel(() => {
        torn = true;
      });
      await p.feed(KEY_ESC, onItem(0));
      expect(torn).toBe(true);
    }
  });

  it("reaches a detached subagent that outlived its turn", async () => {
    const p = pipeline(3);
    const turn = p.session.child("request", "turn-1");
    let cancelled = false;
    p.session.adopt("subagent", "agent-1", {
      cancel: () => {
        cancelled = true;
      },
    });
    turn.close();

    expect(p.session.liveCount("subagent")).toBe(1);
    await p.feed(KEY_ESC, onItem(0));
    expect(cancelled).toBe(true);
  });

  it("falls through to the double-Escape gesture once nothing is running", async () => {
    const p = pipeline(3);
    p.session.child("tool", "bash");
    await p.feed(KEY_ESC, onItem(0));
    expect(p.session.liveCount()).toBe(0);

    // Nothing live now, so the next press arms the shipped gesture instead.
    await p.feed(KEY_ESC, onItem(0));
    expect(p.delivered.map((i) => i.kind)).toEqual(["cancel"]);
  });

  it("tells the user when part of the abort did not take", async () => {
    const p = pipeline(3);
    p.session.child("tool", "bash");
    p.session.child("subagent", "wedged").onCancel(() => {
      throw new Error("no response to SIGTERM");
    });
    const receipt = await p.session.abort();
    expect(receipt.clean).toBe(false);
    expect(describeReceipt(receipt)).toContain("did not release");
  });
});
