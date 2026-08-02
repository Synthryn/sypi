import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readPackageGatePolicy } from "./package-gate-policy.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("package gate policy", () => {
  it("keeps the documented exclusions and both gate configs exact", () => {
    expect(readPackageGatePolicy(ROOT)).toEqual({
      excluded: [
        "packages/agent",
        "packages/ai",
        "packages/coding-agent",
        "packages/server",
        "packages/tui",
      ],
      covered: ["packages/extensions", "packages/storage", "packages/theme-pack-ember"],
    });
  });
});
