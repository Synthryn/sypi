import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
  boardWithSeparator,
  type BoardEvent,
  mountBoard,
  onBoardEvent,
  openBoardCount,
  resetOpenBoards,
} from "../../core/tui/board.ts";

function fakeBoard(overrides?: Partial<Component & { dispose?: () => void }>): Component {
  return {
    render: (width: number): string[] => [`row ${width}`],
    invalidate: (): void => {},
    ...overrides,
  };
}

describe("core/tui/board open/close events", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  it("fires open on wrap and close on dispose, with the settled count", () => {
    const seen: Array<[BoardEvent, number]> = [];
    onBoardEvent((event, count) => seen.push([event, count]));

    const a = boardWithSeparator(fakeBoard()) as Component & { dispose?: () => void };
    const b = boardWithSeparator(fakeBoard()) as Component & { dispose?: () => void };
    a.dispose?.();
    b.dispose?.();

    expect(seen).toEqual([
      ["open", 1],
      ["open", 2],
      ["close", 1],
      ["close", 0],
    ]);
  });

  it("does not fire a second close on a double dispose", () => {
    let closes = 0;
    onBoardEvent((event) => {
      if (event === "close") closes += 1;
    });
    const board = boardWithSeparator(fakeBoard()) as Component & { dispose?: () => void };
    board.dispose?.();
    board.dispose?.();
    expect(closes).toBe(1);
    expect(openBoardCount()).toBe(0);
  });

  it("stops notifying an unsubscribed listener", () => {
    let hits = 0;
    const off = onBoardEvent(() => {
      hits += 1;
    });
    boardWithSeparator(fakeBoard());
    off();
    boardWithSeparator(fakeBoard());
    expect(hits).toBe(1);
  });

  it("resetOpenBoards clears the count and the listeners", () => {
    let hits = 0;
    onBoardEvent(() => {
      hits += 1;
    });
    boardWithSeparator(fakeBoard());
    resetOpenBoards();
    expect(openBoardCount()).toBe(0);
    boardWithSeparator(fakeBoard());
    expect(hits).toBe(1); // listener dropped by reset, only saw the first open
  });
});

describe("core/tui/board chrome", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  it("renders the legend row between content and the separator", () => {
    const wrapped = boardWithSeparator(fakeBoard(), {
      legend: () => ["↑↓ move · ⏎ pick"],
    });
    expect(wrapped.render(42)).toEqual(["row 42", "↑↓ move · ⏎ pick", ""]);
  });

  it("omits the trailing separator for a full-height board (T-341 seam)", () => {
    const wrapped = boardWithSeparator(fakeBoard(), { height: "full" });
    expect(wrapped.render(42)).toEqual(["row 42"]);
  });

  it("keeps the anchored trailing blank by default", () => {
    const wrapped = boardWithSeparator(fakeBoard());
    expect(wrapped.render(42)).toEqual(["row 42", ""]);
  });
});

describe("core/tui/board mountBoard", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  it("mounts through ctx.ui.custom, marks open, and resolves done", async () => {
    const ctx = {
      ui: {
        custom: (
          factory: (
            tui: undefined,
            theme: undefined,
            keybindings: undefined,
            done: (result: string) => void,
          ) => Component,
          options: { overlay?: boolean },
        ): Promise<string> =>
          new Promise((resolve) => {
            expect(options).toEqual({ overlay: false });
            const component = factory(undefined, undefined, undefined, resolve) as Component & {
              dispose?: () => void;
            };
            expect(openBoardCount()).toBe(1);
            expect(component.render(80).at(-1)).toBe("");
            component.handleInput?.("go");
          }),
      },
    } as unknown as Pick<ExtensionContext, "ui">;

    let received = "";
    const result = await mountBoard<string>(ctx, (done) => ({
      render: (): string[] => ["x"],
      invalidate: (): void => {},
      handleInput: (data: string): void => {
        received = data;
        done("picked");
      },
    }));
    expect(result).toBe("picked");
    expect(received).toBe("go");
  });
});
