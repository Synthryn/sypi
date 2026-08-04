import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { discover } from "../tooling/commands/scan.ts";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

describe("commands hashline discovery", () => {
  it("does not expose a second core patch tool", () => {
    expect(discover(ROOT).tools.has("apply_patch")).toBe(false);
  });

  it("records the package edit factory under the extension that registers it", () => {
    expect(discover(ROOT).tools.get("edit")).toBe("packages/extensions/core/sypi-hashline");
  });

  it("records the optional AST editor under its package-owned surface", () => {
    expect(discover(ROOT).tools.get("ast_edit")).toBe("packages/extensions/optional/sypi-ast-edit");
  });
});
