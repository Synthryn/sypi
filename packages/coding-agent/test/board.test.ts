import { afterEach, describe, expect, it } from "vitest";
import type { Component } from "@synthryn/sypi-tui";
import {
  boardWithSeparator,
  openBoardCount,
  resetOpenBoards,
} from "../../../core/tui/board.ts";

function fakeBoard(overrides?: Partial<Component & { dispose?: () => void }>): Component {
  return {
    render: (width: number): string[] => [`row ${width}`],
    invalidate: (): void => {},
    ...overrides,
  };
}

describe("core/board boardWithSeparator", () => {
  afterEach(() => {
    resetOpenBoards();
  });

  it("appends one trailing blank row and forwards render width", () => {
    const wrapped = boardWithSeparator(fakeBoard());
    expect(wrapped.render(42)).toEqual(["row 42", ""]);
  });

  it("marks the board open on wrap and closed on the host's dispose", () => {
    expect(openBoardCount()).toBe(0);
    const wrapped = boardWithSeparator(fakeBoard()) as Component & { dispose?: () => void };
    expect(openBoardCount()).toBe(1);
    // a second board stacks
    const second = boardWithSeparator(fakeBoard()) as Component & { dispose?: () => void };
    expect(openBoardCount()).toBe(2);
    wrapped.dispose?.();
    expect(openBoardCount()).toBe(1);
    second.dispose?.();
    expect(openBoardCount()).toBe(0);
    // dispose is idempotent for the signal — a double dispose never goes negative
    second.dispose?.();
    expect(openBoardCount()).toBe(0);
  });

  it("still forwards the inner dispose when the board has one", () => {
    let disposed = 0;
    const wrapped = boardWithSeparator(
      fakeBoard({
        dispose: (): void => {
          disposed += 1;
        },
      }),
    ) as Component & { dispose?: () => void };
    wrapped.dispose?.();
    expect(disposed).toBe(1);
    expect(openBoardCount()).toBe(0);
  });

  it("resetOpenBoards drops tracking (tests-only escape hatch)", () => {
    boardWithSeparator(fakeBoard());
    expect(openBoardCount()).toBe(1);
    resetOpenBoards();
    expect(openBoardCount()).toBe(0);
  });
});
