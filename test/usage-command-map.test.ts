import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMAND_MANIFEST } from "../packages/coding-agent/src/core/command-manifest.ts";
import { loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("usage command map", () => {
  it("does not retain the retired usage command", () => {
    expect(COMMAND_MANIFEST.some((command) => command.slash?.name === "usage")).toBe(false);
    expect(loadRegistry(ROOT).commands.some((command) => command.name === "usage")).toBe(false);
  });
});
