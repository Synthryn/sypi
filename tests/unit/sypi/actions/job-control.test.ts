import { describe, expect, it } from "vitest";
import { hasJobControlShell, type ProcessEntry } from "../../../../apps/sypi/src/job-control.ts";

const table =
  (entries: Record<string, [parent: string, group: string, session: string]>) =>
  (pid: string): ProcessEntry | undefined => {
    const entry = entries[pid];
    return entry && { parent: entry[0], group: entry[1], session: entry[2] };
  };

describe("who can continue a stopped SyPi", () => {
  it("finds the shell above it, past wrappers that stop with it", () => {
    const shell = table({
      "30": ["20", "20", "t1"],
      "20": ["10", "20", "t1"],
      "10": ["1", "10", "t1"],
    });
    expect(hasJobControlShell(shell, "30")).toBe(true);
  });

  it("finds none for a terminal's own command, whatever started the terminal", () => {
    const command = table({ "30": ["10", "30", "t2"], "10": ["1", "10", "??"] });
    expect(hasJobControlShell(command, "30")).toBe(false);
    expect(hasJobControlShell(table({ "30": ["1", "30", "t2"] }), "30")).toBe(false);
  });
});
