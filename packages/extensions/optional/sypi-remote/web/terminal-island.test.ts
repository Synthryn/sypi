import { describe, expect, it } from "vitest";

import {
  TerminalOutputRing,
  terminalCanAcceptInput,
  terminalCapability,
  terminalIsActive,
  terminalStatusLabel,
} from "./terminal-island.js";

describe("terminal island state", () => {
  it("keeps a byte-bounded FIFO output ring without splitting Unicode", () => {
    const ring = new TerminalOutputRing(8);
    ring.append("ab");
    ring.append("ééé");
    ring.append("z");

    expect(ring.byteLength).toBeLessThanOrEqual(8);
    expect(ring.text()).toContain("éééz");
    expect(ring.text()).toContain("discarded");
    expect(ring.text()).not.toContain("\ufffd");
  });

  it("retains only the newest output when one event exceeds the budget", () => {
    const ring = new TerminalOutputRing(5);
    ring.append("abc");
    ring.append("abcdef");

    expect(ring.byteLength).toBeLessThanOrEqual(5);
    expect(ring.text()).toContain("bcdef");
    expect(ring.copyText(3)).toBe("def");
  });

  it("gates terminal use on both trust and the advertised terminal capability", () => {
    expect(terminalCapability({ session: { trusted: false } })).toEqual({
      available: false,
      reason: "terminal access requires a trusted project",
    });
    expect(
      terminalCapability({
        session: { trusted: true },
        capabilities: {
          manifest: {
            modules: [{ id: "terminal", status: "unavailable", reason: "node-pty is absent" }],
          },
        },
      }),
    ).toEqual({ available: false, reason: "node-pty is absent" });
    expect(
      terminalCapability({ session: { trusted: true }, capabilities: { terminal: true } }),
    ).toEqual({ available: true });
  });

  it("keeps paused output interactive while clearly distinguishing terminal states", () => {
    expect(terminalCanAcceptInput("paused", true, true)).toBe(true);
    expect(terminalCanAcceptInput("disconnected", true, true)).toBe(false);
    expect(terminalIsActive("paused")).toBe(true);
    expect(terminalIsActive("exited")).toBe(false);
    expect(terminalStatusLabel("paused", true)).toBe("Output paused");
  });
});
