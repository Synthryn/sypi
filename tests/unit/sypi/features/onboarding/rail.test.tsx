import { describe, expect, it } from "vitest";
import { freshRoot, mountOnboarding } from "./harness.tsx";

/** The rail's numbered rows: `  3  Import   │`. */
const railRows = (frame: string): readonly string[] =>
  frame.split("\n").filter((line) => /^\s+[\d✓]+\s+\S.*│/u.test(line));

describe("onboarding step rail", () => {
  for (const [columns, rows, motion] of [
    [120, 40, true],
    [120, 24, false],
    [100, 30, true],
  ] as const)
    it(`lists each step once while typing at ${columns}x${rows} motion=${motion}`, async () => {
      const m = await mountOnboarding(freshRoot("", motion), undefined, undefined, undefined, {
        columns,
        rows,
      });
      for (const text of ["h", "ello", " wor", "ld", "{Backspace}"]) {
        await m.keys(text);
        const found = railRows(m.frame());
        expect(found.length, `after ${text}\n${m.frame()}`).toBe(9);
      }
    });
});
