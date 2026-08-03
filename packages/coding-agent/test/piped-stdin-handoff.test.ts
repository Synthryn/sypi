import { describe, expect, it } from "vitest";
import { type Args, parseArgs } from "../src/cli/args.ts";
import { shouldHandOffPipedStdin } from "../src/main.ts";

/** Built from the real parser so new required fields cannot drift this fixture. */
function args(overrides: Partial<Args> = {}): Args {
  return { ...parseArgs([]), ...overrides };
}

const PIPED = { stdin: false, stdout: true } as const;

describe("piped stdin hands off to an interactive session", () => {
  it("hands off when only stdin is not a terminal", () => {
    expect(shouldHandOffPipedStdin(args(), PIPED.stdin, PIPED.stdout)).toBe(true);
  });

  it("leaves an explicit --print alone", () => {
    expect(shouldHandOffPipedStdin(args({ print: true }), PIPED.stdin, PIPED.stdout)).toBe(false);
  });

  it("leaves rpc and json modes alone", () => {
    expect(shouldHandOffPipedStdin(args({ mode: "rpc" }), PIPED.stdin, PIPED.stdout)).toBe(false);
    expect(shouldHandOffPipedStdin(args({ mode: "json" }), PIPED.stdin, PIPED.stdout)).toBe(false);
    expect(shouldHandOffPipedStdin(args({ mode: "text" }), PIPED.stdin, PIPED.stdout)).toBe(false);
  });

  it("does not consume stdin for metadata-only commands", () => {
    expect(shouldHandOffPipedStdin(args({ help: true }), PIPED.stdin, PIPED.stdout)).toBe(false);
    expect(shouldHandOffPipedStdin(args({ listModels: true }), PIPED.stdin, PIPED.stdout)).toBe(
      false,
    );
  });

  it("stays in print mode when stdout is redirected, since interactive needs a terminal", () => {
    expect(shouldHandOffPipedStdin(args(), false, false)).toBe(false);
  });

  it("does nothing when stdin is already a terminal", () => {
    expect(shouldHandOffPipedStdin(args(), true, true)).toBe(false);
  });
});
