import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { discover, loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("minimax command map", () => {
  it("records optional provider authentication under its package surface", () => {
    expect(discover(ROOT).commands.get("minimax")).toBe(
      "packages/extensions/optional/sypi-minimax-provider",
    );
    expect(loadRegistry(ROOT).commands.find((command) => command.name === "minimax")).toMatchObject(
      {
        kind: "command",
        optional: true,
        surface: "packages/extensions/optional/sypi-minimax-provider",
        bar: { b1: true, b2: true, b3: true, b4: true },
      },
    );
  });
});
