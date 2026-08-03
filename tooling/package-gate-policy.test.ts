import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readPackageGatePolicy } from "./package-gate-policy.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("package gate policy", () => {
  it("keeps every package gate-covered with no lint or format exclusions", () => {
    expect(readPackageGatePolicy(ROOT)).toEqual({
      excluded: [],
      covered: [
        "packages/agent",
        "packages/ai",
        "packages/coding-agent",
        "packages/extensions",
        "packages/server",
        "packages/storage",
        "packages/theme-pack-ember",
        "packages/tui",
      ],
    });
  });
});
