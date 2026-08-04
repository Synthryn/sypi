import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { discover, loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("ast-edit command map", () => {
  it("records the optional consented installer under its package surface", () => {
    expect(discover(ROOT).commands.get("ast-edit")).toBe(
      "packages/extensions/optional/sypi-ast-edit",
    );
    expect(
      loadRegistry(ROOT).commands.find((command) => command.name === "ast-edit"),
    ).toMatchObject({
      kind: "command",
      optional: true,
      surface: "packages/extensions/optional/sypi-ast-edit",
      bar: { b1: true, b2: true, b3: true, b4: true },
    });
  });
});
