import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

describe("TUI span ownership", () => {
  it("keeps the legacy-compatible span runtime only in coding-agent", () => {
    expect(existsSync(join(ROOT, "core/tui/span.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tui/span.ts"))).toBe(true);
  });
});
