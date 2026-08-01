import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { discover } from "../tooling/commands/scan.ts";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

describe("commands hashline discovery", () => {
  it("records the core apply_patch definition as builtin", () => {
    expect(discover(ROOT).tools.get("apply_patch")).toBe("builtin");
  });

  it("records the package edit factory under the extension that registers it", () => {
    expect(discover(ROOT).tools.get("edit")).toBe("packages/extensions/sypi-hashline");
  });
});
