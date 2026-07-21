import { describe, expect, it } from "vitest";
import { type NotifySeverity, notifyLine, toasts } from "../../core/tui/index.ts";

/** A notify spy recording every (message, severity) pair. */
function spy(): { calls: [string, NotifySeverity | undefined][]; notify: typeof note } {
  const calls: [string, NotifySeverity | undefined][] = [];
  const note = (message: string, type?: NotifySeverity): void => {
    calls.push([message, type]);
  };
  return { calls, notify: note };
}

describe("core/tui/toast notifyLine", () => {
  it("lowercases the domain prefix and joins the remedy with an em-dash", () => {
    expect(notifyLine("Atlassian", "not logged in", "run /atlassian to log in")).toBe(
      "atlassian: not logged in — run /atlassian to log in",
    );
  });

  it("omits the remedy when there is none", () => {
    expect(notifyLine("roster", "no authed providers")).toBe("roster: no authed providers");
  });

  it("trims a trailing period so the receipt never ends in a full stop", () => {
    expect(notifyLine("md", "no markdown files found.")).toBe("md: no markdown files found");
  });

  it("does not touch identifiers in the text (only the domain is lowercased)", () => {
    expect(notifyLine("tasks", "T-001 created")).toBe("tasks: T-001 created");
  });
});

describe("core/tui/toast toasts", () => {
  it("maps info/warn/fail to the doctrine severities", () => {
    const ui = spy();
    const t = toasts(ui);
    t.info("tasks", "T-001 created");
    t.warn("atlassian", "not logged in", "run /atlassian");
    t.fail("mysql", "port must be 1-65535");
    expect(ui.calls).toEqual([
      ["tasks: T-001 created", "info"],
      ["atlassian: not logged in — run /atlassian", "warning"],
      ["mysql: port must be 1-65535", "error"],
    ]);
  });

  it("surfaces a caught Error's message verbatim at warning", () => {
    const ui = spy();
    toasts(ui).fromError(new Error("connection refused — check the host"));
    expect(ui.calls).toEqual([["connection refused — check the host", "warning"]]);
  });

  it("coerces a non-Error thrown value to its string form", () => {
    const ui = spy();
    toasts(ui).fromError("plain string failure");
    expect(ui.calls).toEqual([["plain string failure", "warning"]]);
  });

  it("answers a malformed invocation with its usage shape at warning", () => {
    const ui = spy();
    toasts(ui).usage("/memory forget <id>");
    expect(ui.calls).toEqual([["usage: /memory forget <id>", "warning"]]);
  });
});
