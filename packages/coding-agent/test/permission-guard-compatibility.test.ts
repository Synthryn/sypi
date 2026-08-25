import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guardConfigPath } from "../../extensions/core/sypi-permissions/guard.ts";

describe("permission guard compatibility adapter", () => {
  let root: string | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("uses package-owned permission state paths", () => {
    root = mkdtempSync(join(tmpdir(), "sypi-permission-guard-adapter-"));
    vi.stubEnv("SYPI_CODING_AGENT_DIR", root);

    const path = guardConfigPath("personal");
    expect(path).toBe(join(root, "permissions", "personal.guard.json"));
    expect(existsSync(join(root, "permissions"))).toBe(true);
  });
});
