import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const temporary: string[] = [];

function boundaryTree(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-boundaries-"));
  temporary.push(root);
  mkdirSync(join(root, "core"));
  mkdirSync(join(root, "extensions"));
  mkdirSync(join(root, "scripts"));
  writeFileSync(
    join(root, "scripts/check-boundaries-allowlist.json"),
    JSON.stringify({
      boxDrawing: {},
      widthMath: {},
      extensionCoreImportCeiling: 1,
      extensionCoreImports: { "extensions/allowed.ts::../../core/allowed.ts": 1 },
    }),
  );
  writeFileSync(join(root, "extensions/allowed.ts"), 'import "../../core/allowed.ts";\n');
  return root;
}

function check(root: string): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/check-boundaries.ts"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, SYPI_BOUNDARIES_ROOT: root },
  });
}

afterEach(() => {
  while (temporary.length > 0) {
    const dir = temporary.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("check-boundaries extension core-import ratchet", () => {
  it("accepts exactly frozen direct core-import sites", () => {
    const root = boundaryTree();
    expect(check(root).status).toBe(0);
  });

  it("refuses a new direct core import with SDK remedy", () => {
    const root = boundaryTree();
    writeFileSync(join(root, "extensions/new.ts"), 'import "../../core/new.ts";\n');
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("extension deep-imports product core");
    expect(result.stderr).toContain("@synthryn/sypi-coding-agent/extension-api");
  });

  it("refuses a dead allowlist entry", () => {
    const root = boundaryTree();
    writeFileSync(join(root, "extensions/allowed.ts"), "export {};\n");
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("stale extension core-import allowlist entry");
  });

  it("refuses an allowlist that grows without an explicit new ceiling", () => {
    const root = boundaryTree();
    writeFileSync(
      join(root, "scripts/check-boundaries-allowlist.json"),
      JSON.stringify({
        boxDrawing: {},
        widthMath: {},
        extensionCoreImportCeiling: 1,
        extensionCoreImports: {
          "extensions/allowed.ts::../../core/allowed.ts": 1,
          "extensions/new.ts::../../core/new.ts": 1,
        },
      }),
    );
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must equal current allowlist count");
  });
});
