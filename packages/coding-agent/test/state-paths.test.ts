import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { productStateDir, projectStateKey } from "../src/core/state-paths.ts";

describe("state paths", () => {
  const roots: string[] = [];
  const originalProductHome = process.env["SYPI_CODING_AGENT_DIR"];

  afterEach(() => {
    if (originalProductHome === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
    else process.env["SYPI_CODING_AGENT_DIR"] = originalProductHome;
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it("creates a deterministic filesystem-safe project key", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-state-paths-"));
    roots.push(root);
    const cwd = join(root, "project with spaces");
    mkdirSync(cwd);

    const key = projectStateKey(cwd);
    expect(key).toMatch(/^project_with_spaces-[0-9a-f]{8}$/);
    expect(projectStateKey(join(cwd, "."))).toBe(key);
  });

  it("does not inspect or create product or legacy state", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-state-paths-"));
    roots.push(root);
    const cwd = join(root, "project");
    const legacyDir = join(cwd, ".pi");
    mkdirSync(legacyDir, { recursive: true });
    const sentinel = join(legacyDir, "sentinel");
    writeFileSync(sentinel, "unchanged");

    expect(projectStateKey(cwd)).toMatch(/^project-[0-9a-f]{8}$/);
    expect(readFileSync(sentinel, "utf-8")).toBe("unchanged");
    expect(existsSync(join(cwd, ".sypi"))).toBe(false);
  });

  it("repairs product state root permissions", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-state-root-"));
    roots.push(root);
    chmodSync(root, 0o755);
    process.env["SYPI_CODING_AGENT_DIR"] = root;

    expect(productStateDir()).toBe(root);
    expect(statSync(root).mode & 0o777).toBe(0o700);
  });
});
