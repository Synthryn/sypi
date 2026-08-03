import { describe, expect, it } from "vitest";
import { subagentWorktreeToken } from "../src/index.ts";

describe("subagent worktree", () => {
  it("generates a short hexadecimal directory suffix", () => {
    expect(subagentWorktreeToken()).toMatch(/^[0-9a-f]{8}$/u);
  });
});
