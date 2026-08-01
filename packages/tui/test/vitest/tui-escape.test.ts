/**
 * The Escape ladder. The shipped rungs are pinned here so a later change to
 * the abort path cannot quietly take the double-Escape gesture away from the
 * people who configured it.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ABORT_REACH,
  DOUBLE_ESCAPE_WINDOW_MS,
  type EscapeContext,
  resolveEscape,
} from "../../../../core/tui/escape.ts";

const IDLE: EscapeContext = {
  cancellableLive: false,
  bashMode: false,
  editorEmpty: true,
  doubleEscapeAction: "tree",
  sinceLastEscapeMs: Number.POSITIVE_INFINITY,
};

const at = (overrides: Partial<EscapeContext>): EscapeContext => ({ ...IDLE, ...overrides });

describe("abort rung", () => {
  it("aborts whenever anything is live, whatever else is true", () => {
    expect(resolveEscape(at({ cancellableLive: true }))).toEqual({ kind: "abort" });
    expect(resolveEscape(at({ cancellableLive: true, bashMode: true }))).toEqual({ kind: "abort" });
    expect(resolveEscape(at({ cancellableLive: true, editorEmpty: false }))).toEqual({
      kind: "abort",
    });
    expect(resolveEscape(at({ cancellableLive: true, sinceLastEscapeMs: 10 }))).toEqual({
      kind: "abort",
    });
  });

  it("aborts on the first press, not the second", () => {
    const first = resolveEscape(at({ cancellableLive: true }));
    expect(first).toEqual({ kind: "abort" });
  });

  it("defaults to the session-wide reach", () => {
    expect(DEFAULT_ABORT_REACH).toBe("session");
  });
});

describe("preserved rungs", () => {
  it("leaves shell-command mode when nothing is running", () => {
    expect(resolveEscape(at({ bashMode: true }))).toEqual({ kind: "exit-bash-mode" });
  });

  it("does nothing to a non-empty editor", () => {
    expect(resolveEscape(at({ editorEmpty: false }))).toEqual({ kind: "none" });
    expect(resolveEscape(at({ editorEmpty: false, sinceLastEscapeMs: 10 }))).toEqual({
      kind: "none",
    });
  });

  it("arms the double gesture on the first press over an empty editor", () => {
    expect(resolveEscape(IDLE)).toEqual({ kind: "arm-double" });
  });

  it("opens the configured navigation on a second press inside the window", () => {
    expect(resolveEscape(at({ sinceLastEscapeMs: 100 }))).toEqual({
      kind: "navigate",
      to: "tree",
    });
    expect(resolveEscape(at({ sinceLastEscapeMs: 100, doubleEscapeAction: "fork" }))).toEqual({
      kind: "navigate",
      to: "fork",
    });
  });

  it("re-arms rather than navigating once the window has passed", () => {
    expect(resolveEscape(at({ sinceLastEscapeMs: DOUBLE_ESCAPE_WINDOW_MS }))).toEqual({
      kind: "arm-double",
    });
  });

  it("honours the setting that disables the gesture entirely", () => {
    expect(resolveEscape(at({ doubleEscapeAction: "none" }))).toEqual({ kind: "none" });
    expect(resolveEscape(at({ doubleEscapeAction: "none", sinceLastEscapeMs: 10 }))).toEqual({
      kind: "none",
    });
  });
});

describe("the collision", () => {
  it("never routes a double press to abort", () => {
    for (const action of ["tree", "fork", "none"] as const) {
      const outcome = resolveEscape(at({ doubleEscapeAction: action, sinceLastEscapeMs: 10 }));
      expect(outcome.kind).not.toBe("abort");
    }
  });

  it("reaches the navigation gesture unchanged once nothing is running", () => {
    const running = at({ cancellableLive: true, sinceLastEscapeMs: 10 });
    expect(resolveEscape(running)).toEqual({ kind: "abort" });
    expect(resolveEscape({ ...running, cancellableLive: false })).toEqual({
      kind: "navigate",
      to: "tree",
    });
  });
});
