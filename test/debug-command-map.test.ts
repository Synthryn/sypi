import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMAND_MANIFEST } from "../packages/coding-agent/src/core/command-manifest.ts";
import { loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("debug command map", () => {
  it("records the built-in diagnostic receipt separately from the debug tool", () => {
    expect(COMMAND_MANIFEST.some((command) => command.slash?.name === "debug")).toBe(true);
    expect(loadRegistry(ROOT).commands.find((command) => command.name === "debug")).toMatchObject({
      kind: "command",
      surface: "builtin",
      bar: { b1: true, b2: true, b3: true, b4: true },
    });
  });
});
