import { describe, expect, it } from "vitest";
import { safeWriter } from "../../../apps/sypi/src/terminal-text.ts";

function written(isTTY: boolean, ...chunks: string[]): string {
  let out = "";
  const write = safeWriter(() => ({
    isTTY,
    write: (chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    },
  }));
  for (const chunk of chunks) write(chunk);
  return out;
}

describe("text written outside the interface", () => {
  const chunks = ["a\u001b]52;c;eA==\u0007\r", "\nb\u202e\n"];

  it("shows escape and direction characters on a terminal", () => {
    expect(written(true, ...chunks)).toBe("a\\x1B]52;c;eA==\\x07\nb\\u{202E}\n");
  });

  it("is byte-exact to a pipe", () => {
    expect(written(false, ...chunks)).toBe(chunks.join(""));
  });
});
